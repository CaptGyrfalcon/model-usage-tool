const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { spawnSync } = require('node:child_process');
const { UsageHistory } = require('../src/history.cjs');
const { CodexUsageScanner } = require('../src/codex.cjs');
const { ImmutableAggregateCache } = require('../src/immutable-aggregate-cache.cjs');
const { ParameterObserver } = require('../src/cursor-local-parameters.cjs');
const checkpoints = require('../src/scan-checkpoint.cjs');
test('cached model parsing never leaks mutable per-event effort or speed', () => {
  const { normalizeModelDescriptor } = require('../src/lib.cjs');
  const first = normalizeModelDescriptor('cursor-gpt-6.1-sol-high-fast');
  first.fast = false; first.effort = 'low'; first.base = 'changed';
  assert.deepEqual(normalizeModelDescriptor('cursor-gpt-6.1-sol-high-fast'), {
    original: 'cursor-gpt-6.1-sol-high-fast', clean: 'gpt-6.1-sol-high-fast', base: 'gpt-6.1-sol', fast: true, effort: 'high',
  });
});
test('day model aggregates match a single full pass through corrections and rolling bounds', () => {
  const { buildModelBreakdowns } = require('../src/lib.cjs');
  const rows = Array.from({ length: 3000 }, (_,i) => Object.freeze({
    timestamp: Math.floor(i/1000)*86400000+i, model: i%2 ? 'cursor-gpt-6.1-sol' : 'claude-test-high',
    input: i, output: 3, cacheRead: 7, cacheWrite: 1, fast: i%3===0, fastKnown: i%7!==0,
    effort: i%2 ? 'low' : 'high', equivalentCostCents: i/8, inputCostCents: i/16, count: 1,
  }));
  const check = (selected, options=[]) => assert.deepEqual(buildModelBreakdowns(selected, options),
    buildModelBreakdowns(selected.map(row => ({...row,timestamp:0})), options));
  check(rows); check(rows);
  const changed = rows.map((row,i) => i===5 ? Object.freeze({...row,input:99999,fast:false}) : row);
  check(changed); check(changed.slice(400,2600)); check(changed,['gpt-6.1-sol']);
  const exposed = buildModelBreakdowns(rows); exposed.coarse[0].input = -1;
  check(rows);
});
class FixtureHistory extends UsageHistory { migrateLegacyHistory() {} }
const event = (key, source = 'codex', timestamp = 1000) => ({ source, eventKey: key, timestamp, model: 'synthetic', input: 10 });
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-performance-cache-'));
  const h = new FixtureHistory(path.join(dir, 'synthetic.sqlite'));
  const external = new DatabaseSync(h.dbPath);
  t.after(() => {
    external.close(); h.close();
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('widget-performance-cache-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { h, external, dir };
}

test('unrelated external evidence writes preserve event, quota and pricing caches', t => {
  const { h, external } = fixture(t);
  h.upsertEvents([event('one')]);
  h.saveQuotaSample({ source: 'cursor', pool: 'cursor-models', timestamp: 1000, usedPercent: 12.5 });
  const id = h.savePricingSnapshot({ fetchedAt: 1, status: 'synthetic', models: {} });
  const row = h.getEvents({ copy: false })[0];
  const quota = h.getQuotaSamples({ source: 'cursor', copy: false })[0];
  const price = h.pricingSnapshot(id);
  let reads = 0; const read = h.readEvents.bind(h);
  h.readEvents = (...args) => { reads++; return read(...args); };
  const write = external.prepare(`INSERT INTO cursor_local_call_intervals VALUES ('a','c','t',1,?)
    ON CONFLICT(account_key,call_key,start_timestamp) DO UPDATE SET end_timestamp=excluded.end_timestamp`);
  for (let i = 2; i <= 40; i++) {
    write.run(i);
    assert.equal(h.getEvents({ copy: false })[0], row);
    assert.equal(h.getQuotaSamples({ source: 'cursor', copy: false })[0], quota);
    assert.equal(h.pricingSnapshot(id), price);
  }
  assert.equal(reads, 0);
  external.exec("UPDATE usage_events SET input_tokens=20");
  assert.equal(h.getEvents({ copy: false })[0].input, 20);
  assert.equal(reads, 1);
  external.exec("UPDATE quota_samples SET used_percent=0.25; UPDATE pricing_snapshots SET data_json='{}'");
  assert.equal(h.getQuotaSamples({ source: 'cursor' })[0].usedPercent, 0.25);
  assert.notEqual(h.pricingSnapshot(id), price);
});

test('source moves, deletes, external rollback and subsequent reused revisions cannot hide corrections', t => {
  const { h, external } = fixture(t);
  h.upsertEvents([event('one'), event('two', 'cursor', 2000)]);
  h.getEvents({ sources: 'codex' }); h.getEvents({ sources: 'cursor' });
  external.exec("BEGIN; UPDATE usage_events SET input_tokens=999; ROLLBACK");
  assert.equal(h.getEvents({ sources: 'codex' })[0].input, 10);
  external.exec("UPDATE usage_events SET source='cursor',input_tokens=30 WHERE event_key='one'");
  assert.equal(h.getEvents({ sources: 'codex' }).length, 0);
  assert.equal(h.getEvents({ sources: 'cursor' })[0].input, 30);
  external.exec("DELETE FROM usage_events WHERE event_key='one'");
  assert.equal(h.getEvents({ sources: 'cursor' }).length, 1);
  h.db.exec("BEGIN; UPDATE usage_events SET input_tokens=40");
  h.readCache.revision('events'); // Revision inspection cannot retain uncommitted metadata.
  assert.equal(h.getEvents({ copy: false })[0].input, 40);
  h.db.exec('ROLLBACK');
  assert.equal(h.getEvents({ copy: false })[0].input, 10);
  h.db.exec('UPDATE usage_events SET input_tokens=50');
  assert.equal(h.getEvents({ copy: false })[0].input, 50);
});

test('narrow ranges decode only selected rows, all-source queries reuse canonical rows and preserve SQL ties', t => {
  const { h } = fixture(t);
  h.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<10000)
    INSERT INTO usage_events(source,event_key,timestamp,model) SELECT 'codex','s:'||x,x*1000,'synthetic' FROM n`);
  let decoded = 0; const read = h.readEvents.bind(h);
  h.readEvents = (...args) => { const rows = read(...args); decoded += rows.length; return rows; };
  const options = { start: 9990000, end: 10001000, copy: false };
  const one = h.getEvents({ ...options, sources: 'codex' });
  assert.equal(one.length, 11); assert.equal(decoded, 11);
  const all = h.getEvents(options);
  assert.equal(decoded, 11); assert.equal(all[0], one[0]);
  const wider = h.getEvents({ ...options, start: 9989000 });
  assert.equal(decoded, 12); assert.equal(wider[1], one[0]);
  const disjoint = h.getEvents({ start: 1000, end: 2000, copy: false });
  assert.equal(disjoint.length, 1); assert.equal(decoded, 13);
  h.upsertEvents([event('first', 'cursor', 500), event('second', 'claude', 500), event('third', 'codex', 500)]);
  const ties = h.getEvents({ start: 500, end: 501 });
  assert.deepEqual(ties, h.readEvents({ start: 500, end: 501 }));
});

test('cache budgets limit retention without truncating requested history', t => {
  const { h } = fixture(t);
  h.upsertEvents(Array.from({ length: 10 }, (_, i) => event(String(i), 'codex', i + 1)));
  h.readCache.maxEntryRows = 3; h.readCache.maxRows = 4;
  const full = h.getEvents({ copy: false });
  assert.equal(full.length, 10);
  assert.ok(Object.isFrozen(full[0]));
  assert.ok([...h.readCache.entries.values()].every(entry => !Array.isArray(entry.value) || entry.value.length <= 3));
  assert.equal(h.getEvents({ start: 5, end: 7 }).length, 2);
  assert.equal(h.getEvents().length, 10);
  let reads = 0; const read = h.readEvents.bind(h);
  h.readEvents = (...args) => { reads++; return read(...args); };
  assert.equal(h.getEvents().length, 10);
  assert.equal(reads, 0, 'a large active range is reusable instead of decoding on every refresh');
  assert.equal(h.readCache.largeEntries.size, 1);
});

test('an external import racing range reads falls back to one consistent SQL read', t => {
  const { h, external } = fixture(t);
  h.upsertEvents([event('a', 'codex', 1000), event('b', 'cursor', 2000)]);
  const read = h.readEvents.bind(h); let changed = false;
  h.readEvents = (...args) => {
    const rows = read(...args);
    if (!changed) { changed = true; external.exec('UPDATE usage_events SET input_tokens=20'); }
    return rows;
  };
  const result = h.getEvents({ copy: false });
  assert.deepEqual(result.map(row => row.input), [20, 20]);
  assert.ok(result.every(Object.isFrozen));
});

test('several active source ranges above the shared budget remain reusable without duplicated all-source rows', t => {
  const { h } = fixture(t);
  h.readCache.maxEntryRows = 3; h.readCache.maxRows = 4;
  h.upsertEvents(['codex', 'cursor', 'claude'].flatMap(source =>
    Array.from({ length: 5 }, (_, i) => event(`${source}:${i}`, source, i + 1))));
  let reads = 0; const read = h.readEvents.bind(h);
  h.readEvents = (...args) => { reads++; return read(...args); };
  const first = h.getEvents({ copy: false });
  for (let i = 0; i < 5; i++) {
    const next = h.getEvents({ copy: false });
    assert.equal(next.length, 15); assert.equal(next[0], first[0]);
  }
  assert.equal(reads, 3);
  assert.equal(h.readCache.largeEntries.size, 3);
});

test('finished parameter intervals do not write identical values but still accept completion extensions', t => {
  const { h, external } = fixture(t);
  const observer = new ParameterObserver({ db: external });
  const stream = { callKey: 'call', turnKey: 'turn', start: 10, end: 20 };
  observer.saveInterval({ db: external }, 'synthetic', stream);
  const version = () => h.db.prepare('PRAGMA data_version').get().data_version;
  const before = version();
  for (let i = 0; i < 20; i++) observer.saveInterval({ db: external }, 'synthetic', stream);
  assert.equal(version(), before);
  observer.saveInterval({ db: external }, 'synthetic', { ...stream, end: 30 });
  assert.notEqual(version(), before);
  assert.equal(external.prepare('SELECT end_timestamp FROM cursor_local_call_intervals').get().end_timestamp, 30);
});

test('new events decode only their day; old corrections, moves, deletes and rollback stay exact', t => {
  const { h, external } = fixture(t);
  const day = 86400000;
  h.upsertEvents(Array.from({ length: 300 }, (_,i) => event(`partition:${i}`, 'codex', Math.floor(i/100)*day + i + 1)));
  const query = () => h.getEvents({ sources: 'codex', start: 0, end: 4*day, copy: false });
  const original = query(); let decoded = 0;
  const read = h.readEvents.bind(h);
  h.readEvents = args => { const rows = read(args); decoded += rows.length; return rows; };
  external.exec("UPDATE usage_events SET input_tokens=20 WHERE event_key='partition:299'");
  const updated = query();
  assert.equal(decoded, 100); assert.equal(updated[0], original[0]);
  assert.equal(updated.at(-1).input, 20);
  external.prepare("UPDATE usage_events SET timestamp=?,source='cursor' WHERE event_key='partition:0'").run(3*day);
  external.exec("DELETE FROM usage_events WHERE event_key='partition:100'");
  const all = h.getEvents({ start: 0, end: 4*day });
  assert.deepEqual(all, read({ start: 0, end: 4*day }));
  assert.equal(all.length, 299); assert.equal(all.at(-1).source, 'cursor');
  h.db.exec("BEGIN; UPDATE usage_events SET input_tokens=900 WHERE event_key='partition:299'");
  assert.equal(query().at(-1).input, 900);
  h.db.exec('ROLLBACK'); assert.equal(query().at(-1).input, 20);
  h.eventPartitions.maxEntries = 1; h.eventPartitions.maxRows = 1;
  assert.equal(query().length, 298);
  assert.equal(query().length, 298);
});

test('long model ranges and calendar reuse only unchanged days and match uncached totals', t => {
  const { h, external } = fixture(t);
  const { getModelUsage, buildModelUsage } = require('../src/lib.cjs');
  const day = 86400000, now = Date.UTC(2026, 11, 12, 12);
  const insert = external.prepare(`INSERT INTO usage_events
    (source,event_key,timestamp,model,fast,request_count,input_tokens,reasoning_tokens,api_price)
    VALUES (?,?,?,'synthetic-high',?,?,100,20,?)`);
  // Splitting these additions into 0.1 + (0.2 + 0.3) changes the result.
  for (const [i, offset] of [-2*day, -day, -day+1].entries()) {
    insert.run('kimi', 'fraction'+i, now+offset, 0, 1, JSON.stringify({ equivalentCostCents: (i+1)/10 }));
  }
  for (const [i, offset] of [-100*day, -90*day-1, -90*day, -2*day, -day, -1, 0, 60000].entries()) {
    insert.run(i%2 ? 'codex' : 'cursor', i === 3 ? 'codex:review-turn:3' : 's'+i, now+offset,
      i%3 ? 1 : null, i === 3 ? 0 : 2, i%3 ? '{"equivalentCostCents":0.5,"inputCostCents":0.25}' : '{}');
  }
  let scanned = 0;
  const days = h.apiModelDays.bind(h);
  h.apiModelDays = (start, end, summarize) => days(start, end, rows => {
    scanned += rows.length;
    return summarize(rows);
  });
  const compare = (key = 'all', at = now) => {
    const result = getModelUsage(key, at, h);
    assert.deepEqual(result, buildModelUsage(h.getApiEvents({ start: 0, end: at + 60000 }), key, at));
    const actual = h.dailyModelUsage(0, at + 60000, { api: true });
    if (!h.db.isTransaction) {
      h.db.exec('BEGIN');
      try { assert.deepEqual(actual, h.dailyModelUsage(0, at + 60000, { api: true })); }
      finally { h.db.exec('ROLLBACK'); }
    }
    result.sources.all.modelBreakdowns.coarse[0].count = -1;
  };
  compare();
  assert.equal(scanned, 10);
  compare();
  assert.equal(scanned, 10);
  external.exec("UPDATE usage_events SET api_price='{}' WHERE event_key='s4'");
  compare();
  assert.equal(scanned, 13);
  compare('months3');
  compare('months3', now+1);
  external.prepare("UPDATE usage_events SET timestamp=?,source='claude' WHERE event_key='s1'").run(now-3*day);
  external.exec("DELETE FROM usage_events WHERE event_key='s0'");
  compare();
  h.db.exec("BEGIN; UPDATE usage_events SET request_count=10 WHERE event_key='s5'");
  compare();
  h.db.exec('ROLLBACK');
  compare();
});

test('trend reuse respects midnight, mutable callers, same-size corrections and detached results', () => {
  const { withCursorHistoryTotals, buildTrendSeries } = require('../src/lib.cjs');
  const midnight = new Date(2026, 10, 3).getTime();
  const rows = Array.from({ length: 1100 }, (_, i) => Object.freeze({
    eventKey: 'test:' + i, timestamp: midnight - i - 1, model: 'synthetic', input: 1,
  }));
  const check = now => {
    const { trends } = withCursorHistoryTotals({}, rows, now);
    for (const range of ['day', 'week', 'month']) {
      assert.deepEqual(JSON.parse(JSON.stringify(trends[range])), JSON.parse(JSON.stringify(buildTrendSeries(rows, range, now))));
    }
    trends.month.at(-1).input = -1;
  };
  check(midnight - 1);
  check(midnight - 1);
  rows[0] = Object.freeze({ ...rows[0], input: 5 });
  check(midnight - 1);
  check(midnight);
  rows[1] = { ...rows[1], input: 3 };
  check(midnight);
  rows[1].input = 4;
  check(midnight);
});

test('maintenance skips unchanged history but external corrections and rollback remain visible', t => {
  const { h, external } = fixture(t);
  h.upsertEvents([event('maintenance')]);
  let pendingReads = 0, breakdownReads = 0, statsReads = 0;
  for (const [name, increment] of [['readUnpricedEvents', () => pendingReads++],
    ['readEventsNeedingCacheBreakdown', () => breakdownReads++], ['readStats', () => statsReads++]]) {
    const original = h[name].bind(h);
    h[name] = (...args) => { increment(); return original(...args); };
  }
  for (let i = 0; i < 10; i++) { h.getUnpricedEvents(); h.getEventsNeedingCacheBreakdown(); h.stats(); h.unifyCodexDollarEquivalent(); }
  assert.equal(pendingReads, 1); assert.equal(breakdownReads, 1); assert.equal(statsReads, 1);
  const untouched = h.stats(); untouched.sources.codex.count = -1;
  assert.equal(h.stats().sources.codex.count, 1);
  const priceId = h.savePricingSnapshot({ fetchedAt: 1, status: 'synthetic', models: {} });
  external.prepare("UPDATE usage_events SET equivalent_cost_cents=1, quota_equivalent_cost_cents=2, cache_cost_cents=1, pricing_snapshot_id=?").run(priceId);
  assert.equal(h.unifyCodexDollarEquivalent(), 1);
  assert.equal(h.getEvent('codex', 'maintenance').equivalentCostCents, 2);
  assert.equal(h.getEventsNeedingCacheBreakdown().length, 1);
  h.db.exec('BEGIN; DELETE FROM usage_events');
  assert.equal(h.stats().count, 0); assert.equal(h.getUnpricedEvents().length, 0);
  h.db.exec('ROLLBACK');
  assert.equal(h.stats().count, 1);
  external.exec("INSERT INTO usage_events(source,event_key,timestamp,model) VALUES('codex','new',2000,'synthetic')");
  assert.ok(h.getUnpricedEvents().some(row => row.eventKey === 'new'));
  assert.equal(h.stats().count, 2);
  assert.equal(h.getQuotaConsumption({ start: 0, end: 1500 }).length, 1);
  assert.equal(h.getQuotaConsumption({ start: 0, end: 2500 }).length, 2);
  assert.equal(h.dailyModelUsage(0, 1500).reduce((n,r) => n+r.count, 0), 1);
  assert.equal(h.dailyModelUsage(0, 2500).reduce((n,r) => n+r.count, 0), 2);
});

test('large Codex checkpoints update individual observations atomically and restore after failure', t => {
  const { h, dir } = fixture(t);
  const scanner = new CodexUsageScanner(dir);
  checkpoints.restore(scanner, h, 'codex', dir);
  for (let i = 0; i < 1001; i++) scanner.collectSessionSnapshot({
    recordKey: `synthetic:${i}`, sessionId: 'session', timestamp: i,
    recordFingerprint: String(i), windows: [], samples: [],
  });
  checkpoints.commit(scanner, h, 'codex', dir);
  const saved = h.loadCache('scan-checkpoint:codex:v1').value;
  assert.equal(saved.sessionSnapshotsStored, true);
  assert.equal(saved.state.sessionSnapshots.length, 0);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM codex_checkpoint_snapshots').get().n, 1001);
  const before = h.db.prepare('SELECT value FROM codex_checkpoint_snapshots WHERE snapshot_key=?').get('synthetic:0').value;
  scanner.collectSessionSnapshot({ recordKey: 'synthetic:new', sessionId: 'session', timestamp: 2000,
    recordFingerprint: 'new', windows: [], samples: [] });
  const save = h.saveCacheSerialized.bind(h);
  h.saveCacheSerialized = () => { throw new Error('synthetic disk full'); };
  assert.throws(() => checkpoints.commit(scanner, h, 'codex', dir), /disk full/);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM codex_checkpoint_snapshots').get().n, 1001);
  checkpoints.rollback(h, 'codex');
  assert.equal(scanner.sessionSnapshots.has('synthetic:new'), false);
  h.saveCacheSerialized = save;
  scanner.collectSessionSnapshot({ recordKey: 'synthetic:new', sessionId: 'session', timestamp: 2000,
    recordFingerprint: 'new', windows: [], samples: [] });
  checkpoints.commit(scanner, h, 'codex', dir);
  assert.equal(h.db.prepare('SELECT value FROM codex_checkpoint_snapshots WHERE snapshot_key=?').get('synthetic:0').value, before);
  const restarted = new CodexUsageScanner(dir);
  checkpoints.restore(restarted, h, 'codex', dir);
  assert.equal(restarted.sessionSnapshots.size, 1002);
  assert.equal(restarted.sessionSnapshots.has('synthetic:new'), true);
});

test('cold split observations survive late conflicts, fallback, rollback and full checkpoint export', t => {
  const { h, dir } = fixture(t);
  const day = 86400000;
  const restart = () => {
    const scanner = new CodexUsageScanner(dir);
    checkpoints.restore(scanner, h, 'codex', dir);
    return scanner;
  };
  const make = (recordKey, timestamp, usedPercent) => ({
    recordKey, sessionId: 'synthetic', recordFingerprint: recordKey, timestamp,
    origin: 'session', originPath: 'synthetic.jsonl', recordIndex: timestamp,
    windows: [{ slot: 'primary', windowMinutes: 300, usedPercent, resetsAt: timestamp + 60000 }],
  });
  const original = restart();
  for (let i = 0; i < 1000; i++) original.collectSessionSnapshot(make('old:' + i, day+i, 10));
  original.collectSessionSnapshot(make('fallback', 12*day, 15));
  original.collectSessionSnapshot(make('latest', 24*day, 20));
  checkpoints.commit(original, h, 'codex', dir);
  const scanner = restart();
  const lookup = scanner.loadSessionSnapshot;
  const loaded = [];
  scanner.loadSessionSnapshot = key => { loaded.push(key); return lookup(key); };
  assert.equal(scanner.scan().rateLimit.primary.usedPercent, 20);
  assert.deepEqual(loaded, ['latest']);
  scanner.collectSessionSnapshot(make('conflict', 24*day, 25));
  assert.equal(scanner.scan().rateLimit.primary.usedPercent, 15);
  assert.deepEqual(loaded, ['latest', 'fallback']);
  checkpoints.rollback(h, 'codex');
  assert.equal(scanner.scan().rateLimit.primary.usedPercent, 20);
  scanner.collectSessionSnapshot(make('late', day + 37, 30));
  assert.equal(scanner.quotaSamples.filter(s => s.quality === 'conflicting-timestamp').length, 2);
  checkpoints.commit(scanner, h, 'codex', dir);
  const restored = restart();
  const exported = new Map(restored.checkpoint().sessionSnapshots);
  assert.equal(exported.size, 1003);
  assert.equal(exported.get('old:37').samples[0].quality, 'conflicting-timestamp');
  assert.deepEqual(exported.get('old:38'), original.sessionSnapshots.get('old:38'));
});

test('aggregate identities release superseded rows and keep exact results within their memory budget', () => {
  const cache = new ImmutableAggregateCache(32, 10);
  let builds = 0;
  for (let generation = 0; generation < 40; generation++) {
    const rows = Array.from({ length: 4 }, () => Object.freeze({ input: generation }));
    const get = () => cache.get('synthetic', rows, () => { builds++; return { total: generation * 4 }; });
    assert.equal(get().total, generation * 4); assert.equal(get().total, generation * 4);
  }
  assert.equal(builds, 40);
  const modulePath = require.resolve('../src/immutable-aggregate-cache.cjs');
  const result = spawnSync(process.execPath, ['--expose-gc', '-e', `
    const assert=require('node:assert/strict');
    const {ImmutableAggregateCache}=require(process.argv[1]);const cache=new ImmutableAggregateCache();
    let weak;
    function add(){const rows=[Object.freeze({input:10})];weak=new WeakRef(rows[0]);cache.get('x',rows,()=>({total:10}));}
    add(); let rounds=0;
    function check(){global.gc();if(++rounds<10)return setImmediate(check);assert.equal(weak.deref(),undefined);assert.equal(cache.entries.length,1);}
    setImmediate(check);
  `, modulePath], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
});

test('checkpoint revisions skip unchanged serialization, preserve failed-commit rollback and restore old format', t => {
  const { h, dir } = fixture(t);
  const scanner = new CodexUsageScanner(dir);
  checkpoints.restore(scanner, h, 'codex', dir);
  let serializations = 0; const checkpoint = scanner.checkpoint.bind(scanner);
  scanner.checkpoint = () => { serializations++; return checkpoint(); };
  checkpoints.commit(scanner, h, 'codex', dir);
  for (let i = 0; i < 30; i++) checkpoints.commit(scanner, h, 'codex', dir);
  assert.equal(serializations, 1);
  scanner.updatePlanType('plus', 1000);
  checkpoints.commit(scanner, h, 'codex', dir);
  assert.equal(serializations, 2);
  const save = h.saveCacheSerialized.bind(h);
  h.saveCacheSerialized = () => { throw new Error('synthetic disk full'); };
  scanner.updatePlanType('pro', 2000);
  assert.throws(() => checkpoints.commit(scanner, h, 'codex', dir), /disk full/);
  checkpoints.rollback(h, 'codex');
  assert.equal(scanner.planType, 'plus');
  h.saveCacheSerialized = save;
  const restarted = new CodexUsageScanner(dir);
  checkpoints.restore(restarted, h, 'codex', dir);
  assert.equal(restarted.planType, 'plus');
  restarted.updatePlanType('pro', 3000);
  checkpoints.commit(restarted, h, 'codex', dir);
  assert.equal(h.loadCache('scan-checkpoint:codex:v1').value.state.planType, 'pro');
});

test('unchanged incomplete JSONL tails skip rereads and appended complete records still import', t => {
  const { dir } = fixture(t); const file = path.join(dir, 'partial.jsonl');
  fs.writeFileSync(file, '{"type":'); const states = new Map();
  assert.equal(checkpoints.readLines(file, states, {}).changed, true);
  assert.equal(checkpoints.readLines(file, states, {}).changed, false);
  fs.appendFileSync(file, '"synthetic"}\n');
  const next = checkpoints.readLines(file, states, {});
  assert.deepEqual(next.lines, ['{"type":"synthetic"}']);
  assert.equal(next.changed, true);
});

test('short reads and an early EOF cannot mark unread complete JSONL records as checked', t => {
  const { dir } = fixture(t); const file = path.join(dir, 'short.jsonl');
  fs.writeFileSync(file, '{"n":1}\n{"n":2}\n');
  const read = fs.readSync; let calls = 0;
  const states = new Map();
  try {
    fs.readSync = (fd, buffer, offset, length, position) => {
      // A legal short read, followed by a transient EOF while stat still has
      // the original size. Boundary hashes must still use the real reader.
      if (buffer.length === 16 && ++calls <= 2) return calls === 1 ? read(fd, buffer, offset, 8, position) : 0;
      return read(fd, buffer, offset, length, position);
    };
    assert.deepEqual(checkpoints.readLines(file, states, {}).lines, ['{"n":1}']);
  } finally { fs.readSync = read; }
  assert.equal(states.get(file).tailChecked, false);
  assert.deepEqual(checkpoints.readLines(file, states, {}).lines, ['{"n":2}']);
});

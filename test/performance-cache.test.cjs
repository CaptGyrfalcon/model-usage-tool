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

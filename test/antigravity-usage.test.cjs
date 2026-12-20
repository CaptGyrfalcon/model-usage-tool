const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const a = require('../src/antigravity-usage.cjs'), fixture = require('./antigravity-fixture.cjs');
const { priceEvent, builtInSnapshot, officialApiPrice } = require('../src/pricing.cjs');
const { UsageHistory } = require('../src/history.cjs');
function temp(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-usage-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
test('Hub metadata has disjoint input/cache, thinking included once, immutable model and no prompt/header/identity leakage', () => {
  const now = Date.now(); const row = { idx: 0, data: fixture.generator() };
  const [e] = a.eventsFromMetadata(row, () => ({ metadata: fixture.step(now) }));
  assert.equal(e.input, 100); assert.equal(e.output, 30); assert.equal(e.cacheRead, 200); assert.equal(e.reasoning, 10);
  assert.equal(e.timestamp, now); assert.equal(e.model, 'gemini-4-hydrogen');
  assert.equal(e.fastKnown, true); assert.equal(e.fast, false); assert.equal(e.tierSource, 'user-confirmed');
  assert.doesNotMatch(JSON.stringify(e), /PRIVATE|response-one|execution-one/);
  const price = priceEvent(e, builtInSnapshot(now));
  assert.ok(Math.abs(price.equivalentCostCents - .039) < 1e-10); // $0.00039, including cache and reasoning exactly once.
  assert.equal(price.quotaEquivalentCostCents, null);
  assert.deepEqual(a.eventsFromMetadata(row, () => ({ metadata: fixture.step(now, false) })), []);
});
test('retry_infos includes final attempt; forks and tool splits deduplicate by response while real retries stay distinct', () => {
  const now = Date.now(), stepAt = () => ({ metadata: fixture.step(now) });
  const attempts = [fixture.usage({ id: 'retry-one' }), fixture.usage({ id: 'response-one' })];
  const row = { idx: 0, data: fixture.generator({ attempts }) };
  const first = a.eventsFromMetadata(row, stepAt);
  assert.equal(first.length, 2); assert.notEqual(first[0].eventKey, first[1].eventKey);
  assert.deepEqual(a.eventsFromMetadata({ idx: 99, data: fixture.generator({ attempts, execution: 'fork-execution', stepIndex: 7 }) }, stepAt), first);
  const mixed = a.eventsFromMetadata({ idx: 0, data: fixture.generator({ attempts: [fixture.usage({ id: 'other-model-retry', modelEnum: 2 }), fixture.usage()] }) }, stepAt);
  assert.equal(mixed[0].model, 'unknown'); assert.equal(mixed[1].model, 'gemini-4-hydrogen');
  assert.throws(() => a.fields(Buffer.from([0x0a, 100, 1]), new Set([1])), /truncated/);
});
test('incremental SQLite read and durable checkpoint survive restart and updates without losing history or counting forks twice', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-usage-')), file = path.join(dir, 'conversation.db'), db = fixture.database(file); db.close();
  const history = new UsageHistory(path.join(dir, 'widget.sqlite')); t.after(() => { history.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  // Use a separate directory for source DBs; the widget DB is never an input.
  const source = path.join(dir, 'source'); fs.mkdirSync(source); fs.renameSync(file, path.join(source, 'conversation.db'));
  const scanner = new a.AntigravityUsageScanner(source), first = scanner.scan();
  assert.equal(first.events.length, 1); assert.deepEqual(first.scanErrors, []); history.upsertEvents(first.events);
  assert.equal(scanner.scan().events.length, 0);
  const restored = new a.AntigravityUsageScanner(source); restored.restore(scanner.checkpoint());
  assert.equal(restored.scan().events.length, 0);
  fs.copyFileSync(path.join(source, 'conversation.db'), path.join(source, 'fork.db'));
  history.upsertEvents(restored.scan().events); assert.equal(history.getEvents({ sources: 'antigravity' }).length, 1);
  const writer = new (require('node:sqlite').DatabaseSync)(path.join(source, 'conversation.db'));
  try { writer.prepare('UPDATE gen_metadata SET data=? WHERE idx=0').run(fixture.generator({ input: 250 })); }
  finally { writer.close(); }
  const corrected = restored.scan(); assert.equal(corrected.events[0].input, 250);
  history.upsertEvents(corrected.events); assert.equal(history.getEvents({ sources: 'antigravity' }).length, 1);
  assert.equal(history.getEvents({ sources: 'antigravity' })[0].input, 250);
  fs.unlinkSync(path.join(source, 'conversation.db'));
  restored.scan(); assert.equal(history.getEvents({ sources: 'antigravity' }).length, 1);
});
test('large Hub model metadata imports once, skips prompt bytes and preserves the original request price', t => {
  const dir = temp(t), now = Date.UTC(2026, 10, 27, 12);
  const file = path.join(dir, 'large.db'), db = fixture.database(file, now);
  const { field, message, usage } = fixture;
  const stats = usage({ id: 'large-response' });
  const model = message(field(2, Buffer.alloc(5 * 1024 * 1024, 65)), field(4, stats),
    field(17, field(2, stats)), field(22, 'gemini-4-neon'));
  const data = message(field(1, model), field(2, 1));
  try {
    db.prepare('UPDATE gen_metadata SET data=? WHERE idx=0').run(data);
  } finally { db.close(); }
  const scanner = new a.AntigravityUsageScanner(dir);
  const result = scanner.scan();
  assert.deepEqual(result.scanErrors, []);
  assert.equal(result.events.length, 1);
  const [event] = result.events;
  const [small] = a.eventsFromMetadata({ idx: 0, data: fixture.generator({ model: 'gemini-4-neon', id: 'large-response' }) },
    () => ({ metadata: fixture.step(now) }));
  assert.deepEqual(event, small);
  assert.ok(Math.abs(officialApiPrice(event, builtInSnapshot(now)).equivalentCostCents - .078) < 1e-10);
  assert.ok(JSON.stringify(scanner.checkpoint()).length < 4096);
  const restored = new a.AntigravityUsageScanner(dir);
  restored.restore(scanner.checkpoint());
  assert.deepEqual(restored.scan().events, []);
  assert.throws(() => a.fields(model, new Set([4])), /invalid metadata/);
  assert.throws(() => a.eventsFromMetadata({ idx: 0, data: data.subarray(0, -4) }, () => null), /truncated/);
});

test('exact API catalog, long context, unknown models and unknown Claude write TTL keep honest prices', () => {
  const snapshot = builtInSnapshot(), event = { source: 'antigravity', model: 'gemini-4-hydrogen', input: 1000000, output: 1000000, cacheRead: 1000000, cacheWrite: 0, fastKnown: false };
  assert.equal(priceEvent(event, snapshot).equivalentCostCents, 907.5);
  assert.equal(priceEvent({ ...event, model: 'gemini-4-hydrogen-unknown-suffix' }, snapshot).equivalentCostCents, null);
  assert.equal(priceEvent({ ...event, model: 'claude-sonnet-5-5', cacheWrite: 1 }, snapshot).equivalentCostCents, null);
  assert.ok(Math.abs(priceEvent({ ...event, model: 'gemini-3.1-pro-preview', input: 200001, cacheRead: 0, output: 0 }, snapshot).inputCostCents - 80.0004) < 1e-8);
});
test('Antigravity Opus 5.5 Medium uses the Opus 5.5 API rates without inferring speed', () => {
  const snapshot = builtInSnapshot();
  const event = { source: 'antigravity', model: 'claude-opus-5-5-medium',
    input: 1_000_000, output: 1_000_000, reasoning: 500_000, cacheRead: 1_000_000, cacheWrite: 0, fastKnown: false };
  const priced = priceEvent(event, snapshot);
  assert.equal(priced.inputCostCents, 400);
  assert.equal(priced.outputCostCents, 2000);
  assert.equal(priced.cacheReadCostCents, 20);
  assert.equal(priced.equivalentCostCents, 2420);
  assert.equal(priced.quotaEquivalentCostCents, null);
  assert.equal(priced.pricingStatus, 'official-rate-tier-unknown');
  assert.equal(priceEvent({ ...event, model: 'claude-opus-5-5-unverified' }, snapshot).equivalentCostCents, null);
  assert.equal(priceEvent({ ...event, cacheWrite: 1 }, snapshot).equivalentCostCents, null);
});
test('Google price parser selects Standard/global and refuses broken tables instead of switching to Priority', () => {
  const { parse } = require('../src/antigravity-pricing.cjs');
  const table = (input, output) => `<table><tr><td>Gemini 4 Hydrogen</td><td>Input (text, image, video, audio)</td><td>Global</td><td>$${input}</td><td>$0.075</td><td>$1.875 ***</td></tr><tr><td>Text output (response and reasoning)</td><td>Global</td><td>$${output}</td></tr></table>`;
  const model = parse(table(1.5,7.5) + table(2.7,13.5), Date.parse('2026-11-14'))['gemini-4-hydrogen'];
  assert.equal(model.standard.short.input, 1.5); assert.equal(model.standard.short.output, 7.5);
  assert.equal(model.standard.short.cacheWrite, 1.5);
  assert.throws(() => parse(table(1.5,7.5).replace('Text output', 'Changed output')), /原价/);
});

test('Helium prices exact Hub and CLI names independently of Hydrogen, including the cache write boundary', () => {
  const startsAt = Date.parse('2027-01-12T00:00:00Z');
  const snapshot = builtInSnapshot(startsAt - 1);
  const rows = require('../src/pricing-table.cjs').flattenPricingSnapshot(snapshot, { source: 'antigravity' });
  assert.deepEqual(rows.filter(row => row.model.includes('helium')).map(row => row.model), ['gemini-helium']);
  const saved = snapshot.modelsBySource.antigravity;
  const refreshed = require('../src/antigravity-pricing.cjs').mergeModels(saved, {}, startsAt);
  assert.equal(refreshed['gemini-helium'].standard.short.cacheWrite, 1.875);
  assert.equal(saved['gemini-helium'].standard.short.cacheWrite, 1.5);
  const [event] = a.eventsFromMetadata({ idx: 0, data: fixture.generator({ model: 'gemini-4-helium' }) },
    () => ({ metadata: fixture.step(startsAt - 1) }));
  assert.equal(event.model, 'gemini-4-helium');
  assert.equal(event.effort, null);
  assert.equal(event.fastKnown, true);
  assert.equal(event.fast, false);
  for (const base of ['gemini-helium', 'gemini-4-helium']) {
    for (const suffix of ['', '-low', '-medium', '-high', '-xhigh']) {
      const usage = { ...event, model: base + suffix, input: 1e6, cacheRead: 1e6, output: 1e6, cacheWrite: 1e6 };
      const priced = priceEvent(usage, snapshot);
      assert.equal(priced.equivalentCostCents, 1057.5);
      assert.equal(priced.quotaEquivalentCostCents, null);
      assert.equal(officialApiPrice(usage, snapshot).equivalentCostCents, 1057.5);
      assert.equal(officialApiPrice({ ...usage, timestamp: startsAt }, snapshot).cacheWriteCostCents, 187.5);
    }
  }
  for (const model of ['gemini-4-helium-fast', 'gemini-helium-high-preview', 'cursor-gemini-helium']) {
    assert.equal(priceEvent({ ...event, model }, snapshot).equivalentCostCents, null);
    assert.equal(officialApiPrice({ ...event, model }, snapshot), null);
  }
});

test('Gemini 4 Neon Standard counts cached input and thinking once across context lengths', () => {
  const now = Date.parse('2026-11-20T00:00:00Z');
  const snapshot = builtInSnapshot(now);
  const [event] = a.eventsFromMetadata({ idx: 0, data: fixture.generator({ model: 'gemini-4-neon' }) },
    () => ({ metadata: fixture.step(now) }));
  const priced = priceEvent(event, snapshot);
  assert.ok(Math.abs(priced.equivalentCostCents - .078) < 1e-10);
  assert.equal(priced.quotaEquivalentCostCents, null);
  assert.equal(priceEvent({ ...event, model: 'gemini-pro-orchestrator-neon' }, snapshot).equivalentCostCents, priced.equivalentCostCents);
  assert.equal(priceEvent({ ...event, model: 'gemini-4-neon-b' }, snapshot).equivalentCostCents, priced.equivalentCostCents);
  assert.equal(priceEvent({ ...event, model: 'gemini-4-neon-unverified' }, snapshot).equivalentCostCents, null);
  assert.equal(priceEvent({ ...event, source: 'cursor' }, snapshot).equivalentCostCents, null);
  for (const effort of ['low', 'medium', 'high', 'xhigh']) {
    const longer = priceEvent({ ...event, model: `gemini-4-neon-${effort}`, input: 510000 }, snapshot);
    assert.equal(longer.inputCostCents, 153);
    assert.equal(longer.outputCostCents, priced.outputCostCents);
  }
  const futureSnapshot = builtInSnapshot(Date.parse('2027-02-01T00:00:00Z'));
  const write = { ...event, cacheWrite: 1000000 };
  assert.equal(priceEvent(write, futureSnapshot).cacheWriteCostCents, 300);
  assert.equal(priceEvent({ ...write, timestamp: Date.parse('2027-01-12T00:00:00Z') }, snapshot).cacheWriteCostCents, 375);
});

test('Antigravity normalizes exact Gemini aliases and marks model requests as non-Fast', () => {
  const now = Date.now();
  const pairs = [
    ['gemini-pro-orchestrator-neon', 'gemini-4-neon'],
    ['gemini-pro-orchestrator', 'gemini-4-carbon'],
    ['gemini-pro-orchestrator-argon', 'gemini-4-argon'],
    ['gemini-flash-worker-agy', 'gemini-4-hydrogen'],
    ['gemini-3.8-flash-tiered', 'gemini-3.8-flash'],
  ];
  for (const [raw, canonical] of pairs) {
    const parseModel = model => a.eventsFromMetadata({ idx: 0, data: fixture.generator({ model, tier: 'fast' }) },
      () => ({ metadata: fixture.step(now) }))[0];
    const event = parseModel(raw);
    assert.equal(event.model, canonical);
    assert.equal(event.eventKey, parseModel(canonical).eventKey);
    assert.equal(event.fast, false);
    assert.equal(event.fastKnown, true);
    assert.equal(event.serviceTier, 'standard');
    assert.equal(event.tierSource, 'user-confirmed');
    const claude = parseModel('claude-sonnet-5-5');
    assert.equal(claude.fast, true);
    assert.equal(claude.tierSource, 'local-request-observed');
  }
  const neonB = a.eventsFromMetadata({ idx: 0, data: fixture.generator({ model: 'gemini-4-neon-b', tier: 'fast' }) },
    () => ({ metadata: fixture.step(now) }))[0];
  assert.equal(neonB.model, 'gemini-4-neon-b');
  assert.equal(neonB.fast, false);
  assert.equal(neonB.fastKnown, true);
  assert.equal(neonB.serviceTier, 'standard');
  assert.equal(neonB.tierSource, 'user-confirmed');
});

test('Gemini migration renames and prices historical aliases while retaining locked direct-model amounts', t => {
  const dir = temp(t);
  const { DatabaseSync } = require('node:sqlite');
  class Fixture extends UsageHistory { migrateLegacyHistory() {} }
  const history = new Fixture(path.join(dir, 'history.sqlite'));
  const backupPath = path.join(dir, 'before.sqlite');
  const now = Date.parse('2026-11-15T00:00:00Z');
  try {
    const snapshot = builtInSnapshot(now);
    snapshot.id = history.savePricingSnapshot(snapshot);
    const request = { source: 'antigravity', timestamp: now, input: 100, cacheRead: 200, output: 30, reasoning: 10,
      pricingStatus: 'unavailable', fastKnown: false };
    history.upsertEvents([
      { ...request, eventKey: 'worker', model: 'gemini-flash-worker-agy' },
      { ...request, eventKey: 'planner', model: 'gemini-pro-orchestrator-neon' },
      { ...request, eventKey: 'neon-b', model: 'gemini-4-neon-b' },
      { ...request, eventKey: 'direct', model: 'gemini-4-neon', equivalentCostCents: 123, pricingStatus: 'official-rate-tier-unknown' },
      { ...request, eventKey: 'tiered', model: 'gemini-3.8-flash-tiered' },
      { ...request, eventKey: 'already-normalized', model: 'gemini-4-hydrogen', fastKnown: true,
        serviceTier: 'standard', tierSource: 'user-confirmed', equivalentCostCents: 1, pricingStatus: 'official-rate' },
      { ...request, eventKey: 'claude', model: 'claude-sonnet-5-5' },
      { ...request, eventKey: 'cursor', source: 'cursor', model: 'gemini-flash-worker-agy' },
    ]);
    const stored = (key, source = 'antigravity') => history.getEvent(source, key);
    const untouched = [stored('claude'), stored('cursor', 'cursor'), stored('already-normalized')];
    assert.deepEqual(history.applyAntigravityGeminiAccounting(snapshot, { backupPath }),
      { updated: 5, reclassified: 3, backfilled: 4, backupPath });
    const backup = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const old = backup.prepare("SELECT model, fast FROM usage_events WHERE event_key='worker'").get();
      assert.equal(old.model, 'gemini-flash-worker-agy'); assert.equal(old.fast, null);
    } finally { backup.close(); }
    for (const [key, model, amount] of [['worker', 'gemini-4-hydrogen', .039], ['planner', 'gemini-4-neon', .078],
      ['neon-b', 'gemini-4-neon-b', .078], ['tiered', 'gemini-3.8-flash', .02025]]) {
      const event = stored(key);
      assert.equal(event.model, model);
      assert.equal(event.fast, false); assert.equal(event.fastKnown, true);
      assert.equal(event.pricingSnapshotId, snapshot.id);
      assert.ok(Math.abs(event.equivalentCostCents - amount) < 1e-10);
      assert.equal(event.quotaEquivalentCostCents, null);
      assert.equal(event.input, request.input); assert.equal(event.reasoning, request.reasoning);
    }
    assert.equal(stored('direct').equivalentCostCents, 123);
    assert.equal(stored('direct').pricingStatus, 'official-rate');
    assert.equal(stored('direct').fastKnown, true);
    assert.deepEqual([stored('claude'), stored('cursor', 'cursor'), stored('already-normalized')], untouched);
    assert.equal(history.applyAntigravityGeminiAccounting(snapshot, { backupPath }).alreadyApplied, true);
  } finally { history.close(); }
});

test('Gemini 3.8 Flash uses the official paid rate for the request date across the January cutover', () => {
  const { mergeFallbackCatalog } = require('../src/pricing.cjs');
  const before = Date.parse('2026-12-31T23:59:59Z'), after = before + 1000;
  const old = builtInSnapshot(before);
  delete old.modelsBySource.antigravity['gemini-3.8-flash'].standardSchedule;
  old.modelsBySource.antigravity['gemini-3.8-flash'].standard.short.input = 1.5;
  const current = mergeFallbackCatalog(old, before);
  const later = mergeFallbackCatalog(current, after);
  assert.equal(current.modelsBySource.antigravity['gemini-3.8-flash'].standard.short.input, .75);
  assert.equal(later.modelsBySource.antigravity['gemini-3.8-flash'].standard.short.input, 1.5);
  const event = { source: 'antigravity', model: 'gemini-3.8-flash-tiered', input: 100, cacheRead: 200, output: 30 };
  assert.ok(Math.abs(priceEvent({ ...event, timestamp: before }, later).equivalentCostCents - .02025) < 1e-10);
  assert.ok(Math.abs(priceEvent({ ...event, timestamp: after }, current).equivalentCostCents - .0405) < 1e-10);
});

test('Google tables import Helium, Neon and Hydrogen from Standard only', () => {
  const { parse } = require('../src/antigravity-pricing.cjs');
  const rows = (name, input, cache, output, write) => `| Gemini 4 ${name} | Input (text, image, video, audio) | Global | $${input} | $${cache} | $${write} *** |
| | | Non-global | $99 | $99 | $99 |
| | Text output (response and reasoning) | Global | $${output} | | |
| | | Non-global | $99 | | |`;
  const neon = rows('Neon', 3, .15, 15, 3.75);
  const hydrogen = rows('Hydrogen', 1.5, .075, 7.5, 1.875);
  const helium = rows('Helium', 1.6, .08, 8, 2).replace('Gemini 4 Helium', 'Gemini Helium');
  const priority = [helium.replace('$1.6', '$2.7'), rows('Neon', 5.4, .27, 27, 6.75), rows('Hydrogen', 2.7, .135, 13.5, 3.375)].join('\n');
  const now = Date.parse('2026-11-20T00:00:00Z');
  const fromMarkdown = parse(`### Standard\n\n${neon}\n${hydrogen}\n${helium}\n\n### Priority\n\n${priority}`, now);
  assert.deepEqual(fromMarkdown['gemini-4-neon'].standard.short, { input: 3, cacheRead: .15, output: 15, cacheWrite: 3 });
  const toHtml = table => '<table>' + table.split('\n').map(line => '<tr>'
    + line.split('|').slice(1, -1).map(value => `<td>${value.trim()}</td>`).join('') + '</tr>').join('') + '</table>';
  assert.deepEqual(fromMarkdown['gemini-helium'].standard.short, { input: 1.6, cacheRead: .08, output: 8, cacheWrite: 1.6 });
  assert.equal(parse(toHtml(hydrogen) + toHtml(priority), now)['gemini-helium'], undefined);
  const missingOutput = helium.split('\n')[0] + '\n' + hydrogen;
  assert.throws(() => parse(toHtml(missingOutput), now), /原价/);
  const fromHtml = parse(toHtml(`${neon}\n${hydrogen}\n${helium}`) + toHtml(priority), now);
  assert.deepEqual(fromHtml, fromMarkdown);
  assert.equal(parse(`### Standard\n\n${hydrogen}\n\n### Priority\n\n${priority}`, now)['gemini-4-neon'], undefined);
  assert.equal(parse(toHtml(hydrogen) + toHtml(priority), now)['gemini-4-neon'], undefined);
});

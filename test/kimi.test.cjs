const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const kimi = require('../src/kimi.cjs');
const { UsageHistory } = require('../src/history.cjs');
const { builtInSnapshot, priceEvent } = require('../src/pricing.cjs');
const { buildModelUsage, getTrendUsage } = require('../src/lib.cjs');
const { buildQuotaTimeline, livePointsFromSnapshot } = require('../src/quota-timeline.cjs');
const { buildQuotaInsights } = require('../src/quota-insights.cjs');
const { meterRows, meterRings } = require('../src/taskbar-meters.cjs');
const { flattenPricingSnapshot } = require('../src/pricing-table.cjs');
const { getReceipt } = require('../src/receipt.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-kimi-test-'));
  const history = new UsageHistory(path.join(dir, 'history.sqlite'));
  const file = path.join(dir, 'credentials.json');
  fs.writeFileSync(file, JSON.stringify({ access_token: 'synthetic-key', refresh_token: 'private-refresh' }));
  t.after(() => { history.db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, history, file };
}
const payload = (now, ratio = .125) => ({ email: 'private@example.invalid', usages: {
  limit_5h: { used_ratio: ratio, reset_time: new Date(now + 3600000).toISOString() },
  limit_7d: { used_ratio: 1, reset_time: new Date(now + 86400000).toISOString() },
  limit_month_total: { used_ratio: 0, reset_time: new Date(now + 15 * 86400000).toISOString() },
  limit_month_code: { used_ratio: '0.25', reset_time: new Date(now + 15 * 86400000).toISOString() },
} });

test('Kimi desktop/legacy quotas preserve independent windows, zero, full and unknown values', () => {
  const now = Date.now(), result = kimi.normalizeStatus(payload(now), now);
  assert.deepEqual(result.quota.windows.map(w => w.percentRemaining), [87.5, 0, 100, 75]);
  assert.equal(result.quota.windows[2].startsAt, null);
  assert.equal(result.quota.windows[2].windowMinutes, null);
  assert.doesNotMatch(JSON.stringify(result), /private@example/);
  for (const v of [-1, 2, null, '', true, 'invalid']) {
    const data = payload(now, v);
    assert.equal(kimi.normalizeStatus(data, now).quota.windows.some(w => w.id === 'kimi-300'), false);
  }
  assert.throws(() => kimi.normalizeStatus({ usages: {} }), /未知/);
  const legacy = kimi.normalizeStatus({ usage: { limit: 100, remaining: 40 }, limits: [
    { window: { duration: 5, timeUnit: 'HOUR' }, detail: { limit: 100, used: 0 } },
    { window: { duration: 1, timeUnit: 'DAY' }, detail: { limit: -1, used: 0 } },
  ] }, now);
  assert.deepEqual(legacy.quota.windows.map(w => w.percentRemaining), [40, 100]);
});

test('Kimi read-only auth query isolates accounts, sanitizes failures and never resamples cached quota', async t => {
  const { history, file } = fixture(t), now = Date.now(); let calls = 0;
  const fetchImpl = async (url, options) => {
    calls++; assert.equal(url, 'https://api.kimi.com/coding/v1/usages');
    assert.equal(options.redirect, 'error'); assert.equal(options.body, undefined);
    assert.equal(options.headers.Authorization, 'Bearer synthetic-key');
    return { ok: true, json: async () => payload(now) };
  };
  const fresh = await kimi.fetchSubscription(history, { now, file, fetchImpl });
  assert.equal(fresh.ok, true); assert.equal(history.getQuotaSamples({ source: 'kimi' }).length, 4);
  const cached = await kimi.fetchSubscription(history, { now: now + 1000, file, fetchImpl });
  assert.equal(cached.cached, true); assert.equal(calls, 1); assert.equal(cached.sampledAt, now);
  const failed = await kimi.fetchSubscription(history, { now: now + 30 * 86400000, file, fetchImpl: async () => { throw new Error('synthetic-key private transport'); } });
  assert.equal(failed.cached, true); assert.equal(failed.sampledAt, now);
  assert.ok(failed.quota.windows.every(w => w.expired));
  assert.doesNotMatch(JSON.stringify(failed), /synthetic-key|private transport/);
  assert.equal(history.getQuotaSamples({ source: 'kimi' }).length, 4);
  fs.writeFileSync(file, JSON.stringify({ access_token: 'second-key' }));
  const second = await kimi.fetchSubscription(history, { now, file, fetchImpl: async () => ({ ok: false, status: 401 }) });
  assert.equal(second.quota, undefined); assert.notEqual(second.accountKey, fresh.accountKey);
  assert.match(second.error, /重新登录/);
  assert.doesNotMatch(JSON.stringify(history.db.prepare('SELECT value FROM app_cache').all()), /synthetic-key|second-key|private-refresh|private@example/);
});

test('Kimi wire records deduplicate response updates and forks while retaining retries, model changes and child agents', async t => {
  const { dir, history } = fixture(t), now = Date.now(), file = path.join(dir, 'wire.jsonl');
  const record = (type, payload, offset = 0) => JSON.stringify({ timestamp: (now + offset) / 1000, message: { type, payload } });
  const usage = { input_other: 10, output: 3, input_cache_read: 20, input_cache_creation: 2 };
  const records = [record('TurnBegin', { id: 'turn-a', model: 'kimi-for-coding', effort: 'max', user_input: 'private conversation' }),
    record('StatusUpdate', { message_id: 'response-a', token_usage: usage }),
    record('StatusUpdate', { message_id: 'response-a', token_usage: usage }),
    record('StepBegin', { model: 'k3' }, 10),
    record('StatusUpdate', { message_id: 'retry-b', token_usage: usage }, 20),
    record('SubagentEvent', { agent_id: 'child', event: { type: 'StatusUpdate', payload: { message_id: 'child-c', token_usage: usage } } }, 30),
  ];
  fs.writeFileSync(file, records.join('\n') + '\n');
  const scanner = new kimi.KimiUsageScanner(dir), scan = await scanner.scan();
  assert.equal(scan.events.length, 3); assert.equal(scan.events[1].model, 'k3');
  assert.equal(scan.events[2].model, 'unknown'); assert.equal(scan.events[0].fastKnown, false);
  assert.deepEqual([scan.events[0].input, scan.events[0].cacheRead, scan.events[0].cacheWrite, scan.events[0].output], [10, 20, 2, 3]);
  assert.doesNotMatch(JSON.stringify(scan), /private conversation|turn-a|response-a/);
  history.upsertEvents(scan.events.map(e => ({ ...e, ...priceEvent(e, builtInSnapshot(now)) })));
  fs.mkdirSync(path.join(dir, 'fork')); fs.copyFileSync(file, path.join(dir, 'fork/wire.jsonl'));
  history.upsertEvents((await scanner.scan()).events);
  assert.equal(history.getEvents({ sources: 'kimi' }).length, 3);
  const restored = new kimi.KimiUsageScanner(dir); restored.restore(scanner.checkpoint());
  assert.equal((await restored.scan()).events.length, 0);
  fs.appendFileSync(file, '{"unfinished');
  assert.ok((await scanner.scan()).scanErrors.length);
  assert.equal(history.getEvents({ sources: 'kimi' }).length, 3);
});

test('Kimi history totals feed models, trends and receipts; missing catalog never borrows Cursor pricing', t => {
  const { history } = fixture(t), now = Date.now();
  const e = { source: 'kimi', eventKey: 'kimi:synthetic', timestamp: now - 1000, model: 'kimi-k2.8',
    input: 10, output: 3, cacheRead: 20, cacheWrite: 2, fastKnown: false, count: 1 };
  const pricing = builtInSnapshot(now);
  pricing.models[e.model] = { standard: { short: { input: 10, output: 10, cacheRead: 10, cacheWrite: 10 } } };
  assert.equal(priceEvent(e, pricing).equivalentCostCents, null);
  assert.ok(flattenPricingSnapshot(pricing, { source: 'kimi' }).every(row => row.model !== e.model));
  history.upsertEvents([{ ...e, ...priceEvent(e, pricing) }]);
  const events = history.getEvents({ sources: 'kimi' });
  assert.equal(buildModelUsage(events, 'all', now).sources.kimi.eventCount, 1);
  assert.equal(getTrendUsage({ count: 1, unit: "day" }, now, history).sources.kimi.trends.custom.reduce((n, p) => n + p.total, 0), 35);
  const receipt = getReceipt(history, { period: 'day', source: 'kimi', date: new Date(now).toLocaleDateString('en-CA') });
  assert.equal(receipt.rows.reduce((n, r) => n + r.input + r.output + r.cacheRead + r.cacheWrite, 0), 35); assert.equal(receipt.rows[0].unpriced, 1);
});

test('installed Kimi desktop wire 1.5 imports final metadata, subagents and inherited records without importing content', async t => {
  const { dir, history } = fixture(t), now = Date.now();
  const rows = [{ type: 'metadata', protocol_version: '1.5', created_at: now - 60000 }];
  const append = (id, model, output = 3) => rows.push({ type: 'agent.message.appended', kind: 'event', time: now,
    message: { message: { role: 'assistant', content: [{ type: 'text', text: 'private answer' }] },
      meta: { messageId: id, model: { provider: 'managed:kimi-code', model }, usage: {
        inputOther: 10, inputCacheRead: 20, inputCacheCreation: 2, output, raw: { secret: 'do-not-import' } },
        headers: { Authorization: 'private-auth' } } } });
  append('desktop-a', 'kimi-for-coding'); append('desktop-b', 'k3-256k'); append(undefined, 'kimi-for-coding-highspeed');
  for (const session of ['original', 'fork']) {
    const folder = path.join(dir, session, 'agents/main'); fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'wire.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  }
  const scan = await new kimi.KimiUsageScanner(dir).scan();
  assert.equal(scan.events.length, 3); assert.equal(scan.scanErrors.length, 0);
  assert.equal(scan.events[2].fastKnown, true); assert.equal(scan.events[2].fast, true);
  assert.equal(scan.events[0].effort, null);
  assert.doesNotMatch(JSON.stringify(scan), /private answer|private-auth|do-not-import|desktop-a/);
  history.upsertEvents(scan.events);
  assert.equal(history.getEvents({ sources: 'kimi' }).length, 3);
});

test('Kimi monthly history can estimate pace without inventing a quota balance or a forecast', () => {
  const now = new Date(2026, 10, 22, 15).getTime(), subscription = kimi.normalizeStatus(payload(now), now);
  subscription.quota.windows.forEach(w => { w.pool = `${w.id}:account`; });
  const data = { kimi: { subscription, quota: subscription.quota } };
  const samples = livePointsFromSnapshot(data, now);
  assert.equal(samples.length, 4);
  const monthly = buildQuotaTimeline(samples, { pool: 'kimi-month-total', now });
  assert.deepEqual(monthly.cycle.reference, {
    startAt: new Date(2026, 10, 7, 15).getTime(), endAt: subscription.quota.windows[2].resetsAt,
    estimated: true, basis: 'subscription-month',
  });
  const insights = buildQuotaInsights(data, now);
  assert.equal(insights.find(w => w.id === 'kimi-month-total').forecast.status, 'unknown');
  assert.ok(meterRows({ data }, now).rows.find(w => w.label === 'Kimi').meters.every(w => w.remainingCents === null));
  subscription.cached = true;
  assert.equal(livePointsFromSnapshot(data, now).length, 0);
});

test('Kimi taskbar and timeline use the same monthly start across a short month', async t => {
  const { history, file } = fixture(t);
  const at = (month, day) => new Date(2026, month - 1, day, 15).getTime();
  const now = at(2, 14), resetsAt = at(2, 28), priorReset = at(1, 31);
  const { accountKey } = kimi.readCredential(file);
  const totalPool = `kimi-month-total:${accountKey}`;
  for (const [pool, reset, timestamp] of [[totalPool, priorReset, at(1, 25)],
    ['kimi-month-total:another-account', at(1, 29), at(1, 28)]]) {
    history.saveQuotaSample({ source: 'kimi', pool, resetsAt: reset, timestamp, usedPercent: 50 });
  }
  const data = payload(now);
  for (const key of ['limit_month_total', 'limit_month_code']) data.usages[key].reset_time = new Date(resetsAt).toISOString();
  const subscription = await kimi.fetchSubscription(history, { file, now, fetchImpl: async () => ({ ok: true, json: async () => data }) });
  const ring = meterRings({ data: { kimi: subscription } }, now).rings.find(r => r.id === 'kimi');
  assert.equal(ring.pace, 50);
  assert.equal(ring.paceEstimated, true);
  assert.equal(ring.shortPace, 20);
  assert.equal(ring.shortPaceEstimated, false);
  assert.equal(ring.details.find(w => w.label === '月度 Code').pace, null, 'ambiguous month end needs history for this pool');
  const samples = history.getQuotaSamples({ source: 'kimi' }).filter(w => w.pool.endsWith(`:${accountKey}`));
  const timeline = buildQuotaTimeline(samples, { pool: 'kimi-month-total', now });
  assert.deepEqual(timeline.cycle.reference, { startAt: priorReset, endAt: resetsAt, estimated: true, basis: 'previous-reset' });
  const cached = await kimi.fetchSubscription(history, { file, now: now + 1000, cachedOnly: true });
  assert.equal(cached.quota.windows.find(w => w.pool === totalPool).paceStartAt, priorReset);
  assert.equal(cached.sampledAt, now);
});

test('Kimi suppresses a monthly reference if a new deadline appears before the previous reset', () => {
  const pool = 'kimi-month-code:synthetic';
  const at = (month, day) => new Date(2026, month - 1, day, 15).getTime();
  const samples = [[at(10, 22), at(11, 22)], [at(11, 20), at(12, 18)], [at(11, 25), at(12, 18)]]
    .map(([timestamp, resetsAt]) => ({ source: 'kimi', pool, timestamp, resetsAt, usedPercent: 10 }));
  const timeline = buildQuotaTimeline(samples, { pool: 'kimi-month-code', now: at(11, 25) });
  assert.equal(timeline.cycle.reference, null, 'later samples cannot hide an early reset');
});

test('desktop agent-loop is replaced by step-bound actual request evidence without double-counting usage records or forks', async t => {
  const { dir, history } = fixture(t), now = Date.now();
  const file = path.join(dir, 'wire.jsonl'), rows = [{ type: 'metadata', created_at: now }];
  const put = (type, data) => rows.push({ type, time: now + rows.length, agentId: 'main', ...data });
  const usage = { inputOther: 10, inputCacheRead: 20, inputCacheCreation: 2, output: 3 };
  const step = (n, model, effort, id) => {
    put('context.append_loop_event', { event: { type: 'step.begin', uuid: `step-${n}`, turnId: 0, step: n } });
    put('llm.request', { kind: 'loop', model, modelAlias: `kimi-code/${model}`, thinkingEffort: effort, turnStep: `0.${n}` });
    put('usage.record', { model: 'kimi-code/k3.1-pro-highspeed', usage, usageScope: 'turn' });
    put('agent.message.appended', { message: { message: { role: 'assistant', content: 'private-answer' },
      meta: { messageId: id, model: { provider: 'agent-loop', model: 'agent-loop' }, usage } } });
    put('context.append_loop_event', { event: { type: 'step.end', uuid: `step-${n}`, turnId: 0, step: n, messageId: id, usage } });
  };
  put('profile.bind', { modelAlias: 'kimi-code/k3', thinkingEffort: 'low' });
  step(1, 'kimi-for-coding', 'max', 'reply-a');
  put('config.update', { modelAlias: 'kimi-code/k3-256k', thinkingEffort: 'low' });
  step(2, 'k3-256k', 'low', 'reply-b');
  put('config.update', { modelAlias: 'kimi-code/kimi-for-coding-highspeed', thinkingEffort: 'high' });
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n');
  const scanner = new kimi.KimiUsageScanner(dir), first = await scanner.scan();
  assert.deepEqual(first.events.map(e => [e.model, e.effort]), [['kimi-for-coding', 'max'], ['k3-256k', 'low']]);
  assert.equal(first.events.length, 2); assert.equal(first.scanErrors.length, 0);
  const total = events => events.reduce((n, e) => n + e.input + e.output + e.cacheRead + e.cacheWrite, 0);
  assert.equal(total(first.events), 70);
  // Re-import repairs previously saved placeholder names on the same IDs.
  history.upsertEvents(first.events.map(e => ({ ...e, model: 'agent-loop', effort: null })));
  history.upsertEvents(first.events);
  assert.equal(history.getEvents({ sources: 'kimi' }).length, 2);
  assert.equal(total(history.getEvents({ sources: 'kimi' })), 70);
  assert.ok(history.getEvents({ sources: 'kimi' }).every(e => e.model !== 'agent-loop'));
  fs.mkdirSync(path.join(dir, 'fork')); fs.copyFileSync(file, path.join(dir, 'fork/wire.jsonl'));
  assert.equal(total((await scanner.scan()).events), 70);
  const restored = new kimi.KimiUsageScanner(dir);
  restored.restore({ signatures: scanner.checkpoint().signatures });
  assert.equal((await restored.scan()).events.length, 2, 'old parser checkpoints force a metadata-only re-import');
  assert.doesNotMatch(JSON.stringify(first), /private-answer|reply-a|step-1/);
});

test('desktop missing or mismatched request evidence leaves the model unknown instead of using config or agent-loop', async t => {
  const { dir } = fixture(t), now = Date.now(), usage = { inputOther: 10, inputCacheRead: 20, inputCacheCreation: 0, output: 3 };
  const rows = [{ type: 'metadata', created_at: now },
    { type: 'profile.bind', modelAlias: 'kimi-code/k3', time: now },
    { type: 'context.append_loop_event', agentId: 'main', time: now, event: { type: 'step.begin', turnId: 0, step: 1 } },
    { type: 'llm.request', agentId: 'main', kind: 'loop', model: 'k3', turnStep: '1.1', thinkingEffort: 'max', time: now },
    { type: 'agent.message.appended', time: now + 1, message: { message: { role: 'assistant' }, meta: { messageId: 'reply', model: { model: 'agent-loop' }, usage } } },
    { type: 'context.append_loop_event', agentId: 'main', time: now + 2, event: { type: 'step.end', turnId: 0, step: 1, messageId: 'reply', usage } },
    { type: 'config.update', modelAlias: 'kimi-code/k3-256k', time: now + 3 },
  ];
  fs.writeFileSync(path.join(dir, 'wire.jsonl'), rows.map(JSON.stringify).join('\n') + '\n');
  const scan = await new kimi.KimiUsageScanner(dir).scan();
  assert.equal(scan.events.length, 1); assert.equal(scan.events[0].model, 'unknown'); assert.equal(scan.events[0].effort, null);
});

test('desktop usage.record supplies a model only for a matching completed step in the same agent', async t => {
  const { dir } = fixture(t), now = Date.now(), file = path.join(dir, 'wire.jsonl');
  const rows = [], usage = { inputOther: 10, output: 3, inputCacheRead: 20, inputCacheCreation: 0 };
  const push = (agentId, row) => rows.push({ ...row, agentId, time: now + rows.length });
  const loop = (agentId, step, type, extra = {}) => push(agentId, { type: 'context.append_loop_event',
    event: { type, turnId: '0', step, uuid: `${agentId}-${step}`, ...extra } });
  const begin = (agentId, step) => loop(agentId, step, 'step.begin');
  const end = (agentId, step, extra) => loop(agentId, step, 'step.end', { messageId: `${agentId}-reply-${step}`, usage, ...extra });
  const record = (agentId, model, extra) => push(agentId, { type: 'usage.record', usageScope: 'turn', usage,
    model: `kimi-code/${model}`, ...extra });

  begin('main', 1);
  begin('child', 1);
  record('child', 'k3');
  record('main', 'k3.1-pro-highspeed', { usage: { ...usage, inputCacheRead: 19 } });
  end('main', 1); // Equal usage from the child cannot identify the main request.
  end('child', 1);
  begin('main', 2);
  record('main', 'k3.1-pro-highspeed', { usageScope: 'session' });
  record('main', 'kimi-for-coding');
  end('main', 2);
  begin('main', 3);
  record('main', 'k3');
  record('main', 'k3.1-pro-highspeed');
  end('main', 3); // Two model names for the same usage are ambiguous.
  begin('main', 4);
  record('main', 'k3.1-pro-highspeed');
  end('main', 4, { uuid: 'different-step' });
  begin('main', 5);
  record('main', 'k3.1-pro-highspeed'); // Unfinished steps produce no event.

  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n');
  const scan = await kimi.scanFile(file);
  assert.equal(scan.errors, false);
  assert.deepEqual(scan.events.map(event => event.model), ['unknown', 'k3', 'kimi-for-coding', 'unknown', 'unknown']);
  assert.ok(scan.events.every(event => event.effort === null && event.count === 1));
});

test('Kimi credential rotation preserves JWT identity and an in-flight account switch cannot replay the old quota', async t => {
  const { file, history } = fixture(t), now = Date.now();
  const jwt = (sub, exp) => `header.${Buffer.from(JSON.stringify({ iss: 'official', sub, exp })).toString('base64url')}.signature`;
  fs.writeFileSync(file, JSON.stringify({ access_token: jwt('a', 1) }));
  const key = kimi.readCredential(file).accountKey;
  fs.writeFileSync(file, JSON.stringify({ access_token: jwt('a', 2) }));
  assert.equal(kimi.readCredential(file).accountKey, key);
  await kimi.fetchSubscription(history, { file, now, fetchImpl: async () => ({ ok: true, json: async () => payload(now) }) });
  const switched = await kimi.fetchSubscription(history, { file, now: now + 61000, fetchImpl: async () => {
    fs.writeFileSync(file, JSON.stringify({ access_token: jwt('b', 2) }));
    return { ok: true, json: async () => payload(now) };
  } });
  assert.equal(switched.quota, undefined); assert.equal(switched.cached, false);
  assert.notEqual(switched.accountKey, key);
  assert.equal(history.loadCache('kimi-active-account').value.accountKey, switched.accountKey);
  assert.equal(history.getQuotaSamples({ source: 'kimi' }).length, 4);
});

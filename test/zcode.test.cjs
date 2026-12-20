const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createCipheriv, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const zcode = require('../src/zcode.cjs');
const { UsageHistory } = require('../src/history.cjs');
const { builtInSnapshot, priceEvent, refreshPricing } = require('../src/pricing.cjs');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-test-'));
  const history = new UsageHistory(path.join(dir, 'history.sqlite'));
  const file = path.join(dir, 'credentials.json');
  const credential = id => fs.writeFileSync(file, JSON.stringify({ 'oauth:active_provider': 'bigmodel', 'oauth:bigmodel:access_token': 'private-token', 'oauth:bigmodel:user_info': JSON.stringify({ id, username: 'private-identity' }) }));
  credential('account-a');
  t.after(() => { history.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, history, file, credential };
}
function quota(now, percentage = 20) {
  return { code: 200, data: { limits: [
    { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage, nextResetTime: now + 3600000 },
    { type: 'CREDIT_LIMIT', unit: 6, percentage: 100, nextResetTime: now + 86400000 },
    { type: 'TIME_LIMIT', unit: 5, number: 1, percentage: 0, nextResetTime: now + 86400000 },
    { type: 'TOKENS_LIMIT', unit: 3, number: 8, percentage: 25 },
  ] }, email: 'private-identity' };
}
const row = (overrides = {}) => ({ id: 'id', logical_request_id: 'request', attempt_index: 0, model_id: 'glm-5.3', variant: 'high', status: 'completed', started_at: Date.now(), input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 60, cache_creation_input_tokens: 10, ...overrides });
test('ZCode cipher matches desktop AES-GCM and never exposes decrypt errors', () => {
  const env = { ZCODE_CREDENTIAL_SECRET: 'synthetic-secret' }, iv = Buffer.alloc(12, 3);
  const key = createHash('sha256').update(env.ZCODE_CREDENTIAL_SECRET).digest();
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const bytes = Buffer.concat([cipher.update('synthetic-token'), cipher.final()]);
  const value = `enc:v1:${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${bytes.toString('base64url')}`;
  assert.equal(zcode.decrypt(value, env), 'synthetic-token');
  assert.throws(() => zcode.decrypt(value, { ZCODE_CREDENTIAL_SECRET: 'other' }), /ZCode 登录配置无法解密/);
});
test('ZCode reads request input as total input, deduplicates forks and preserves retries/model changes', t => {
  const { dir } = fixture(t), file = path.join(dir, 'usage.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE model_usage (id,logical_request_id,attempt_index,model_id,variant,status,started_at,completed_at,input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens)');
  const rows = [row(), row({ id: 'fork' }), row({ id: 'retry', attempt_index: 1, model_id: 'glm-5.3-flash' }), row({ id: 'stream', status: 'running' }), row({ id: 'invalid', logical_request_id: 'invalid', input_tokens: 5 })];
  const put = db.prepare('INSERT INTO model_usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const r of rows) put.run(r.id, r.logical_request_id, r.attempt_index, r.model_id, r.variant, r.status, r.started_at, r.started_at + 10, r.input_tokens, r.output_tokens, r.cache_read_input_tokens, r.cache_creation_input_tokens);
  db.close();
  const scan = zcode.scanZCodeUsage(file);
  assert.equal(scan.events.length, 2); assert.equal(scan.scanErrors.length, 1);
  assert.deepEqual(scan.events.map(e => e.model), ['glm-5.3', 'glm-5.3-flash']);
  assert.equal(scan.events[0].input, 30); assert.equal(scan.events[0].output, 20);
  assert.equal(scan.events[0].fastKnown, false); assert.equal(scan.events[0].effort, 'high');
  assert.notEqual(scan.events[0].eventKey, scan.events[1].eventKey);
  assert.equal(zcode.eventFromRow(row({ output_tokens: 50 })).eventKey, scan.events[0].eventKey);
  assert.doesNotMatch(JSON.stringify(scan.events), /request|private-token/);
});
test('ZCode quota recognizes units, 0/100, sentinels and monthly windows without inventing starts', () => {
  const now = Date.now(), q = zcode.normalizeQuota(quota(now));
  assert.equal(q.windows.length, 3);
  assert.deepEqual(q.windows.map(w => w.percentRemaining), [80, 0, 100]);
  assert.equal(q.windows[0].startsAt, null); assert.equal(q.windows[2].windowMinutes, null);
  assert.equal(zcode.normalizeQuota(quota(now, -1)).windows.length, 2);
  assert.equal(zcode.normalizeQuota(quota(now, null)).windows.length, 2);
  assert.throws(() => zcode.normalizeQuota({ code: 401, msg: 'private-token' }), /ZCode 套餐额度/);
});
test('ZCode query is read only, caches original time, isolates accounts and discards in-flight account switches', async t => {
  const { history, file, credential } = fixture(t), now = Date.now();
  const fetchImpl = async (url, options) => {
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.ok(url.startsWith('https://bigmodel.cn/'));
    return { ok: true, json: async () => url.includes('/quota/') ? quota(now) : { code: 200, data: [{ status: 'VALID', inCurrentPeriod: true, productName: 'GLM Coding Pro' }] } };
  };
  const first = await zcode.fetchSubscription(history, { file, now, fetchImpl });
  assert.equal(first.quota.windows[0].percentRemaining, 80); assert.equal(first.planName, 'GLM Coding Pro');
  assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 3);
  const failed = await zcode.fetchSubscription(history, { file, now: now + 120000, fetchImpl: async () => { throw new Error('private-token'); } });
  assert.equal(failed.cached, true); assert.equal(failed.sampledAt, now); assert.doesNotMatch(failed.error, /private-token/);
  assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 3);
  const expired = await zcode.fetchSubscription(history, { file, now: now + 3600001, cachedOnly: true });
  assert.equal(expired.quota.windows[0].expired, true);
  credential('account-b');
  const switched = await zcode.fetchSubscription(history, { file, now, cachedOnly: true });
  assert.equal(switched.quota, undefined);
  const race = await zcode.fetchSubscription(history, { file, now, fetchImpl: async (...args) => { credential('account-c'); return fetchImpl(...args); } });
  assert.equal(race.quota, undefined); assert.match(race.error, /账号.*已变化/);
  assert.doesNotMatch(JSON.stringify(first), /account-a|private-identity|private-token/);
});
test('ZCode keeps historical plans and quota readings out of the taskbar after the paid period ends', async t => {
  const { history, file } = fixture(t), now = Date.now();
  const { meterRows, meterRings } = require('../src/taskbar-meters.cjs');
  let inCurrentPeriod = true;
  const fetchImpl = async url => ({ ok: true, json: async () => url.includes('/quota/') ? quota(now) : {
    code: 200, data: [{ status: 'VALID', inCurrentPeriod, productName: 'GLM Coding Pro' }],
  } });
  const paid = await zcode.fetchSubscription(history, { file, now, fetchImpl });
  assert.equal(meterRings({ data: { zcode: paid } }, now).rings[0].id, 'zcode');
  inCurrentPeriod = false;
  const ended = await zcode.fetchSubscription(history, { file, now: now + 1, force: true, fetchImpl });
  assert.equal(ended.coding.noPaidPlan, true);
  assert.equal(ended.quota.windows[0].percentRemaining, 80);
  const snapshot = { data: { zcode: ended } };
  assert.deepEqual(meterRows(snapshot, now + 1).rows, []);
  assert.deepEqual(meterRings(snapshot, now + 1).rings, []);
});
test('ZCode pricing uses exact official models, preserves snapshots, and never deducts subscription allowance', async t => {
  const { history } = fixture(t), snapshot = builtInSnapshot(); snapshot.id = history.savePricingSnapshot(snapshot);
  const event = zcode.eventFromRow(row());
  const priced = priceEvent(event, snapshot);
  assert.ok(priced.equivalentCostCents > 0); assert.equal(priced.quotaEquivalentCostCents, null);
  assert.equal(priceEvent({ ...event, model: 'glm-5.3-unknown' }, snapshot).equivalentCostCents, null);
  history.upsertEvents([{ ...event, ...priced }]);
  const oldId = history.getEvents()[0].pricingSnapshotId;
  const newer = await refreshPricing(history, { cachedOnly: true });
  assert.ok(newer.snapshot.modelsBySource.zcode['glm-5.3']);
  assert.equal(history.getEvents()[0].pricingSnapshotId, oldId);
  const { flattenPricingSnapshot } = require('../src/pricing-table.cjs');
  assert.ok(flattenPricingSnapshot(snapshot, { source: 'zcode' }).some(p => p.model === 'glm-5.3' && p.input === 1.4));
  const parsed = require('../src/zcode-pricing.cjs').parse('| GLM-5.3 | $1.40 | $0.26 | Limited-time Free | $4.40 |');
  assert.equal(parsed['glm-5.3'].standard.short.output, 4.4);
  assert.throws(() => require('../src/zcode-pricing.cjs').parse('<html>private response</html>'), /ZCode 官方价目/);
  const { modelSlices } = require('../src/renderer/usage-charts.js');
  const breakdown = require('../src/lib.cjs').buildModelUsage([{ ...event, ...priced }]).sources;
  for (const metric of ['total', 'effective', 'costCents']) assert.equal(modelSlices(breakdown, { source: 'all', metric }).total, modelSlices(breakdown, { source: 'zcode', metric }).total);
  const { combinedTank } = require('../src/renderer/liquid-pool.js');
  assert.equal(combinedTank([{ source: 'zcode', capacityCents: null, percentRemaining: 80 }]).capacityCents, null);
  const { meterRows } = require('../src/taskbar-meters.cjs');
  const meterRow = meterRows({ data: { zcode: { quota: { windows: zcode.normalizeQuota(quota(Date.now())).windows } } } }).rows.find(r => r.label === 'ZCode');
  assert.deepEqual(meterRow.meters.map(m => m.value), [80, 0]);
  assert.equal(meterRow.meters[0].remainingCents, null);
});

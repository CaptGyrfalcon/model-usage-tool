const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { UsageHistory } = require('../src/history.cjs');
const zcode = require('../src/zcode.cjs');
const { normalizeBalance, poolDescriptors, desktopVersion } = require('../src/zcode-buckets.cjs');
const { buildQuotaTimeline, livePointsFromSnapshot } = require('../src/quota-timeline.cjs');
const { zcodeBucketMeters } = require('../src/taskbar-meters.cjs');
const jwt = id => `synthetic.${Buffer.from(JSON.stringify({ sub: id, user_id: id })).toString('base64url')}.signature`;
function payload(now) {
  const second = Math.floor(now / 1000);
  const plans = [
    { user_plan_id: 'private-trial-instance', plan_id: 'private-trial-template', name: 'ZCode Start Plan', status: 'active', starts_at: second - 86400, ends_at: second + 4 * 86400,
      entitlements: [{ entitlement_id: 'trial-main', period: 'daily' }, { entitlement_id: 'trial-flash', period: 'daily' }] },
    { user_plan_id: 'private-gift-instance', plan_id: 'private-gift-template', name: 'ZCode 1024 Dev Day', status: 'active', starts_at: second - 86400, ends_at: second + 7 * 86400,
      entitlements: [{ entitlement_id: 'gift-main', period: 'one_time' }, { entitlement_id: 'gift-flash', period: 'one_time' }] },
  ];
  const balances = plans.flatMap((p, i) => p.entitlements.map((e, j) => ({
    user_plan_id: p.user_plan_id, plan_id: p.plan_id, bucket_id: `private-bucket-${i}-${j}`, entitlement_id: e.entitlement_id,
    meter: 'model_usage', unit_type: 'token', capabilities: [`model:${j ? 'glm-5.3-flash' : 'glm-5.3'}`],
    total_units: String((i + 1) * (j + 1) * 1000), remaining_units: String((i + 1) * (j + 1) * 750), used_units: (i + 1) * (j + 1) * 250,
    available_units: (i + 1) * (j + 1) * 700,
    period_start: second - 3600, period_end: second + (i ? 7 * 86400 : 3600), expires_at: second + (i ? 7 * 86400 : 3600),
  })));
  return { code: 0, data: { server_time: second, plans, balances }, email: 'private-identity' };
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-buckets-test-'));
  const history = new UsageHistory(path.join(dir, 'history.sqlite')), file = path.join(dir, 'credentials.json');
  const saved = process.env.ZCODE_APP_VERSION; process.env.ZCODE_APP_VERSION = '3.16.3';
  const credential = (id, owner = id) => fs.writeFileSync(file, JSON.stringify({ 'oauth:active_provider': 'bigmodel',
    'oauth:bigmodel:access_token': `private-business-${id}`, 'oauth:bigmodel:user_info': JSON.stringify({ id }), zcodejwttoken: jwt(owner) }));
  credential('account-a');
  fs.writeFileSync(path.join(dir, 'telemetry-state.json'), JSON.stringify({ deviceMid: 'private-device-mid' }));
  t.after(() => { history.close(); if (saved == null) delete process.env.ZCODE_APP_VERSION; else process.env.ZCODE_APP_VERSION = saved; fs.rmSync(dir, { recursive: true, force: true }); });
  return { history, file, credential };
}
function mock(now, observe = () => {}) {
  return async (url, options) => {
    observe(url, options); assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.ok(['https://zcode.z.ai', 'https://bigmodel.cn'].includes(new URL(url).origin));
    if (url.startsWith('https://zcode.z.ai/')) {
      assert.match(url, /billing\/balance\?app_version=3\.16\.3$/);
      assert.equal(options.headers['X-Device-Mid'], 'private-device-mid');
      assert.equal(options.headers['X-ZCode-App-Version'], '3.16.3');
      assert.equal(options.headers.Authorization, `Bearer ${jwt('account-a')}`);
      return { ok: true, json: async () => payload(now) };
    }
    return { ok: true, json: async () => url.includes('/quota/') ? { code: 500 } : { code: 200, data: [] } };
  };
}
test('trial and 1024 token cards keep distinct instances, token units, reserve semantics and real expiry', () => {
  const now = Date.now(), p = payload(now);
  p.data.balances.push({ ...p.data.balances[0] });
  const value = normalizeBalance(p, now);
  assert.equal(value.windows.length, 4); assert.equal(new Set(value.windows.map(w => w.id)).size, 4);
  assert.deepEqual(value.windows.map(w => w.percentRemaining), [75, 75, 75, 75]);
  assert.deepEqual(value.windows.map(w => w.period), ['daily', 'daily', 'one_time', 'one_time']);
  assert.equal(value.windows[0].remainingTokens, 750); assert.equal(value.windows[0].availableTokens, 700);
  assert.equal(value.windows[0].reservedTokens, null, 'missing reserved is unknown, not remaining minus available');
  assert.ok(value.windows[0].resetsAt < value.windows[2].resetsAt);
  assert.doesNotMatch(JSON.stringify(value), /private-|user_plan_id|bucket_id|entitlement_id/);
  const retry = normalizeBalance(p, now + 1000); assert.deepEqual(retry.windows.map(w => w.id), value.windows.map(w => w.id));
  const otherInstance = structuredClone(p.data.plans[1]); otherInstance.user_plan_id = 'private-gift-instance-2'; p.data.plans.push(otherInstance);
  p.data.balances.push({ ...p.data.balances[2], user_plan_id: otherInstance.user_plan_id });
  assert.equal(normalizeBalance(p, now).windows.length, 5, 'same template and bucket names do not merge separate grants');
});
test('zero/full, unknown, unlimited, future and expired token cards never become invented quota', () => {
  const now = Date.now(), p = payload(now);
  p.data.balances[0].remaining_units = 0; p.data.balances[1].remaining_units = p.data.balances[1].total_units;
  p.data.balances[2].total_units = -1; p.data.balances[3].remaining_units = null;
  let windows = normalizeBalance(p, now).windows;
  assert.deepEqual(windows.map(w => w.percentRemaining), [0, 100, null, null]);
  p.data.balances[0].expires_at = Math.floor(now / 1000) - 10;
  p.data.balances[1].period_start = Math.floor(now / 1000) + 600;
  windows = normalizeBalance(p, now).windows;
  assert.equal(windows[0].expired, true); assert.equal(windows[1].notStarted, true);
  assert.equal(zcodeBucketMeters(windows, now).every(m => m.value == null), true);
  assert.throws(() => normalizeBalance({ code: 0, data: { plans: [], balances: null } }), /ZCode 体验套餐/);
});
test('balance reads succeed without a paid plan; cache, history and dynamic pools contain no credentials or raw identities', async t => {
  const { history, file } = fixture(t), now = Date.now(); let calls = 0;
  const first = await zcode.fetchSubscription(history, { file, now, fetchImpl: mock(now, () => calls++) });
  assert.equal(first.ok, true); assert.equal(first.quota.windows.length, 4); assert.deepEqual(first.warnings, []);
  assert.match(first.planName, /ZCode Start Plan/); assert.match(first.planName, /1024 Dev Day/);
  assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 4);
  const definitions = history.loadCache(`zcode-pools:${first.accountKey}`).value;
  const id = first.quota.windows[0].id;
  const timeline = buildQuotaTimeline(history.getQuotaSamples(), { pool: id, now, definitions });
  assert.equal(timeline.pool, id); assert.equal(timeline.series.length, 1); assert.equal(timeline.cycle.reference, null);
  assert.ok(timeline.pools.find(p => p.id === id && p.source === 'zcode' && p.hasData));
  const meters = zcodeBucketMeters(first.quota.windows, now);
  assert.deepEqual(meters.map(m => m.value), [75, 75]); assert.ok(meters.every(m => m.remainingCents == null && m.pace == null));
  const taskbar = require('../src/taskbar-meters.cjs').meterRows({ data: { zcode: first } }, now).rows.find(r => r.label === 'ZCode');
  assert.equal(taskbar, undefined);
  await zcode.fetchSubscription(history, { file, now: now + 1000, fetchImpl: async () => { throw new Error('cache should avoid network'); } });
  assert.equal(calls, 3); assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 4);
  const cached = history.loadCache(`zcode-subscription:${first.accountKey}`).value;
  assert.doesNotMatch(JSON.stringify([first, cached, definitions]), /private-|account-a|synthetic\.|signature/);
  assert.equal(livePointsFromSnapshot({ zcode: first }, now).length, 4);
});
test('a same-account JWT rotation while fetching discards the response without creating points', async t => {
  const { history, file } = fixture(t), now = Date.now();
  const result = await zcode.fetchSubscription(history, { file, now, fetchImpl: async (url, options) => {
    if (url.startsWith('https://zcode.z.ai/')) {
      const credentials = JSON.parse(fs.readFileSync(file));
      credentials.zcodejwttoken = `synthetic.${Buffer.from(JSON.stringify({ sub: 'account-a', user_id: 'account-a', iat: 123 })).toString('base64url')}.signature`;
      fs.writeFileSync(file, JSON.stringify(credentials));
    }
    return mock(now)(url, options);
  } });
  assert.equal(result.quota, undefined); assert.match(result.error, /登录态已变化/);
  assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 0);
});
test('a malformed older cache or pool descriptor is replaced by a real query without dropping history', async t => {
  const { history, file } = fixture(t), now = Date.now(), account = zcode.readCredential(file).accountKey;
  history.saveCache(`zcode-subscription:${account}`, { version: 2, sampledAt: now, quota: { windows: 'invalid' } });
  history.saveCache(`zcode-pools:${account}`, { invalid: true });
  history.saveCache(`zcode-subscription:${account}:attempt`, { at: now, error: 'ZCode 旧版本检测失败', clientVersion: null });
  const result = await zcode.fetchSubscription(history, { file, now, fetchImpl: mock(now) });
  assert.equal(result.ok, true); assert.equal(result.quota.windows.length, 4);
  assert.equal(history.loadCache(`zcode-pools:${account}`).value.length, 4);
  assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 4);
});
test('failed balance refresh keeps original points; credential mismatch/switch cannot replay another account', async t => {
  const { history, file, credential } = fixture(t), now = Date.now();
  const first = await zcode.fetchSubscription(history, { file, now, fetchImpl: mock(now) });
  const partial = await zcode.fetchSubscription(history, { file, now: now + 120000, fetchImpl: async (url, options) => {
    if (url.startsWith('https://zcode.z.ai/')) throw new Error('private-raw-error');
    return mock(now)(url, options);
  } });
  assert.equal(partial.quota.windows[0].sampledAt, now); assert.equal(partial.quota.windows[0].cached, true);
  assert.ok(partial.warnings.length); assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 4);
  assert.equal(livePointsFromSnapshot({ zcode: partial }, now + 120000).length, 0);
  const failed = await zcode.fetchSubscription(history, { file, now: now + 240000, force: true, fetchImpl: async () => { throw new Error('private-raw-error'); } });
  assert.equal(failed.cached, true); assert.equal(failed.quota.windows[0].sampledAt, now);
  assert.doesNotMatch(JSON.stringify(failed), /private-/);
  credential('account-b', 'account-a'); let startCalls = 0;
  const other = await zcode.fetchSubscription(history, { file, now: now + 300000, fetchImpl: async url => { if (url.startsWith('https://zcode.z.ai/')) startCalls++; return { ok: false, status: 401 }; } });
  assert.equal(startCalls, 0); assert.equal(other.quota, undefined);
  assert.notEqual(zcode.readCredential(file).accountKey, first.accountKey);
  assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 4);
});
test('same-named ZCode plans are one water-level period with a cycle per grant', () => {
  const now = Date.now();
  const label = 'ZCode · ZCode Start Plan · glm-5.3';
  const id = (n) => `zcode-bucket-${n.toString(16).padStart(24, '0')}`;
  const definitions = [1, 2].map((n) => ({ id: id(n), source: 'zcode', label, typicalMs: null }));
  const samples = [1, 2].map((n) => ({
    source: 'zcode', pool: id(n), timestamp: now - n * 60_000, usedPercent: 20 * n,
    resetsAt: now + n * 86_400_000, startsAt: now - 86_400_000,
  }));
  const timeline = buildQuotaTimeline(samples, { pool: id(1), now, definitions });
  assert.equal(timeline.pools.filter((pool) => pool.label === label).length, 1);
  assert.equal(timeline.pool, timeline.pools.find((pool) => pool.label === label).id);
  assert.equal(timeline.cycles.length, 2);
  assert.match(timeline.cycle.key, new RegExp(`^${id(1)}:`));
  assert.equal(timeline.series.length, 1);
});
test('installed app version is read from the asar metadata instead of a guessed version', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-version-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'app.asar'), body = Buffer.from(JSON.stringify({ version: '3.16.3' }));
  const header = Buffer.from(JSON.stringify({ files: { 'package.json': { offset: '0', size: body.length } } }));
  const prefix = Buffer.alloc(16); prefix.writeUInt32LE(header.length, 12); prefix.writeUInt32LE(header.length + 8, 4);
  fs.writeFileSync(file, Buffer.concat([prefix, header, body]));
  assert.equal(desktopVersion({ ZCODE_APP_ASAR: file }), '3.16.3');
});

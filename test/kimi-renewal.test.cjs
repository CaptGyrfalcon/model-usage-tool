const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const kimi = require('../src/kimi.cjs');
const { UsageHistory } = require('../src/history.cjs');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-renewal-'));
  const file = path.join(dir, 'credentials/kimi-code.json');
  fs.mkdirSync(path.dirname(file));
  const history = new UsageHistory(path.join(dir, 'history.sqlite'));
  t.after(() => { history.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  function credential(account, serial, expiresAt, refresh = true) {
    const claims = Buffer.from(JSON.stringify({ iss: 'official-test', sub: account, exp: Math.floor(expiresAt / 1000) })).toString('base64url');
    const access_token = `e30.${claims}.secret-${serial}`;
    fs.writeFileSync(file, JSON.stringify({ access_token, refresh_token: refresh ? `private-refresh-${serial}` : '', expires_at: expiresAt / 1000, expires_in: 900 }));
    return access_token;
  }
  return { file, history, credential };
}
const payload = now => ({ usages: { limit_5h: { used_ratio: .25, reset_time: new Date(now + 3600000).toISOString() },
  limit_month_total: { used_ratio: .1, reset_time: new Date(now + 86400000).toISOString() } } });
const response = now => ({ ok: true, status: 200, json: async () => payload(now) });

test('expired shared OAuth renews through the official client, validates the new credential and survives repeated expiry', async t => {
  const f = fixture(t), now = Date.now(); let renewals = 0, requests = 0, expected;
  f.credential('one', 0, now - 1000);
  const originalAccount = kimi.readCredential(f.file).accountKey;
  const refreshUsageImpl = async ({ file }) => {
    assert.equal(file, f.file); renewals++;
    expected = f.credential('one', renewals, now + renewals * 16 * 60000);
    return { usages: {} }; // Only the exact renewed credential's response is used.
  };
  const fetchImpl = async (url, options) => {
    requests++; assert.equal(url, 'https://api.kimi.com/coding/v1/usages');
    assert.equal(options.headers.Authorization, `Bearer ${expected}`);
    assert.equal(options.redirect, 'error'); assert.equal(options.body, undefined);
    const data = payload(now);
    data.usages.limit_5h.used_ratio = .25 * renewals;
    data.usages.limit_month_total.used_ratio = .1 * renewals;
    return { ok:true, status:200, json:async () => data };
  };
  const first = await kimi.fetchSubscription(f.history, { file:f.file, now, refreshUsageImpl, fetchImpl });
  assert.equal(first.ok, true); assert.equal(first.accountKey, originalAccount);
  assert.equal(first.quota.windows.length, 2);
  const second = await kimi.fetchSubscription(f.history, { file:f.file, now:now + 16 * 60000, refreshUsageImpl, fetchImpl });
  assert.equal(second.ok, true); assert.equal(second.accountKey, originalAccount);
  assert.equal(renewals, 2); assert.equal(requests, 2);
  assert.equal(f.history.getQuotaSamples({ source:'kimi' }).length, 4);
  const cache = f.history.db.prepare('SELECT value FROM app_cache').all();
  assert.doesNotMatch(JSON.stringify([first, second, cache]), /private-refresh|secret-|access_token|refresh_token/);
});

test('401 adopts an already rotated official token without another renewal', async t => {
  const f = fixture(t), now = Date.now(); let calls = 0, newToken;
  f.credential('one', 0, now + 600000);
  const value = await kimi.fetchSubscription(f.history, { file:f.file, now,
    refreshUsageImpl:async () => assert.fail('client already renewed'),
    fetchImpl:async (url, options) => {
      if (++calls === 1) { newToken = f.credential('one', 1, now + 900000); return { ok:false, status:401 }; }
      assert.equal(options.headers.Authorization, `Bearer ${newToken}`); return response(now);
    } });
  assert.equal(value.ok, true); assert.equal(calls, 2);
});

test('an unanticipated 401 requests official renewal once; a 403 is not reported as logout', async t => {
  const f = fixture(t), now = Date.now(); let calls = 0, renewals = 0;
  f.credential('one', 0, now + 900000);
  const value = await kimi.fetchSubscription(f.history, { file:f.file, now,
    refreshUsageImpl:async () => { renewals++; f.credential('one', 1, now + 900000); },
    fetchImpl:async () => ++calls === 1 ? { ok:false, status:401 } : response(now) });
  assert.equal(value.ok, true); assert.equal(renewals, 1); assert.equal(calls, 2);
  const denied = await kimi.fetchSubscription(f.history, { file:f.file, now:now + 61000,
    refreshUsageImpl:async () => assert.fail('403 is not token expiry'), fetchImpl:async () => ({ ok:false, status:403 }) });
  assert.equal(denied.cached, true); assert.doesNotMatch(denied.error, /重新登录/);
});

test('renewal outage retains the original sample, throttles retries and recovers immediately after the client rotates', async t => {
  const f = fixture(t), now = Date.now();
  f.credential('one', 0, now + 120000);
  const good = await kimi.fetchSubscription(f.history, { file:f.file, now, fetchImpl:async () => response(now) });
  let renewals = 0;
  const options = { file:f.file, now:now + 121000, refreshUsageImpl:async () => { renewals++; throw new Error('Kimi Code private-refresh-secret'); },
    fetchImpl:async () => assert.fail('expired access token should not be sent') };
  const failed = await kimi.fetchSubscription(f.history, options);
  assert.equal(failed.ok, false); assert.equal(failed.cached, true); assert.equal(failed.sampledAt, good.sampledAt);
  assert.doesNotMatch(failed.error, /重新登录|private-refresh-secret/);
  await kimi.fetchSubscription(f.history, { ...options, now:options.now + 1000 });
  assert.equal(renewals, 1); assert.equal(f.history.getQuotaSamples({ source:'kimi' }).length, 2);
  f.credential('one', 2, now + 900000);
  const recovered = await kimi.fetchSubscription(f.history, { ...options, now:options.now + 2000, fetchImpl:async () => response(now) });
  assert.equal(recovered.ok, true); assert.equal(recovered.cached, false); assert.equal(renewals, 1);
});

test('account switch or logout during official renewal discards the result and does not reuse old quota', async t => {
  const f = fixture(t), now = Date.now();
  f.credential('one', 0, now + 120000);
  await kimi.fetchSubscription(f.history, { file:f.file, now, fetchImpl:async () => response(now) });
  const switched = await kimi.fetchSubscription(f.history, { file:f.file, now:now + 121000,
    refreshUsageImpl:async () => f.credential('two', 1, now + 900000), fetchImpl:async () => assert.fail('account changed') });
  assert.equal(switched.quota, undefined); assert.match(switched.error, /账号已变化/);
  assert.equal(f.history.getQuotaSamples({ source:'kimi' }).length, 2);
  f.credential('two', 2, now - 1000);
  const loggedOut = await kimi.fetchSubscription(f.history, { file:f.file, now,
    refreshUsageImpl:async () => fs.unlinkSync(f.file), fetchImpl:async () => assert.fail('logged out') });
  assert.equal(loggedOut.accountKey, null); assert.equal(loggedOut.quota, undefined);
});

test('only an official revoked refresh credential asks for re-login; cached-only never renews', async t => {
  const f = fixture(t), now = Date.now(); f.credential('one', 0, now - 1000);
  const cached = await kimi.fetchSubscription(f.history, { file:f.file, now, cachedOnly:true,
    refreshUsageImpl:async () => assert.fail('offline startup must not renew') });
  assert.equal(cached.pending, true);
  const result = await kimi.fetchSubscription(f.history, { file:f.file, now,
    refreshUsageImpl:async () => { f.credential('one', 0, now - 1000, false); throw new Error('raw OAuth server error'); } });
  assert.match(result.error, /官方客户端确认登录已失效.*重新登录/);
});

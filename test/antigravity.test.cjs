const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const a = require('../src/antigravity.cjs');
const { buildQuotaTimeline, livePointsFromSnapshot } = require('../src/quota-timeline.cjs');
const { buildQuotaInsights } = require('../src/quota-insights.cjs');
const { meterRows } = require('../src/taskbar-meters.cjs');
const now = 1805000000000;
const summaryFixture = require('./antigravity-quota-fixture.cjs');
const fixture = (email = 'synthetic@example.invalid') => ({ userStatus: { email, name: 'PRIVATE NAME',
  planStatus: { planInfo: { planName: 'Pro' }, availableFlowCredits: -1 },
  cascadeModelConfigData: { clientModelConfigs: [
    { modelId: 'gemini-pro', label: 'Gemini Pro', quotaInfo: { remainingFraction: .75, resetTime: new Date(now + 3600000).toISOString() } },
    { modelId: 'claude-sonnet', label: 'Claude Sonnet', quotaInfo: { remainingFraction: 0 } },
    { modelId: 'unknown', label: 'Unknown', quotaInfo: {} },
  ] } } });
function memory() {
  const cache = new Map(), samples = [];
  return { cache, samples, loadCache: key => cache.has(key) ? { value: structuredClone(cache.get(key)) } : null,
    saveCache: (key, value) => cache.set(key, structuredClone(value)), saveQuotaSample: value => samples.push(structuredClone(value)) };
}
test('official groups/windows replace model quotas, keep zero/missing values and privacy boundaries', () => {
  const v = a.normalizeStatus(fixture(), now, summaryFixture(now));
  assert.equal(v.planName, 'Pro');
  assert.equal(v.quota.windows[0].percentRemaining, 75);
  assert.equal(v.quota.windows[0].usedPercent, 25);
  assert.equal(v.quota.windows[0].startsAt, null);
  assert.equal(v.quota.windows[0].windowMinutes, 10080);
  assert.equal(v.quota.windows[1].percentRemaining, 0);
  assert.equal(v.quota.windows[1].resetsAt, null);
  assert.equal(v.quota.windows[2].percentRemaining, null);
  assert.doesNotMatch(JSON.stringify(v), /synthetic@|PRIVATE|availableFlowCredits|csrf|email/);
  assert.equal(v.quota.windows.length,5); assert.equal(new Set(v.quota.windows.map(w=>w.group)).size,3);
  assert.equal(v.quota.windows.filter(w=>w.group==='Gemini 4 Argon').length,1);
  const f = summaryFixture(now); f.response.groups[0].buckets[0].remainingFraction=-1;
  assert.equal(a.normalizeStatus(fixture(), now, f).quota.windows[0].usedPercent,null);
  const legacy=fixture();legacy.userStatus.cascadeModelConfigData.clientModelConfigs[0].quotaInfo.remainingFraction=0;
  assert.equal(a.normalizeStatus(legacy,now,summaryFixture(now)).quota.windows[0].percentRemaining,75);
  assert.throws(()=>a.normalizeStatus(legacy,now),/共享额度/);
  assert.equal(a.normalizeStatus(fixture(), now + 3600001, summaryFixture(now)).quota.windows[0].percentRemaining, null);
  assert.throws(() => a.normalizeStatus({ userStatus: {} }, now), /身份未知/);
});
test('only official bucket IDs merge; equal readings, separate windows, disabled and unknown periods retain their meaning', () => {
  const s = summaryFixture(now);
  for (const group of s.response.groups) for (const b of group.buckets) { b.remainingFraction=1; b.resetTime=new Date(now+3600000).toISOString(); }
  const v = a.normalizeQuotaSummary(s, 'account', now);
  assert.equal(v.windows.length,5); assert.equal(new Set(v.windows.map(w=>w.id)).size,5);
  const duplicate=structuredClone(s.response.groups[0].buckets[0]);s.response.groups[0].buckets.push(duplicate);
  assert.equal(a.normalizeQuotaSummary(s,'account',now).windows.length,5);
  duplicate.remainingFraction=.3;
  assert.equal(a.normalizeQuotaSummary(s,'account',now).windows[0].usedPercent,null);
  const first=s.response.groups[0].buckets[0];first.disabled=true;
  assert.equal(a.normalizeQuotaSummary(s,'account',now).windows[0].inactive,true);
  first.window='unsupported-period';
  const unsupported=a.normalizeQuotaSummary(s,'account',now).windows.find(w=>w.window==='unsupported-period');
  assert.equal(unsupported.windowMinutes,null);assert.equal(unsupported.startsAt,null);
});
test('upgrade suppresses legacy model caches/definitions while preserving their stored history', async () => {
  const h=memory(), account=a.normalizeStatus(fixture(),now,summaryFixture(now)).accountKey;
  const id='antigravity-model-'+'e'.repeat(24);
  h.saveCache('antigravity-active-account',{accountKey:account,context:'same'});
  h.saveCache('antigravity-subscription:same',{accountKey:account,sampledAt:now,quota:{windows:[{id,name:'Legacy model',usedPercent:50,percentRemaining:50}]}});
  h.saveCache(`antigravity-pools:${account}`,[{id,source:'antigravity',label:'Legacy model'}]);
  h.samples.push({source:'antigravity',pool:`${id}:${account}`,timestamp:now-1000,usedPercent:50});
  const opts={now,context:()=> 'same',discover:()=>[{}],validate:async()=>true,request:async()=>fixture(),summaryRequest:async()=>summaryFixture(now)};
  assert.equal((await a.fetchSubscription(h,{...opts,cachedOnly:true})).quota,undefined);
  const fresh=await a.fetchSubscription(h,opts);
  assert.equal(fresh.quota.windows.length,5);assert.equal(h.samples.length,5);
  assert.ok(h.samples.some(s=>s.pool.startsWith(id)));
  const defs=h.loadCache(`antigravity-pools:${account}`).value;
  assert.ok(defs.every(p=>p.id.startsWith('antigravity-quota-')));
  assert.equal(buildQuotaTimeline(h.samples,{pool:id,definitions:defs,now}).series.length,0);
  const failed=await a.fetchSubscription(h,{...opts,now:now+61000,summaryRequest:async()=>{throw Error('PRIVATE INTERNAL ERROR')}});
  assert.equal(failed.sampledAt,now);assert.equal(failed.cached,true);assert.equal(h.samples.length,5);
  assert.ok(failed.quota.windows.every(w=>w.id.startsWith('antigravity-quota-')));
});
test('Antigravity cache is bounded, replay keeps timestamp, account changes discard old quota, failures stay anonymous', async () => {
  const h = memory(); let identity = 'login-a', requests = 0;
  const options = { now, context: () => identity, discover: () => [{}], validate: async () => true,
    summaryRequest: async () => summaryFixture(now), request: async () => { requests++; return fixture(); } };
  const v = await a.fetchSubscription(h, options);
  assert.equal(requests, 1); assert.equal(h.samples.length, 4);
  const cached = await a.fetchSubscription(h, { ...options, now: now + 500 });
  assert.equal(cached.cached, true); assert.equal(requests, 1); assert.equal(h.samples.length, 4);
  assert.equal(cached.sampledAt, now);
  const offline = await a.fetchSubscription(h, { ...options, now: now + 61000, request: async () => { throw Error('PRIVATE TOKEN'); } });
  assert.equal(offline.cached, true); assert.equal(offline.sampledAt, now);
  assert.doesNotMatch(offline.error, /PRIVATE/);
  const expired = await a.fetchSubscription(h, { ...options, cachedOnly: true, now: now + 3600001 });
  assert.equal(expired.quota.windows[0].usedPercent, null);
  assert.equal(h.samples.length, 4);
  identity = 'login-b';
  const switched = await a.fetchSubscription(h, { ...options, cachedOnly: true });
  assert.equal(switched.quota, undefined);
  assert.equal(h.loadCache('antigravity-active-account').value.accountKey, null);
  const midSwitch = await a.fetchSubscription(h, { ...options, request: async () => { identity = 'login-c'; return fixture(); } });
  assert.equal(midSwitch.quota, undefined); assert.equal(h.samples.length, 4);
});
test('unverified local owner is never contacted; read-only transport rejects redirects without following them', async t => {
  const h = memory(); let contacted = false;
  await a.fetchSubscription(h, { now, context: () => 'a', discover: () => [{}], validate: async () => false,
    request: async () => { contacted = true; return fixture(); } });
  assert.equal(contacted, false);
  let hits = 0;
  const server = http.createServer((req, res) => { hits++;
    assert.ok([a.STATUS_PATH,a.SUMMARY_PATH].includes(req.url)); assert.equal(req.method, 'POST');
    assert.equal(req.headers['x-codeium-csrf-token'], 'synthetic-csrf');
    let body = ''; req.on('data', c => body += c); req.on('end', () => { assert.equal(body, '{}'); res.writeHead(302, { Location: 'http://127.0.0.1:1/not-allowed' }); res.end(); });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(a.requestStatus({ port: server.address().port, csrf: 'synthetic-csrf' }), /官方状态暂不可读/);
  await assert.rejects(a.requestSummary({ port: server.address().port, csrf: 'synthetic-csrf' }), /官方状态暂不可读/);
  assert.equal(hits, 2);
});
test('official timeout errors are anonymous and explicit sign-out suppresses cached quota without deleting history', async () => {
  const h = memory();
  const opts = { now, context: () => 'same-login', discover: () => [{}, {}], validate: async () => true, summaryRequest: async () => summaryFixture(now), request: async () => fixture() };
  await a.fetchSubscription(h, opts);
  let calls = 0;
  const timeout = await a.fetchSubscription(h, { ...opts, now: now + 61000,
    request: async () => { calls++; return { userStatus: { cascadeModelConfigData: { errorMessage: 'PRIVATE-URL dial tcp: i/o timeout' } } }; } });
  assert.equal(calls, 1); assert.equal(timeout.cached, true); assert.equal(timeout.sampledAt, now);
  assert.match(timeout.error, /服务端超时/); assert.doesNotMatch(timeout.error, /PRIVATE|tcp/);
  const signedOut = await a.fetchSubscription(h, { ...opts, now: now + 122000,
    request: async () => ({ userStatus: { cascadeModelConfigData: { errorMessage: 'UNAUTHENTICATED private-token' } } }) });
  assert.equal(signedOut.quota, undefined);
  assert.equal(h.loadCache('antigravity-active-account').value.accountKey, null);
  assert.equal((await a.fetchSubscription(h, { ...opts, cachedOnly: true, now: now + 123000 })).quota, undefined);
  assert.equal(h.samples.length, 4);
});
test('dynamic model quota integrates into history, no fake pace/dollars/forecast, and exact unknown selection stays selected', async () => {
  const h = memory();
  const v = await a.fetchSubscription(h, { now, context: () => 'a', discover: () => [{}], validate: async () => true, summaryRequest: async () => summaryFixture(now), request: async () => fixture() });
  const d = { fetchedAt: now, antigravity: { subscription: v, quota: v.quota }, sourceStatus: {} };
  const w = v.quota.windows[0], definitions = h.loadCache(`antigravity-pools:${v.accountKey}`).value;
  const timeline = buildQuotaTimeline(h.samples, { now, pool: w.id, definitions, live: livePointsFromSnapshot(d, now) });
  assert.equal(timeline.pool, w.id); assert.equal(timeline.series.length, 1); assert.equal(timeline.cycle.reference.estimated, true); assert.equal(timeline.cycle.reference.endAt, w.resetsAt);
  const unknownId = 'antigravity-quota-' + 'f'.repeat(24);
  assert.equal(buildQuotaTimeline(h.samples, { now, pool: unknownId, definitions }).pool, unknownId);
  assert.equal(buildQuotaInsights(d, now)[0].forecast.status, 'unknown');
  const row = meterRows({ data: d }, now).rows.find(r => r.label === 'AGY');
  assert.equal(row.meters.length, 2); assert.equal(row.meters[0].value, 0);
  assert.equal(row.meters[0].remainingCents, null); assert.equal(row.meters[0].pace, null);
  const { flattenPricingSnapshot } = require('../src/pricing-table.cjs');
  assert.deepEqual(flattenPricingSnapshot({ models: { unrelated: { standard: { input: 2, output: 3 } } } }, { source: 'antigravity' }), []);
});
test('identityContext stays stable across UI state writes and hub restarts while changing on account switch', t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-identity-'));
  const prevAppData = process.env.ANTIGRAVITY_APP_DATA, prevHome = process.env.ANTIGRAVITY_HOME;
  t.after(() => {
    if (prevAppData === undefined) delete process.env.ANTIGRAVITY_APP_DATA; else process.env.ANTIGRAVITY_APP_DATA = prevAppData;
    if (prevHome === undefined) delete process.env.ANTIGRAVITY_HOME; else process.env.ANTIGRAVITY_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const appDir = path.join(dir, 'app'), homeDir = path.join(dir, 'home');
  fs.mkdirSync(path.join(homeDir, 'daemon'), { recursive: true });
  fs.mkdirSync(appDir, { recursive: true });
  process.env.ANTIGRAVITY_APP_DATA = appDir;
  process.env.ANTIGRAVITY_HOME = homeDir;
  assert.equal(a.identityContext(), null);
  fs.writeFileSync(path.join(appDir, 'app_storage.json'), JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'user-a@example.invalid', layout: 1 }));
  fs.writeFileSync(path.join(appDir, 'credential-user-scope'), 'scope-a\n');
  fs.writeFileSync(path.join(homeDir, 'daemon', 'hub_1.json'), JSON.stringify({ pid: 1001, httpPort: 20001, csrfToken: 'a'.repeat(24) }));
  const id1 = a.identityContext();
  assert.ok(id1);
  fs.writeFileSync(path.join(appDir, 'app_storage.json'), JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'user-a@example.invalid', layout: 2 }));
  fs.writeFileSync(path.join(homeDir, 'daemon', 'hub_2.json'), JSON.stringify({ pid: 2002, httpPort: 20002, csrfToken: 'b'.repeat(24) }));
  assert.equal(a.identityContext(), id1);
  fs.rmSync(path.join(homeDir, 'daemon', 'hub_1.json'));
  fs.rmSync(path.join(homeDir, 'daemon', 'hub_2.json'));
  assert.equal(a.identityContext(), id1);
  fs.writeFileSync(path.join(appDir, 'app_storage.json'), JSON.stringify({ 'agy.onboarding.lastLoginUsername': 'user-b@example.invalid', layout: 2 }));
  assert.notEqual(a.identityContext(), id1);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { localFirstRefresh } = require('../src/local-first-refresh.cjs');
const { SnapshotCache, codexAccountIdentity, claudeDesktopIdentity, claudeCredentialsIdentity } = require('../src/snapshot-cache.cjs');
const { CodexUsageScanner } = require('../src/codex.cjs');
const { ClaudeCodeScanner } = require('../src/claude-code.cjs');
const { DeepSeekScanner } = require('../src/deepseek.cjs');
const { DevinUsageScanner, fetchSubscription } = require('../src/devin.cjs');
const { fetchBalance } = require('../src/deepseek.cjs');
const { refreshPricing } = require('../src/pricing.cjs');
const { fetchHistoricalUsdRate } = require('../src/deepseek-usd.cjs');
const { Verification } = require('../src/codex-verification.cjs');
const { createHash } = require('node:crypto');
const checkpoints = require('../src/scan-checkpoint.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-startup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const clone = value => JSON.parse(JSON.stringify(value));
const history = () => {
  const caches = new Map();
  return { loadCache: key => caches.has(key) ? { value: clone(caches.get(key)) } : null,
    saveCache: (key, value) => caches.set(key, clone(value)), caches };
};
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const codexLines = (n = 10, timestamp = '2026-10-15T01:00:00Z') => [
  { type: 'session_meta', payload: { id: 'synthetic-session' } },
  { type: 'turn_context', payload: { model: 'gpt-6-astra', effort: 'high', service_tier: 'priority' } },
  { type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
    last_token_usage: { input_tokens: n, output_tokens: 2 }, total_token_usage: { input_tokens: n, output_tokens: 2, total_tokens: n + 2 } },
    rate_limits: { plan_type: 'plus', primary: { used_percent: 25, window_minutes: 300, resets_at: 1792030000 }, secondary: null } } },
].map(row => JSON.stringify(row)).join('\n') + '\n';
const assistant = (id, n = 10) => JSON.stringify({ type: 'assistant', timestamp: '2026-10-15T01:00:00Z',
  requestId: id, message: { id, model: 'claude-opus-5-5', content: 'PRIVATE-DIALOGUE', usage: { input_tokens: n, output_tokens: 2 } } });

test('cached and local views are published before a slow network request starts', async () => {
  const calls = [], remote = deferred();
  const run = localFirstRefresh({ context: () => 'a', load: () => ({ fetchedAt: 1 }),
    local: async () => { calls.push('local'); return { fetchedAt: 2 }; },
    remote: () => { calls.push('network'); return remote.promise; },
    publish: (_, phase) => calls.push(phase), save: () => {} });
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['cache', 'local', 'local', 'network']);
  remote.resolve({ fetchedAt: 3 });
  assert.equal((await run).fetchedAt, 3);
});

test('network failure keeps the local view and never overwrites it with failure data', async () => {
  const shown = [], saved = [];
  await assert.rejects(localFirstRefresh({ context: () => 'a', load: () => ({ fetchedAt: 1 }),
    local: async () => ({ fetchedAt: 2 }), remote: async () => { throw new Error('offline'); },
    publish: data => shown.push(data.fetchedAt), save: data => saved.push(data.fetchedAt) }), /offline/);
  assert.deepEqual(shown, [1, 2]);
  assert.deepEqual(saved, [2]);
});

test('missing/corrupt local data still permits network recovery and optional cache writes may fail', async () => {
  const result = await localFirstRefresh({ context: () => 'a', load: () => null,
    local: async () => { throw new Error('unavailable'); }, remote: async () => ({ fetchedAt: 3 }),
    publish: () => assert.fail('No partial data'), save: () => { throw new Error('disk full'); } });
  assert.equal(result.fetchedAt, 3);
});

test('account changes during a request invalidate displayed account data and reject the old result', async () => {
  let account = 'a', invalidated = 0;
  const saved = [];
  await assert.rejects(localFirstRefresh({ context: () => account, load: () => null,
    local: async () => ({ fetchedAt: 1 }), remote: async () => { account = 'b'; return { fetchedAt: 2 }; },
    publish: () => {}, save: data => saved.push(data.fetchedAt), invalidate: () => invalidated++ }), /账号已切换/);
  assert.equal(invalidated, 1);
  assert.deepEqual(saved, [1]);
});

test('localFirstRefresh retries once after an account change instead of leaving the view empty, and bounds repeated churn', async () => {
  let account = 'a', invalidated = 0, remoteCalls = 0;
  const saved = [];
  const recovered = await localFirstRefresh({
    context: () => account,
    load: () => null,
    local: async () => ({ fetchedAt: 1, account }),
    remote: async () => {
      remoteCalls++;
      if (remoteCalls === 1) { account = 'b'; return { fetchedAt: 2, account: 'a' }; }
      return { fetchedAt: 3, account };
    },
    publish: () => {},
    save: (data, ctx) => saved.push([data.fetchedAt, ctx]),
    invalidate: () => invalidated++,
    retryOnAccountChange: 1,
    retryDelayMs: 0,
  });
  assert.equal(recovered.fetchedAt, 3);
  assert.equal(recovered.account, 'b');
  assert.equal(invalidated, 1);
  assert.deepEqual(saved, [[1, 'a'], [1, 'b'], [3, 'b']]);

  let seq = 0, churnInvalidated = 0;
  await assert.rejects(localFirstRefresh({
    context: () => `acct-${seq}`,
    load: () => null,
    local: async () => { seq++; return { fetchedAt: seq }; },
    remote: async () => ({ fetchedAt: 99 }),
    publish: () => {},
    save: () => {},
    invalidate: () => churnInvalidated++,
    retryOnAccountChange: 1,
    retryDelayMs: 0,
  }), /账号已切换/);
  assert.equal(churnInvalidated, 2);
});

test('stable account identities ignore token rotation and UI state writes while isolating real account switches', t => {
  const dir = fixture(t);
  const jwt = payload => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

  const codexFile = path.join(dir, 'auth.json');
  assert.equal(codexAccountIdentity(codexFile), 'missing');
  fs.writeFileSync(codexFile, JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-11-20T00:00:00Z',
    tokens: { account_id: 'acct-1', login_owner_id: 'owner-1', access_token: jwt({ sub: 'u1', exp: 1 }), id_token: jwt({ sub: 'u1' }) },
  }));
  const codexA1 = codexAccountIdentity(codexFile);
  fs.writeFileSync(codexFile, JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-11-21T00:00:00Z',
    tokens: { account_id: 'acct-1', login_owner_id: 'owner-1', access_token: jwt({ sub: 'u1', exp: 2 }), id_token: jwt({ sub: 'u1', jti: 'new' }) },
  }));
  assert.equal(codexAccountIdentity(codexFile), codexA1);
  fs.writeFileSync(codexFile, JSON.stringify({
    auth_mode: 'chatgpt',
    last_refresh: '2026-11-21T00:00:00Z',
    tokens: { account_id: 'acct-2', login_owner_id: 'owner-1', access_token: jwt({ sub: 'u1', exp: 2 }) },
  }));
  assert.notEqual(codexAccountIdentity(codexFile), codexA1);

  const claudeConfig = path.join(dir, 'config.json');
  const claudeUsage = path.join(dir, 'plan-usage-history.json');
  fs.writeFileSync(claudeUsage, JSON.stringify({ samples: [{ t: 1000, org: 'org-1', u: { fh: 10 } }] }));
  fs.writeFileSync(claudeConfig, JSON.stringify({
    lastKnownAccountUuid: 'uuid-1',
    'oauth:tokenCacheV2': 'token-v1',
    bootFrameLayout: { width: 1000 },
    planUsageLastTrayOpenAt: 1,
  }));
  const claudeA1 = claudeDesktopIdentity(claudeConfig, claudeUsage);
  fs.writeFileSync(claudeConfig, JSON.stringify({
    lastKnownAccountUuid: 'uuid-1',
    'oauth:tokenCacheV2': 'token-v2',
    bootFrameLayout: { width: 1200 },
    planUsageLastTrayOpenAt: 2,
  }));
  assert.equal(claudeDesktopIdentity(claudeConfig, claudeUsage), claudeA1);
  fs.writeFileSync(claudeConfig, JSON.stringify({ lastKnownAccountUuid: 'uuid-1', bootFrameLayout: { width: 1200 } }));
  assert.notEqual(claudeDesktopIdentity(claudeConfig, claudeUsage), claudeA1);
  fs.writeFileSync(claudeConfig, JSON.stringify({ lastKnownAccountUuid: 'uuid-2', 'oauth:tokenCacheV2': 'token-v2' }));
  assert.notEqual(claudeDesktopIdentity(claudeConfig, claudeUsage), claudeA1);
  fs.writeFileSync(claudeConfig, JSON.stringify({ lastKnownAccountUuid: 'uuid-1', 'oauth:tokenCacheV2': 'token-v2' }));
  fs.writeFileSync(claudeUsage, JSON.stringify({ samples: [{ t: 1000, org: 'org-1', u: { fh: 10 } }, { t: 2000, org: 'org-2', u: { fh: 5 } }] }));
  assert.notEqual(claudeDesktopIdentity(claudeConfig, claudeUsage), claudeA1);

  const claudeCreds = path.join(dir, '.credentials.json');
  fs.writeFileSync(claudeCreds, JSON.stringify({ claudeAiOauth: { accessToken: jwt({ sub: 'claude-u1', exp: 1 }), expiresAt: 1000 } }));
  const credA1 = claudeCredentialsIdentity(claudeCreds);
  fs.writeFileSync(claudeCreds, JSON.stringify({ claudeAiOauth: { accessToken: jwt({ sub: 'claude-u1', exp: 2 }), expiresAt: 2000 } }));
  assert.equal(claudeCredentialsIdentity(claudeCreds), credA1);
  fs.writeFileSync(claudeCreds, JSON.stringify({ claudeAiOauth: { accessToken: jwt({ sub: 'claude-u2', exp: 2 }), expiresAt: 2000 } }));
  assert.notEqual(claudeCredentialsIdentity(claudeCreds), credA1);
  fs.writeFileSync(claudeCreds, JSON.stringify({ claudeAiOauth: { accessToken: 'opaque-1' } }));
  const opaque1 = claudeCredentialsIdentity(claudeCreds);
  fs.writeFileSync(claudeCreds, JSON.stringify({ claudeAiOauth: { accessToken: 'opaque-2' } }));
  assert.notEqual(claudeCredentialsIdentity(claudeCreds), opaque1);
});

test('disk snapshot replay retains sample times, excludes credentials/dialogue and rejects other accounts', t => {
  const file = path.join(fixture(t), 'snapshot.json'), cache = new SnapshotCache(file);
  const data = { fetchedAt: 1000, email: 'private@example.test', accessToken: 'SECRET',
    sourceStatus: { cursor: { ok: true } },
    cursorModels: { resetsAt: 4000, sampledAt: 900, percentUsed: 25, percentRemaining: 75 },
    deepseek: { balance: { sampledAt: 800, secret: 'SECRET', body: 'PRIVATE-DIALOGUE', balances: [] } } };
  cache.save(data, 'account-a');
  assert.equal(cache.load('account-b', 2000), null);
  const loaded = cache.load('account-a', 2000);
  assert.equal(loaded.fetchedAt, 1000);
  assert.equal(loaded.cursorModels.sampledAt, 900);
  assert.equal(loaded.deepseek.balance.sampledAt, 800);
  assert.equal(loaded.sourceStatus.cursor.cached, true);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SECRET|private@example|PRIVATE-DIALOGUE/);
  const expired = cache.load('account-a', 5000);
  assert.equal(expired.cursorModels.expired, true);
  assert.equal(expired.cursorModels.percentUsed, null);
  assert.equal(expired.cursorModels.percentRemaining, null);
  fs.writeFileSync(file, '{broken');
  assert.equal(cache.load('account-a'), null);
});

test('startup replay removes retired Gemini Desktop quota while keeping Antigravity Hub readings', t => {
  const cache = new SnapshotCache(path.join(fixture(t), 'snapshot.json'));
  const retired = 'antigravity-gemini-desktop-300';
  const hub = 'antigravity-quota-' + 'a'.repeat(24);
  const windows = [{ id: hub, sampledAt: 900, resetsAt: 4000, percentRemaining: 75 }];
  const geminiDesktop = { quota: { windows: [{ id: retired, percentRemaining: 50 }] } };
  const data = { fetchedAt: 1000, sourceStatus: { antigravity: { ok: true } },
    antigravity: { available: true, quota: { windows }, geminiDesktop },
    quotaTimeline: { pool: hub, pools: [{ id: hub }, { id: retired }] },
    quotaLastChangedAt: { [hub]: 900, [retired]: 900, [`antigravity:${retired}`]: 900 } };
  cache.save(data, 'synthetic');
  const upgraded = cache.load('synthetic', 2000);
  assert.deepEqual(upgraded.antigravity.quota.windows, windows);
  assert.deepEqual(upgraded.quotaTimeline.pools, [{ id: hub }]);
  assert.ok(!JSON.stringify(upgraded).includes(retired));
  assert.equal(upgraded.antigravity.geminiDesktop, undefined);
  cache.save({ ...data, antigravity: { geminiDesktop } }, 'synthetic');
  assert.equal(cache.load('synthetic', 2000), null);
});

test('local-only network collectors replay same-account samples without requests or synthetic history points', async t => {
  const store = history(), now = Date.now();
  store.saveBalanceSample = store.saveQuotaSample = () => assert.fail('Cached samples must not be written as new observations');
  const noNetwork = () => assert.fail('Local phase cannot request network');
  const credential = { kind: 'api-key', secret: 'synthetic-key' };
  const key = createHash('sha256').update('api-key:synthetic-key').digest('hex');
  store.saveCache(`deepseek-balance:${key}`, { accountKey: key, balances: [{ currency: 'CNY', total: 1 }], sampledAt: now - 60000 });
  const balance = await fetchBalance(store, { credential, cachedOnly: true, now, fetchFn: noNetwork });
  assert.equal(balance.sampledAt, now - 60000); assert.equal(balance.cached, true);
  const switched = await fetchBalance(store, { credential: { ...credential, secret: 'different-account' }, cachedOnly: true, fetchFn: noNetwork });
  assert.deepEqual(switched.balances, []); assert.equal(switched.sampledAt, undefined);
  const dir = fixture(t), file = path.join(dir, 'credentials.toml');
  fs.writeFileSync(file, 'windsurf_api_key="synthetic-key"\napi_server_url="https://server.devin.ai"\n');
  const account = require('../src/devin.cjs').readCredential(file).accountKey;
  store.saveCache(`devin-subscription:${account}`, { sampledAt: now - 60000,
    quota: { windows: [{ windowMinutes: 1440, usedPercent: 0.25, resetsAt: now + 60000 }] } });
  const sub = await fetchSubscription(store, { file, cachedOnly: true, now, fetchImpl: noNetwork });
  assert.equal(sub.sampledAt, now - 60000); assert.equal(sub.quota.windows[0].usedPercent, 0.25);
  assert.equal(sub.cached, true);
  fs.writeFileSync(file, 'windsurf_api_key="different-account"\napi_server_url="https://server.devin.ai"\n');
  assert.equal((await fetchSubscription(store, { file, cachedOnly: true, fetchImpl: noNetwork })).quota, undefined);
  await refreshPricing(store, { cachedOnly: true });
  assert.equal(store.loadCache('pricing-last-attempt'), null);
  await assert.rejects(fetchHistoricalUsdRate(store, '2026-10-14', { cachedOnly: true, fetchFn: noNetwork }), /等待联网/);
});

test('Codex live quota cache is isolated across account switches, including an in-flight query', async t => {
  const dir = fixture(t); let account = 'a'; const pending = deferred();
  const verification = new Verification(dir, () => pending.promise, Date.now, () => account);
  const run = verification.sample(); account = 'b';
  pending.resolve({ ok: true, responseReceivedAt: Date.now(), snapshots: [{ limitId: 'codex', primary: { usedPercent: 50, windowDurationMins: 300 } }] });
  await run;
  assert.equal(verification.displayRate(), null);
  assert.equal(verification.status().lastSuccess, undefined);
});

test('Codex checkpoint restores metadata, quotas and log cursors without rereading historical JSONL or SQL rows', t => {
  const dir = fixture(t), root = path.join(dir, 'sessions'); fs.mkdirSync(root);
  const file = path.join(root, 'session.jsonl'); fs.writeFileSync(file, codexLines());
  const db = new DatabaseSync(path.join(dir, 'logs_2.sqlite'));
  db.exec('CREATE TABLE logs(id INTEGER PRIMARY KEY, ts INTEGER, thread_id TEXT, target TEXT, feedback_log_body TEXT)');
  db.prepare('INSERT INTO logs VALUES(1,1,?,?,?)').run('synthetic-session', 'unrelated', 'PRIVATE-DIALOGUE'); db.close();
  const original = new CodexUsageScanner(dir, { fullHistory: true });
  const first = original.scan();
  assert.equal(first.events.length, 1);
  const saved = clone(original.checkpoint());
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE-DIALOGUE/);
  const restarted = new CodexUsageScanner(dir, { fullHistory: true }); restarted.restore(saved);
  let parsed = 0; const parse = restarted.parseLine.bind(restarted);
  restarted.parseLine = (...args) => { parsed++; return parse(...args); };
  const next = restarted.scan();
  assert.equal(next.events.length, 0); assert.equal(parsed, 0);
  assert.equal(next.rateLimit.windows[0].usedPercent, first.rateLimit.windows[0].usedPercent);
  assert.equal(restarted.logCursors.get('tiers').id, 1);
  assert.equal(restarted.logCursors.get('quota').id, 1);
  fs.appendFileSync(file, codexLines(20).split('\n').slice(2).join('\n'));
  const appended = restarted.scan();
  assert.equal(appended.events.length, 1);
  assert.equal(appended.events[0].model, 'gpt-6-astra');
  assert.equal(appended.events[0].effort, 'high');
  assert.equal(appended.events[0].fast, true);
  assert.equal(parsed, 1);
});

test('Claude checkpoints resume incomplete UTF-8 records and detect replacement/truncation/same-size rewrites', t => {
  const dir = fixture(t), file = path.join(dir, 'session.jsonl');
  const complete = assistant('first') + '\n', partial = assistant('second').replace('PRIVATE-DIALOGUE', '中文正文');
  const bytes = Buffer.from(partial), cut = bytes.indexOf(Buffer.from('中文')) + 1;
  fs.writeFileSync(file, Buffer.concat([Buffer.from(complete), bytes.subarray(0, cut)]));
  const original = new ClaudeCodeScanner([dir]); assert.equal(original.scan().events.length, 1);
  const saved = clone(original.checkpoint());
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE|中文|message/);
  const restarted = new ClaudeCodeScanner([dir]); restarted.restore(saved);
  assert.equal(restarted.scan().events.length, 0);
  fs.appendFileSync(file, Buffer.concat([bytes.subarray(cut), Buffer.from('\n')]));
  assert.equal(restarted.scan().events[0].eventKey, 'claude:second:second');
  fs.writeFileSync(file, assistant('third') + '\n');
  assert.equal(restarted.scan().events[0].eventKey, 'claude:third:third');
  const changed = assistant('third', 20) + '\n';
  fs.writeFileSync(file, changed);
  // Force a distinct timestamp even on filesystems with coarse write times.
  fs.utimesSync(file, new Date(), new Date(Date.now() + 2000));
  assert.equal(restarted.scan().events[0].input, 20);
  fs.renameSync(file, file + '.old'); fs.writeFileSync(file, assistant('other') + '\n');
  assert.equal(restarted.scan().events[0].eventKey, 'claude:other:other');
});

test('durable cursors advance only on explicit post-import commit, stay scoped and tolerate corrupt checkpoints', t => {
  const dir = fixture(t), file = path.join(dir, 'session.jsonl'), store = history();
  fs.writeFileSync(file, assistant('first') + '\n');
  const scanner = new ClaudeCodeScanner([dir]); checkpoints.restore(scanner, store, 'claude', dir);
  scanner.scan();
  assert.equal(store.caches.size, 0); // A crash before event commit must replay the scan.
  const uncommitted = new ClaudeCodeScanner([dir]); checkpoints.restore(uncommitted, store, 'claude', dir);
  assert.equal(uncommitted.scan().events.length, 1);
  checkpoints.commit(scanner, store, 'claude', dir);
  const resumed = new ClaudeCodeScanner([dir]); checkpoints.restore(resumed, store, 'claude', dir);
  assert.equal(resumed.scan().events.length, 0);
  fs.appendFileSync(file, assistant('not-yet-imported') + '\n');
  assert.equal(resumed.scan().events.length, 1);
  checkpoints.rollback(store, 'claude'); // Simulate an event transaction failing after the scan.
  assert.equal(resumed.scan().events.length, 1);
  const otherHistory = new ClaudeCodeScanner([dir]); checkpoints.restore(otherHistory, history(), 'claude', dir);
  assert.equal(otherHistory.scan().events.length, 2);
  const otherScope = new ClaudeCodeScanner([dir]); checkpoints.restore(otherScope, store, 'claude', 'elsewhere');
  assert.equal(otherScope.scan().events.length, 2);
  store.saveCache('scan-checkpoint:claude:v1', { version: 1, scope: JSON.stringify(dir), state: { files: [['bad', { offset: -1 }]] } });
  const corrupt = new ClaudeCodeScanner([dir]); checkpoints.restore(corrupt, store, 'claude', dir);
  assert.equal(corrupt.scan().events.length, 2);
});

test('DeepSeek and Devin checkpoints skip unchanged input after restart', t => {
  const dir = fixture(t);
  const log = path.join(dir, 'session.jsonl');
  const message = { type: 'assistant/message', seq: 1, time: Date.now(), data: { turn: 1, step: 0,
    message: { source: { model: 'deepseek-v4-pro' }, content: 'PRIVATE-DIALOGUE' },
    usage: { inputTokens: 10, outputTokens: 2 } } };
  fs.writeFileSync(log, [JSON.stringify({ type: 'session', version: 4, id: 'synthetic' }), JSON.stringify(message), ''].join('\n'));
  const deepseek = new DeepSeekScanner([dir]); assert.equal(deepseek.scan().events.length, 1);
  const restarted = new DeepSeekScanner([dir]); restarted.restore(clone(deepseek.checkpoint()));
  assert.equal(restarted.scan().events.length, 0);
  fs.appendFileSync(log, JSON.stringify({ ...message, seq: 2, data: { ...message.data, step: 1 } }) + '\n');
  assert.equal(restarted.scan().events.length, 2); // Changed generations are deliberately re-parsed.
  assert.doesNotMatch(JSON.stringify(restarted.checkpoint()), /PRIVATE-DIALOGUE/);
  const file = path.join(dir, 'sessions.db'); fs.writeFileSync(file, 'synthetic');
  let reads = 0;
  const read = () => { reads++; return { events: [{ eventKey: 'a', input: 2 }], files: 1, scanErrors: [] }; };
  const devin = new DevinUsageScanner(file, read); devin.scan();
  const next = new DevinUsageScanner(file, read); next.restore(clone(devin.checkpoint()));
  assert.equal(next.scan().events.length, 0); assert.equal(reads, 1);
  fs.appendFileSync(file, 'changed'); next.scan(); assert.equal(reads, 2);
});

test('all local snapshot builders run without fetch and survive process restart without duplicated or missed events', t => {
  const dir = fixture(t);
  const script = `
    const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
    // Keep the local 30-day aggregation fixture independent of the wall clock.
    Date.now=()=>Date.parse('2026-10-16T01:00:00Z');
    const root=process.argv[1]; os.homedir=()=>root;
    process.env.APPDATA=path.join(root,'AppData/Roaming'); process.env.CODEX_HOME=path.join(root,'.codex');
    process.env.WIDGET_SYSTEM_APPDATA=process.env.APPDATA; process.env.LOCALAPPDATA=path.join(root,'AppData/Local');
    process.env.CLAUDE_CONFIG_DIR=path.join(root,'.claude'); process.env.DSH_HOME=path.join(root,'.dsh');
    process.env.DSH_SESSIONS_DIR=path.join(root,'.dsh/sessions'); process.env.DEVIN_SESSIONS_DB=path.join(root,'devin/cli/sessions.db');
    process.env.DEVIN_HOME=path.join(root,'devin'); process.env.DEEPSEEK_API_KEY='synthetic-secret';
    process.env.DEVIN_USAGE_CREDENTIALS_FILE=path.join(root,'devin/credentials.toml');
    let calls=0; global.fetch=async()=>{calls++;throw new Error('No network in local phase');};
    fs.mkdirSync(path.join(root,'.codex/sessions'),{recursive:true});
    const {getHistory}=require('./src/history.cjs'); const history=getHistory();
    const hash=require('node:crypto').createHash;
    for(const [secret,sampledAt] of [['synthetic-secret',1],['synthetic-other',2]]) {
      const accountKey=hash('sha256').update('api-key:'+secret).digest('hex');
      history.saveCache('deepseek-balance:'+accountKey,{accountKey,kind:'api-key',balances:[{currency:'CNY',total:1}],sampledAt});
    }
    const {CodexUsageScanner}=require('./src/codex.cjs');let parsed=0;
    const parse=CodexUsageScanner.prototype.parseLine;CodexUsageScanner.prototype.parseLine=function(...args){parsed++;return parse.apply(this,args);};
    const {fetchSnapshot}=require('./src/lib.cjs');
    (async()=>{const data=await fetchSnapshot({network:false});
      process.env.DEEPSEEK_API_KEY='synthetic-other';
      const switched=await fetchSnapshot({network:false,sources:['codex']});
      console.log(JSON.stringify({calls,parsed,local:data.localOnly,count:data.combined.eventCount,
        accountSwitchSample:switched.deepseek?.balance.sampledAt,
        balance:data.deepseek?.balance.sampledAt,subscription:data.devin?.subscription.sampledAt}));history.close();
    })().catch(()=>{console.log('LOCAL_FAILED');process.exitCode=1;});
  `;
  fs.mkdirSync(path.join(dir, '.codex/sessions'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.codex/sessions/test.jsonl'), codexLines());
  fs.mkdirSync(path.join(dir, '.claude/projects'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/projects/test.jsonl'), assistant('claude-one') + '\n');
  const run = () => {
    const result = spawnSync(process.execPath, ['-e', script, dir], { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 20000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').at(-1));
  };
  const first = run(); assert.equal(first.calls, 0); assert.equal(first.local, true); assert.equal(first.count, 2);
  assert.equal(first.accountSwitchSample, 2);
  const second = run(); assert.equal(second.calls, 0); assert.equal(second.count, first.count);
  assert.ok(first.parsed > 0); assert.equal(second.parsed, 0);
  fs.appendFileSync(path.join(dir, '.claude/projects/test.jsonl'), assistant('claude-two') + '\n');
  assert.equal(run().count, first.count + 1);
});

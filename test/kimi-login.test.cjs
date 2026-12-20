const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { Worker } = require('node:worker_threads');
const { createOfficialUsageReader, quotaPayload, instances, UNAVAILABLE } = require('../src/kimi-login.cjs');
const envelope = () => ({ code:0, data:{ kind:'ok', quota:{ usages:{ limit5h:{ usedRatio:.25, resetAt:'2030-01-01T00:00:00Z' },
  monthTotal:{ usedRatio:0 }, monthCode:{ usedRatio:1 }, unknown:{ usedRatio:1, secret:'private' } },
  extraUsage:{ balanceCents:123, email:'private-email' } }, access_token:'private-access' } });
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-native-'));
  const dir = path.join(home, 'server/instances'), file = path.join(home, 'credentials/kimi-code.json');
  fs.mkdirSync(dir, { recursive:true }); fs.mkdirSync(path.dirname(file));
  fs.mkdirSync(path.join(home, 'bin'));
  fs.writeFileSync(path.join(home, 'bin', process.platform === 'win32' ? 'kimi.exe' : 'kimi'), 'synthetic executable');
  fs.writeFileSync(path.join(home, 'server.token'), 'private-local-server-bearer');
  t.after(() => fs.rmSync(home, { recursive:true, force:true }));
  const register = (pid, extra = {}) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, host:'127.0.0.1', port:58123, heartbeat_at:Date.now(), ...extra }));
  return { home, file, register, env:{ KIMI_USAGE_WORK_DIR:path.join(home, 'runtime') } };
}
const okResponse = () => ({ ok:true, status:200, json:async () => envelope() });

test('native quota normalization keeps only supported windows and never transports wallet, identity, raw errors or tokens', () => {
  const value = quotaPayload(envelope());
  assert.deepEqual(Object.keys(value.usages), ['limit_5h','limit_month_total','limit_month_code']);
  assert.equal(value.usages.limit_month_total.used_ratio, 0);
  assert.equal(value.usages.limit_month_code.used_ratio, 1);
  assert.doesNotMatch(JSON.stringify(value), /private|email|balanceCents|extraUsage|access_token/);
  assert.throws(() => quotaPayload({ code:0, data:{ kind:'error', message:'private-refresh-token' } }), { message:UNAVAILABLE });
  assert.throws(() => quotaPayload({ code:0, data:{ kind:'ok', quota:{ usages:{ limit5h:{ usedRatio:2 } } } } }), { message:UNAVAILABLE });
});

test('reuses a live official server with only its local bearer; retries local token rotation without spawning or shutdown', async t => {
  const f = fixture(t); f.register(process.pid); let calls = 0;
  const read = createOfficialUsageReader({ env:f.env, spawnImpl:() => assert.fail('already running'), fetchImpl:async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:58123/api/v1/oauth/usage');
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    if (++calls === 1) {
      assert.equal(options.headers.Authorization, 'Bearer private-local-server-bearer');
      fs.writeFileSync(path.join(f.home, 'server.token'), 'private-rotated-local-bearer');
      return { ok:false, status:401 };
    }
    assert.equal(options.headers.Authorization, 'Bearer private-rotated-local-bearer');
    return okResponse();
  } });
  const value = await read({ file:f.file });
  assert.equal(calls, 2); assert.equal(value.usages.limit_5h.used_ratio, .25);
});

test('native server discovery rejects remote hosts, stale records, invalid ports and dead pids', t => {
  const f = fixture(t);
  f.register(1, { host:'attacker.example' }); f.register(2, { host:'0.0.0.0' });
  f.register(3, { port:70000 }); f.register(4, { heartbeat_at:Date.now()-61000 });
  f.register(5); f.register(6, { host:'::1' });
  const found = instances(f.home, { alive:pid => pid !== 5 });
  assert.equal(found.length, 1); assert.equal(found[0].origin, 'http://[::1]:58123');
});

test('one owned hidden official server serves concurrent renewals and is shut down after the OAuth result', async t => {
  const f = fixture(t); let spawned = 0, killed = 0; const requests = [];
  const child = new EventEmitter(); child.pid = 123456; child.kill = () => { killed++; child.emit('exit', 0); };
  const read = createOfficialUsageReader({ env:f.env, alive:() => true, cleanupMs:0,
    spawnImpl:(exe, args, options) => {
      spawned++; assert.equal(exe, path.join(f.home, 'bin', process.platform === 'win32' ? 'kimi.exe' : 'kimi'));
      assert.deepEqual(args, ['web','--no-open','--host','127.0.0.1','--port','0']);
      assert.equal(options.windowsHide, true); assert.equal(options.stdio, 'ignore');
      assert.equal(options.env.KIMI_CODE_HOME, f.home); assert.equal(options.env.TEMP, options.cwd);
      assert.equal(options.env.TMP, options.cwd); assert.equal(options.env.TMPDIR, options.cwd);
      f.register(child.pid); return child;
    }, fetchImpl:async (url, options) => {
      requests.push([new URL(url).pathname, options.method]);
      if (options.method === 'POST') child.emit('exit', 0);
      return okResponse();
    } });
  const [first, second] = await Promise.all([read({ file:f.file }), read({ file:f.file })]);
  assert.deepEqual(first, second); assert.equal(spawned, 1); assert.equal(killed, 0);
  assert.deepEqual(requests, [['/api/v1/oauth/usage','GET'],['/api/v1/shutdown','POST']]);
});

test('startup timeout reaps only the owned child; the next attempt can recover', async t => {
  const f = fixture(t); let killed = 0;
  const child = new EventEmitter(); child.pid = 123456; child.kill = () => { killed++; child.emit('exit', 0); };
  const read = createOfficialUsageReader({ env:f.env, startupMs:0, cleanupMs:0, spawnImpl:() => child });
  await assert.rejects(read({ file:f.file }), { message:UNAVAILABLE });
  assert.equal(killed, 1);
  f.register(process.pid);
  const recovered = createOfficialUsageReader({ env:f.env, fetchImpl:async () => okResponse() });
  assert.ok((await recovered({ file:f.file })).usages);
});

test('a live official server failure keeps its process and grant owner intact and redacts raw errors', async t => {
  const f = fixture(t); f.register(process.pid);
  const read = createOfficialUsageReader({ env:f.env, spawnImpl:() => assert.fail('must not race another manager'),
    fetchImpl:async () => { throw new Error('private-bearer-and-upstream-error'); } });
  await assert.rejects(read({ file:f.file }), { message:UNAVAILABLE });
  assert.equal(instances(f.home).length, 1);
});

test('aborting a renewal reaps the owned child and clears in-flight state', async t => {
  const f = fixture(t), abort = new AbortController(); let killed = 0;
  const child = new EventEmitter(); child.pid = 123456; child.kill = () => { killed++; child.emit('exit', 0); };
  const read = createOfficialUsageReader({ env:f.env, cleanupMs:0, spawnImpl:() => child });
  const pending = read({ file:f.file, signal:abort.signal }); abort.abort();
  await assert.rejects(pending, { message:UNAVAILABLE }); assert.equal(killed, 1);
});

test('worker renewal delegates to the main-process owner through the quota-only broker', async t => {
  const script = `const {parentPort}=require('node:worker_threads');require(${JSON.stringify(require.resolve('../src/kimi-login.cjs'))}).readOfficialUsage({file:'synthetic-file'}).then(payload=>{parentPort.postMessage({done:true,payload});parentPort.close();});`;
  const worker = new Worker(script, { eval:true });
  t.after(() => worker.terminate());
  const result = await new Promise((resolve, reject) => {
    worker.on('error', reject); worker.on('message', m => {
      if (m.kind === 'kimi-usage-request') {
        assert.equal(m.file, 'synthetic-file');
        assert.deepEqual(Object.keys(m).sort(), ['file','kind','requestId']);
        worker.postMessage({ kind:'kimi-usage-result', requestId:m.requestId, ok:true, payload:{ usages:{ limit_5h:{ used_ratio:.5 } } } });
      } else if (m.done) resolve(m.payload);
    });
  });
  assert.equal(result.usages.limit_5h.used_ratio, .5);
});

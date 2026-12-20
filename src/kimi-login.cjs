// Delegate renewal to the installed official CLI. The widget never exchanges,
// stores or writes refresh tokens, and never starts a login flow or model task.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { isMainThread, parentPort } = require('node:worker_threads');

const UNAVAILABLE = 'Kimi Code 自动续期暂不可用，已保留最近成功数据，将自动重试';
const LOGIN_REQUIRED = 'Kimi Code 官方客户端确认登录已失效，请在 Kimi Code 重新登录';
const activeChildren = new Set();
// A data worker can be terminated while renewal is in flight. Spawn in the main
// process via the broker below, so app exit still owns and reaps its children.
if (isMainThread) process.once('exit', () => {
  for (const child of activeChildren) child.kill();
});
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function context(file, env = process.env) {
  const resolved = path.resolve(file);
  if (path.basename(resolved) !== 'kimi-code.json' || path.basename(path.dirname(resolved)) !== 'credentials') throw new Error(UNAVAILABLE);
  const home = path.dirname(path.dirname(resolved));
  const executable = env.KIMI_USAGE_CLI || path.join(home, 'bin', process.platform === 'win32' ? 'kimi.exe' : 'kimi');
  return { home, executable };
}
function serverOrigin(info) {
  if (!Number.isSafeInteger(info?.port) || info.port < 1 || info.port > 65535) return null;
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(info.host)) return null;
  return `http://${info.host.includes(':') ? '[::1]' : '127.0.0.1'}:${info.port}`;
}
function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
function instances(home, { alive = pidAlive, now = Date.now() } = {}) {
  const dir = path.join(home, 'server/instances');
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const result = [];
  for (const name of names.filter(n => n.endsWith('.json')).slice(0, 32)) {
    try {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 16384) continue;
      const info = JSON.parse(fs.readFileSync(file, 'utf8'));
      const origin = serverOrigin(info);
      if (origin && Number.isFinite(info.heartbeat_at) && Math.abs(now - info.heartbeat_at) < 60000 && alive(info.pid)) result.push({ ...info, origin });
    } catch {}
  }
  return result.sort((a, b) => b.heartbeat_at - a.heartbeat_at);
}
function quotaPayload(envelope) {
  const data = envelope?.data;
  if (![0, 200].includes(envelope?.code) || data?.kind !== 'ok' || !data.quota?.usages) throw new Error(UNAVAILABLE);
  const usages = {};
  for (const [local, remote] of [['limit5h', 'limit_5h'], ['limit7d', 'limit_7d'], ['monthTotal', 'limit_month_total'], ['monthCode', 'limit_month_code']]) {
    const row = data.quota.usages[local];
    if (typeof row?.usedRatio !== 'number' || !Number.isFinite(row.usedRatio) || row.usedRatio < 0 || row.usedRatio > 1) continue;
    usages[remote] = { used_ratio: row.usedRatio, reset_time: typeof row.resetAt === 'string' && Number.isFinite(Date.parse(row.resetAt)) ? row.resetAt : null };
  }
  if (!Object.keys(usages).length) throw new Error(UNAVAILABLE);
  return { usages };
}
function createOfficialUsageReader({ fetchImpl = fetch, spawnImpl = spawn, alive = pidAlive, startupMs = 10000, requestMs = 45000, cleanupMs = 1500, env = process.env } = {}) {
  const pending = new Map();
  async function request(home, origin, route, method, signal) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const secret = fs.readFileSync(path.join(home, 'server.token'), 'utf8').trim();
      if (!/^[\x21-\x7e]{16,512}$/.test(secret)) throw new Error(UNAVAILABLE);
      const response = await fetchImpl(origin + route, { method, headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
        redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(requestMs)]) : AbortSignal.timeout(requestMs) });
      // The persistent local-server bearer may itself have been rotated.
      if (response.status === 401 && !attempt) { await response.body?.cancel?.(); continue; }
      if (!response.ok) { await response.body?.cancel?.(); throw new Error(UNAVAILABLE); }
      if (method === 'POST') { await response.body?.cancel?.(); return; }
      return response.json();
    }
  }
  async function read(file, signal) {
    const { home, executable } = context(file, env);
    signal?.throwIfAborted();
    const existing = instances(home, { alive })[0];
    if (existing) {
      try { return quotaPayload(await request(home, existing.origin, '/api/v1/oauth/usage', 'GET', signal)); }
      catch {
        // Do not start another manager if an official server is still alive:
        // it owns refresh rotation, including a possible transient failure.
        if (alive(existing.pid)) throw new Error(UNAVAILABLE);
      }
    }
    if (!fs.existsSync(executable)) throw new Error(UNAVAILABLE);
    const workDir = path.resolve(env.KIMI_USAGE_WORK_DIR || 'G:/Codex Workspace/Projects/cursor-usage-widget/kimi-runtime');
    fs.mkdirSync(workDir, { recursive: true });
    let child, exited = false, origin, spawnFailed = false;
    const stop = () => { if (child && !exited && !spawnFailed) child.kill(); };
    try {
      child = spawnImpl(executable, ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
        // No diagnostic/session workload is created in the source tree.
        cwd: workDir, windowsHide: true, stdio: 'ignore',
        env: { ...env, TEMP: workDir, TMP: workDir, TMPDIR: workDir, KIMI_CODE_HOME: home, KIMI_DISABLE_TELEMETRY: '1' },
      });
      activeChildren.add(child);
      child.once('exit', () => { exited = true; activeChildren.delete(child); });
      child.once('error', () => { spawnFailed = true; activeChildren.delete(child); });
      signal?.addEventListener('abort', stop, { once: true });
      const deadline = Date.now() + startupMs;
      while (Date.now() < deadline && !exited && !spawnFailed) {
        signal?.throwIfAborted();
        origin = instances(home, { alive }).find(info => info.pid === child.pid)?.origin;
        if (origin) break;
        await wait(100);
      }
      if (!origin || exited || spawnFailed) throw new Error(UNAVAILABLE);
      return quotaPayload(await request(home, origin, '/api/v1/oauth/usage', 'GET', signal));
    } finally {
      signal?.removeEventListener('abort', stop);
      // Never shut down a user's existing server. Only this owned child is
      // closed, after its official OAuth write has finished.
      if (origin && !exited && !signal?.aborted) {
        try { await request(home, origin, '/api/v1/shutdown', 'POST', AbortSignal.timeout(cleanupMs)); } catch {}
      }
      const until = Date.now() + cleanupMs;
      while (child && !exited && !spawnFailed && Date.now() < until) await wait(50);
      stop();
    }
  }
  return (options) => {
    const key = path.resolve(options.file);
    if (pending.has(key)) return pending.get(key);
    const promise = read(options.file, options.signal).catch(() => { throw new Error(UNAVAILABLE); }).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  };
}

const nativeUsage = createOfficialUsageReader();
function readOfficialUsage(options) {
  if (isMainThread || !parentPort) return nativeUsage(options);
  // Only normalized quota fields cross the worker boundary. No bearer token,
  // upstream error body, CLI stdout or credential contents are transported.
  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    const timer = setTimeout(() => finish(new Error(UNAVAILABLE)), 60000);
    const receive = message => {
      if (message?.kind !== 'kimi-usage-result' || message.requestId !== requestId) return;
      finish(message.ok ? null : new Error(UNAVAILABLE), message.payload);
    };
    function finish(error, payload) {
      clearTimeout(timer); parentPort.off('message', receive);
      if (error) reject(error); else resolve(payload);
    }
    parentPort.on('message', receive);
    parentPort.postMessage({ kind: 'kimi-usage-request', requestId, file: options.file });
  });
}
module.exports = { readOfficialUsage, createOfficialUsageReader, quotaPayload, instances, UNAVAILABLE, LOGIN_REQUIRED };

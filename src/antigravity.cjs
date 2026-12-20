// Read-only consumer of the installed official Hub. No listener, cloud API,
// OAuth extraction, token refresh, model request, or client-file writes.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const hash = value => createHash('sha256').update(value).digest('hex');
const STATUS_PATH = '/exa.language_server_pb.LanguageServerService/GetUserStatus';
const SUMMARY_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const QUOTA_SCHEMA = 'official-groups-v1';
const homePath = () => process.env.ANTIGRAVITY_HOME || path.join(os.homedir(), '.gemini', 'antigravity');
const appDataPath = () => process.env.ANTIGRAVITY_APP_DATA || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Antigravity');
const binaryPath = () => process.env.ANTIGRAVITY_BINARY || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
function readSmall(file, max = 1024 * 1024) {
  if (fs.statSync(file).size > max) throw Error('Antigravity 本机状态文件过大');
  return fs.readFileSync(file, 'utf8');
}
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {}
}
function readStable(fn, delays = [20, 40]) {
  for (let i = 0; ; i++) {
    try { return fn(); }
    catch (error) {
      if (error?.code === 'ENOENT' || i >= delays.length) throw error;
      sleepSync(delays[i]);
    }
  }
}
function descriptors() {
  try {
    const dir = path.join(homePath(), 'daemon');
    return fs.readdirSync(dir).filter(n => /^hub_\d+\.json$/.test(n)).slice(0, 100)
      .map(name => { try {
        const file = path.join(dir, name), stat = fs.statSync(file), v = JSON.parse(readSmall(file, 4096));
        if (!Number.isInteger(v.pid) || v.pid <= 0
          || !Number.isInteger(v.httpPort) || v.httpPort < 1 || v.httpPort > 65535
          || typeof v.csrfToken !== 'string' || !/^[\w-]{16,256}$/.test(v.csrfToken)) return null;
        return { pid: v.pid, port: v.httpPort, csrf: v.csrfToken, mtime: stat.mtimeMs };
      } catch { return null; } }).filter(Boolean).sort((a, b) => b.mtime - a.mtime).slice(0, 3);
  } catch { return []; }
}
// Bind identity to the signed-in account scope rather than transient daemon
// PIDs/ports, and retry brief concurrent writes to app_storage.json on Windows.
function identityContext({ throwOnReadError = false } = {}) {
  try {
    const login = readStable(() => JSON.parse(readSmall(path.join(appDataPath(), 'app_storage.json')))['agy.onboarding.lastLoginUsername']);
    const scope = readStable(() => readSmall(path.join(appDataPath(), 'credential-user-scope'), 4096)).trim();
    if (typeof login !== 'string' || !login.trim() || !scope) return null;
    return hash(JSON.stringify([login.trim().toLowerCase(), scope]));
  } catch (error) {
    if (throwOnReadError && error?.code !== 'ENOENT') throw error;
    return null;
  }
}
// Confirm both executable and listener ownership before sending even a local
// CSRF token. Metadata alone is insufficient (stale ports can be reused).
function validateOwner(d) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const script = `$p=Get-Process -Id ${d.pid} -ErrorAction Stop; $ports=@(Get-NetTCPConnection -State Listen -LocalPort ${d.port} -ErrorAction Stop | Where-Object { $_.OwningProcess -eq ${d.pid} }); if($ports.Count -gt 0){$p.Path}`;
  return new Promise(resolve => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 7000, maxBuffer: 4096 }, (error, stdout) => {
      resolve(!error && path.resolve(stdout.trim()).toLowerCase() === path.resolve(binaryPath()).toLowerCase());
    }));
}
function requestLocal(d, rpcPath) {
  // node:http connects directly to the literal loopback address; it does not
  // honor HTTP_PROXY, redirect, disable TLS verification, or resolve a host.
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('Antigravity 本机官方状态暂不可读，请确认客户端已登录并运行'));
    const req = http.request({ hostname: '127.0.0.1', port: d.port, path: rpcPath, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': 2, 'Connect-Protocol-Version': '1', 'X-Codeium-Csrf-Token': d.csrf },
      agent: false }, res => {
      let size = 0; const chunks = [];
      if (res.statusCode !== 200) { res.resume(); fail(); return; }
      res.on('data', chunk => { size += chunk.length; if (size > 2 * 1024 * 1024) { res.destroy(); fail(); } else chunks.push(chunk); });
      res.on('error', fail);
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { fail(); } });
    });
    const timer = setTimeout(() => req.destroy(), 5000);
    req.once('close', () => clearTimeout(timer)); req.on('error', fail); req.end('{}');
  });
}
const requestStatus = d => requestLocal(d, STATUS_PATH);
const requestSummary = d => requestLocal(d, SUMMARY_PATH);
const label = (v, fallback) => typeof v === 'string' && v.trim() ? v.replace(/[\r\n<>]/g, '').slice(0, 120) : fallback;
function normalizeQuotaSummary(raw, accountKey, now = Date.now()) {
  const response = raw?.response || raw;
  if (!response || typeof response !== 'object') throw Error('Antigravity 官方共享额度暂不可读');
  const groups = Array.isArray(response.groups) ? response.groups : [];
  const top = Array.isArray(response.buckets) ? response.buckets : [];
  const windows = new Map();
  const add = (bucket, group, groupIndex) => {
    if (!bucket || typeof bucket.bucketId !== 'string' || !bucket.bucketId || bucket.bucketId.length > 512) return;
    const window = label(bucket.window, 'unknown');
    const windowMinutes = window === 'weekly' ? 10080 : window === '5h' ? 300 : null;
    const windowName = window === 'weekly' ? '每周' : window === '5h' ? '5 小时' : label(bucket.displayName, '额度窗口');
    const id = `antigravity-quota-${hash(JSON.stringify([bucket.bucketId, window])).slice(0, 24)}`;
    const fraction = typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)
      && bucket.remainingFraction >= 0 && bucket.remainingFraction <= 1 ? bucket.remainingFraction : null;
    const parsed = typeof bucket.resetTime === 'string' ? Date.parse(bucket.resetTime) : NaN;
    const resetsAt = Number.isFinite(parsed) ? parsed : null;
    const expired = resetsAt != null && resetsAt <= now, inactive = bucket.disabled === true;
    const percentRemaining = expired || inactive || fraction == null ? null : fraction * 100;
    const value = { id, pool: `${id}:${accountKey}`, name: `${group} · ${windowName}`, group, groupIndex, window,
      windowName, windowMinutes, startsAt: null, resetsAt, percentRemaining,
      usedPercent: percentRemaining == null ? null : 100 - percentRemaining, sampledAt: now, expired, inactive };
    const previous = windows.get(id);
    if (!previous) windows.set(id, value);
    else {
      // The server bucket ID + window is authoritative. Never merge different
      // buckets merely because they currently have the same percentage/reset.
      if (previous.percentRemaining !== value.percentRemaining || previous.resetsAt !== resetsAt || previous.inactive !== inactive) {
        previous.percentRemaining = previous.usedPercent = null;
      }
      if (previous.group !== group && !previous.group.split(' / ').includes(group)) {
        previous.group += ` / ${group}`; previous.name = `${previous.group} · ${windowName}`;
      }
    }
  };
  groups.forEach((g, index) => { for (const bucket of Array.isArray(g?.buckets) ? g.buckets : []) add(bucket, label(g.displayName, '订阅额度'), index); });
  // Ungrouped official buckets still have real IDs; repeated IDs deduplicate.
  for (const bucket of top) {
    const id = `antigravity-quota-${hash(JSON.stringify([bucket?.bucketId, label(bucket?.window, 'unknown')])).slice(0, 24)}`;
    add(bucket, windows.get(id)?.group || '其他官方额度', groups.length);
  }
  if (!windows.size) throw Error('Antigravity 官方共享额度暂不可读，未使用旧逐模型额度替代');
  return { grouped: true, windows: [...windows.values()] };
}
function normalizeStatus(raw, now = Date.now(), summary) {
  const user = raw?.userStatus;
  const failure = user?.cascadeModelConfigData?.errorMessage;
  if (typeof failure === 'string' && failure) {
    if (/unauthenticated|unauthorized|invalid.?credential|not.?logged|sign.?in required/i.test(failure)) {
      const error = Error('Antigravity 官方客户端需要重新登录'); error.code = 'SIGNED_OUT'; throw error;
    }
    if (/timeout|timed out|deadline exceeded/i.test(failure)) throw Error('Antigravity 官方客户端连接服务端超时，请确认客户端可正常显示额度');
    throw Error('Antigravity 官方客户端暂未取得服务端额度');
  }
  const identity = user?.email;
  if (typeof identity !== 'string' || !identity.trim()) throw Error('Antigravity 本机登录身份未知');
  const accountKey = hash(identity.trim().toLowerCase());
  const quota = normalizeQuotaSummary(summary, accountKey, now);
  const plan = user.planStatus?.planInfo?.planName;
  return { accountKey, planName: typeof plan === 'string' ? plan.replace(/[\r\n<>]/g, '').slice(0, 100) : 'Antigravity（套餐未知）',
    quota, quotaSchema: QUOTA_SCHEMA, sampledAt: now, billingSupported: false };
}
function decorate(value, cached, now, error = null) {
  return { ...value, ok: !error, cached, error, quota: { grouped: true, windows: value.quota.windows.map(w => ({ ...w,
    expired: w.resetsAt != null && w.resetsAt <= now,
    usedPercent: w.resetsAt != null && w.resetsAt <= now ? null : w.usedPercent,
    percentRemaining: w.resetsAt != null && w.resetsAt <= now ? null : w.percentRemaining })) } };
}
async function fetchSubscription(history, { now = Date.now(), cachedOnly = false, force = false,
  context = identityContext, discover = descriptors, validate = validateOwner, request = requestStatus, summaryRequest = requestSummary } = {}) {
  const identity = context();
  const active = history.loadCache('antigravity-active-account')?.value;
  if (!identity || active?.context !== identity) history.saveCache('antigravity-active-account', { accountKey: null, context: identity });
  const saved = identity ? history.loadCache(`antigravity-subscription:${identity}`)?.value : null;
  const old = saved?.quotaSchema === QUOTA_SCHEMA && saved?.quota?.grouped === true
    && Array.isArray(saved.quota.windows) && saved.quota.windows.length ? saved : null;
  const attempt = identity ? history.loadCache(`antigravity-attempt:${QUOTA_SCHEMA}:${identity}`)?.value : null;
  const replay = error => {
    if (!old) return { ok: false, error, pending: cachedOnly };
    history.saveCache('antigravity-active-account', { accountKey: old.accountKey, context: identity });
    return decorate(old, true, now, error);
  };
  if (attempt?.signedOut && (cachedOnly || !force && now - attempt.at < 60000)) return { ok: false, error: attempt.error };
  if (cachedOnly) return replay(old ? null : '请运行并登录本机 Antigravity，等待本地额度同步');
  if (!force && old && now >= old.sampledAt && now - old.sampledAt < 60000) return replay(null);
  if (!force && attempt && now >= attempt.at && now - attempt.at < 60000) return replay(attempt.error);
  let error = '请运行并登录本机 Antigravity，仅读取官方客户端的本地状态';
  for (const descriptor of discover()) {
    try {
      if (!identity || !await validate(descriptor)) continue;
      const [status, summary] = await Promise.all([request(descriptor), summaryRequest(descriptor)]);
      const value = normalizeStatus(status, now, summary);
      if (context() !== identity) { history.saveCache('antigravity-active-account', { accountKey: null }); return { ok: false, error: 'Antigravity 登录状态变化，等待重新同步' }; }
      history.saveCache('antigravity-active-account', { accountKey: value.accountKey, context: identity });
      history.saveCache(`antigravity-subscription:${identity}`, value);
      history.saveCache(`antigravity-attempt:${QUOTA_SCHEMA}:${identity}`, { at: now, error: null });
      const definitions = value.quota.windows.map(w => ({ id: w.id, source: 'antigravity', label: `Antigravity ${w.name}`, group: w.group, typicalMs: null }));
      const key = `antigravity-pools:${value.accountKey}`;
      const previous = (history.loadCache(key)?.value || []).filter(p => /^antigravity-quota-[a-f0-9]{24}$/.test(p.id));
      history.saveCache(key, [...new Map([...previous, ...definitions].map(p => [p.id, p])).values()]);
      for (const w of value.quota.windows) if (!w.expired && !w.inactive && w.usedPercent != null) history.saveQuotaSample({ source: 'antigravity', ...w, timestamp: now });
      return decorate(value, false, now);
    } catch (e) {
      const known = ['Antigravity 官方客户端连接服务端超时，请确认客户端可正常显示额度',
        'Antigravity 官方客户端暂未取得服务端额度', 'Antigravity 官方客户端需要重新登录',
        'Antigravity 官方共享额度暂不可读', 'Antigravity 官方共享额度暂不可读，未使用旧逐模型额度替代'];
      error = known.includes(e.message) ? e.message : 'Antigravity 本机官方状态暂不可读，已保留同一登录状态的上次采样';
      if (e.code === 'SIGNED_OUT') {
        history.saveCache('antigravity-active-account', { accountKey: null, context: identity });
        history.saveCache(`antigravity-attempt:${QUOTA_SCHEMA}:${identity}`, { at: now, error, signedOut: true });
        return { ok: false, error };
      }
      // Once the newest live official Hub answered, do not fall back to an
      // older instance, which could belong to another sign-in session.
      break;
    }
  }
  if (identity) history.saveCache(`antigravity-attempt:${QUOTA_SCHEMA}:${identity}`, { at: now, error });
  return replay(error);
}
module.exports = { SUMMARY_PATH, QUOTA_SCHEMA, requestSummary, normalizeQuotaSummary, homePath, appDataPath, descriptors, identityContext, validateOwner, requestStatus, normalizeStatus, fetchSubscription, STATUS_PATH };

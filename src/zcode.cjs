// ZCode 3.16.3: read-only model_usage and existing desktop credentials.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, createDecipheriv } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const hash = value => createHash('sha256').update(String(value)).digest('hex');
const home = (env = process.env) => path.resolve(env.ZCODE_HOME || path.join(env.ZCODE_DATA_BASE_DIR || os.homedir(), '.zcode'));
const credentialsFile = () => process.env.ZCODE_USAGE_CREDENTIALS_FILE || path.join(home(), 'v2/credentials.json');
const sessionsFile = () => process.env.ZCODE_SESSIONS_DB || path.join(home(), 'cli/db/db.sqlite');
function decrypt(value, env = process.env) {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('enc:v1:')) return value;
  try {
    const parts = value.slice(7).split('.');
    if (parts.length !== 3) throw new Error();
    const [iv, tag, bytes] = parts.map(v => Buffer.from(v, 'base64url'));
    const secret = env.ZCODE_CREDENTIAL_SECRET || `zcode-credential-fallback:${os.platform()}:${os.homedir()}:${os.userInfo().username}`;
    const cipher = createDecipheriv('aes-256-gcm', createHash('sha256').update(secret).digest(), iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(bytes), cipher.final()]).toString('utf8');
  } catch { throw new Error('ZCode 登录配置无法解密，请检查本机凭据环境'); }
}
function readCredential(file = credentialsFile(), env = process.env) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return env.ZCODE_USAGE_API_KEY ? apiCredential(env.ZCODE_USAGE_API_KEY, env) : null; throw new Error('ZCode 登录配置无法读取'); }
  try {
    const family = decrypt(data['oauth:active_provider'], env);
    if (!['bigmodel', 'zai'].includes(family)) return env.ZCODE_USAGE_API_KEY ? apiCredential(env.ZCODE_USAGE_API_KEY, env) : null;
    const token = decrypt(data[`oauth:${family}:access_token`], env);
    const user = JSON.parse(decrypt(data[`oauth:${family}:user_info`], env) || '{}');
    if (!token || !user.id) throw new Error();
    // Keep the selected paid-plan scope separate from personal trial/card buckets.
    let selection;
    try { selection = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'setting.json'), 'utf8')).providerFamilyConnectionSelections?.[family]; }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const unsupportedScope = selection && !['individual-coding-plan', 'start-plan'].includes(selection.kind);
    const client = require('./zcode-buckets.cjs').clientContext(file, env);
    let startJwt = decrypt(data.zcodejwttoken, env), startError = null;
    if (startJwt) {
      let principal;
      try {
        const claims = JSON.parse(Buffer.from(startJwt.split('.')[1], 'base64url'));
        const owners = [claims.sub, claims.user_id].filter(v => v != null);
        if (owners.length && owners.every(v => String(v) === String(user.id))) principal = owners[0];
      } catch {}
      if (String(principal || '') !== String(user.id)) { startJwt = null; startError = 'ZCode 客户端登录信息尚未同步，体验额度等待同账号登录态'; }
    }
    return { family, secret: env.ZCODE_USAGE_API_KEY || token, startJwt, startError, client,
      scope: selection?.kind || 'individual-coding-plan', unsupportedScope,
      credentialFingerprint: hash(JSON.stringify([token, startJwt, selection, client.deviceMid])),
      accountKey: hash(JSON.stringify([family, user.id, selection || null, env.ZCODE_USAGE_API_KEY || null, client.deviceMid])).slice(0, 24) };
  } catch (e) { throw new Error(e.message?.startsWith('ZCode ') ? e.message : 'ZCode 登录配置格式无效'); }
}
function apiCredential(secret, env) {
  const family = env.ZCODE_USAGE_PROVIDER === 'zai' ? 'zai' : 'bigmodel';
  return { family, secret, scope: 'api-key', accountKey: hash(`${family}:${secret}`).slice(0, 24) };
}
const finite = n => typeof n === 'number' && Number.isFinite(n) ? n : null;
function normalizeQuota(payload, now = Date.now()) {
  if (payload?.success === false || ![0, 200].includes(payload?.code) || !Array.isArray(payload?.data?.limits)) throw new Error('ZCode 套餐额度暂不可读；未返回可识别的官方额度');
  const windows = [];
  for (const limit of payload.data.limits) {
    // Keep the server's type, rather than interpreting all limits as five hours.
    const tokenLimit = ['TOKENS_LIMIT', 'CREDIT_LIMIT'].includes(limit.type);
    const spec = tokenLimit && limit.unit === 3 && limit.number === 5 ? ['zcode-300', '5 小时', 300]
      : tokenLimit && limit.unit === 6 ? ['zcode-10080', '每周', 10080]
        : limit.type === 'TIME_LIMIT' && limit.unit === 5 && limit.number === 1 ? ['zcode-month', '月度工具', null] : null;
    if (!spec) continue;
    const used = finite(limit.percentage);
    if (used == null || used < 0 || used > 100) continue;
    const resetsAt = finite(limit.nextResetTime);
    const [id, name, windowMinutes] = spec;
    windows.push({ id, name, windowMinutes, usedPercent: used, percentRemaining: 100 - used,
      pool: id, resetsAt: resetsAt > 0 ? resetsAt : null, startsAt: null, sampledAt: now,
      expired: resetsAt > 0 && resetsAt <= now });
  }
  return { windows };
}
function fetchSubscription(history, options) {
  return require('./zcode-subscription.cjs').fetchSubscription(history, options);
}
function eventFromRow(row) {
  if (row.status === 'running') return null;
  const counts = [row.input_tokens, row.output_tokens, row.cache_read_input_tokens, row.cache_creation_input_tokens];
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('invalid usage');
  const [totalInput, output, cacheRead, cacheWrite] = counts;
  if (totalInput < cacheRead + cacheWrite) throw new Error('invalid input breakdown');
  if (!counts.some(n => n > 0)) return null;
  if (!Number.isSafeInteger(row.started_at) || row.started_at <= 0 || !row.id) throw new Error('invalid identity');
  const identity = row.logical_request_id ? `${row.logical_request_id}:${row.attempt_index}` : row.id;
  const model = typeof row.model_id === 'string' && /^[\w.\-/\[\]:]{1,120}$/.test(row.model_id) ? row.model_id : 'unknown';
  return { source: 'zcode', eventKey: `zcode:${hash(identity)}`, timestamp: row.started_at, model,
    input: totalInput - cacheRead - cacheWrite, output, cacheRead, cacheWrite, count: 1, pool: 'zcode',
    effort: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(row.variant) ? row.variant : null,
    fast: false, fastKnown: false, costCents: null, pricingStatus: 'unavailable' };
}
function scanZCodeUsage(file = sessionsFile()) {
  if (!fs.existsSync(file)) return { events: [], files: 0, scanErrors: [] };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const events = new Map(), scanErrors = [];
    // No messages, tool output, raw usage, identities or provider metadata leave SQLite.
    const rows = db.prepare(`SELECT id,logical_request_id,attempt_index,model_id,variant,status,started_at,
      input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens FROM model_usage
      WHERE status != 'running' ORDER BY started_at,completed_at`).iterate();
    for (const row of rows) {
      try { const event = eventFromRow(row); if (event) events.set(event.eventKey, event); }
      catch { scanErrors.push('ZCode 部分请求用量无效，已保留可读记录及历史'); }
    }
    return { events: [...events.values()], files: 1, scanErrors: [...new Set(scanErrors)] };
  } catch { return { events: [], files: 1, scanErrors: ['ZCode 会话库暂不可读或版本不支持，已保留历史'] }; }
  finally { db?.close(); }
}
// Same durable signature / rollback contract as the other SQLite collector.
const { DevinUsageScanner } = require('./devin.cjs');
let scanner;
function scanIncrementalZCodeUsage(history) {
  const file = sessionsFile();
  if (!scanner || scanner.file !== file) scanner = new DevinUsageScanner(file, scanZCodeUsage);
  require('./scan-checkpoint.cjs').restore(scanner, history, 'zcode', [file, 1]);
  return scanner.scan();
}
function commitZCodeScan(history) { require('./scan-checkpoint.cjs').commit(scanner, history, 'zcode', [scanner?.file, 1]); }
module.exports = { home, credentialsFile, sessionsFile, decrypt, readCredential, normalizeQuota, fetchSubscription,
  eventFromRow, scanZCodeUsage, scanIncrementalZCodeUsage, commitZCodeScan };

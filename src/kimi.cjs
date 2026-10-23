const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createInterface } = require('node:readline');

const hash = value => createHash('sha256').update(value).digest('hex');
const kimiHome = (env = process.env) => path.resolve(env.KIMI_CODE_HOME || env.KIMI_HOME || path.join(os.homedir(), '.kimi-code'));
const credentialsFile = (env = process.env) => env.KIMI_USAGE_CREDENTIALS_FILE || path.join(kimiHome(env), 'credentials/kimi-code.json');
const sessionsDir = (env = process.env) => env.KIMI_SESSIONS_DIR || path.join(kimiHome(env), 'sessions');
const numeric = v => v == null || v === '' || typeof v === 'boolean' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const time = v => numeric(v) != null ? (Number(v) < 1e12 ? Number(v) * 1000 : Number(v)) : typeof v === 'string' ? Date.parse(v) || null : null;
const PARSER_VERSION = 2;
function requestModel(value) {
  if (typeof value !== 'string' || !value.trim() || value === 'agent-loop') return 'unknown';
  return value.replace(/^kimi-code\//, '');
}

function readCredential(file = credentialsFile()) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof c.access_token !== 'string' || !c.access_token) throw new Error();
    // A JWT identity survives token rotation; opaque tokens safely invalidate caches.
    let identity = c.access_token;
    try { const claims = JSON.parse(Buffer.from(c.access_token.split('.')[1], 'base64url')); if (claims.sub) identity = `${claims.iss || ''}:${claims.sub}`; } catch {}
    return { secret: c.access_token, accountKey: hash(identity).slice(0, 24) };
  } catch (e) { if (e.code === 'ENOENT') return null; throw new Error('Kimi Code 登录配置无法读取'); }
}

// Current desktop schema verified from the installed official application;
// legacy CLI schema follows MoonshotAI/kimi-cli ui/shell/usage.py.
function normalizeStatus(payload, now = Date.now()) {
  const windows = [];
  const add = (id, name, minutes, usedPercent, resetsAt) => {
    if (usedPercent == null || usedPercent < 0 || usedPercent > 100) return;
    windows.push({ id: `kimi-${id}`, name, windowMinutes: minutes, usedPercent,
      percentRemaining: 100 - usedPercent, resetsAt, sampledAt: now,
      startsAt: minutes && resetsAt ? resetsAt - minutes * 60000 : null,
      startEstimated: true, expired: resetsAt != null && resetsAt <= now });
  };
  if (payload?.usages && typeof payload.usages === 'object') {
    for (const [key, id, name, minutes] of [['limit_5h', '300', '5 小时', 300], ['limit_7d', '10080', '每周', 10080],
      ['limit_month_total', 'month-total', '月度总额度', null], ['limit_month_code', 'month-code', '月度 Code', null]]) {
      const row = payload.usages[key];
      add(id, name, minutes, numeric(row?.used_ratio) == null ? null : numeric(row.used_ratio) * 100, time(row?.reset_time));
    }
  } else {
    const row = (data, id, name, minutes) => {
      const limit = numeric(data?.limit), used = numeric(data?.used), remaining = numeric(data?.remaining);
      add(id, name, minutes, limit > 0 && (used != null || remaining != null)
        ? (used ?? limit - remaining) / limit * 100 : null,
      time(data?.resetAt ?? data?.reset_at ?? data?.resetTime ?? data?.reset_time));
    };
    row(payload?.usage, '10080', '每周', 10080);
    for (const item of Array.isArray(payload?.limits) ? payload.limits : []) {
      const duration = numeric(item.window?.duration), unit = String(item.window?.timeUnit || '');
      const minutes = duration == null ? null : duration * (/MINUTE/.test(unit) ? 1 : /HOUR/.test(unit) ? 60 : /DAY/.test(unit) ? 1440 : 1 / 60);
      if (minutes === 300 || minutes === 10080) row(item.detail || item, String(minutes), minutes === 300 ? '5 小时' : '每周', minutes);
    }
  }
  if (!windows.length) throw new Error('Kimi Code 未返回可识别的额度，保持未知');
  return { planName: 'Kimi Code（套餐未知）', quota: { windows: [...new Map(windows.map(w => [w.id, w])).values()] }, sampledAt: now };
}

async function fetchSubscription(history, { now = Date.now(), file = credentialsFile(), fetchImpl = fetch, cachedOnly = false, force = false } = {}) {
  let credential;
  try { credential = readCredential(file); } catch (e) { history.saveCache('kimi-active-account', { accountKey: null }); return { error: e.message, ok: false }; }
  const accountKey = credential?.accountKey || null;
  history.saveCache('kimi-active-account', { accountKey });
  if (!credential) return { ok: false, error: '未找到 Kimi Code 登录，请先在本机 Kimi Code 登录' };
  const key = `kimi-subscription:${accountKey}`, previous = history.loadCache(key)?.value;
  const decorate = (value, cached, error = null) => ({ ...value, accountKey, cached, ok: !error, error,
    quota: { windows: value.quota.windows.map(w => ({ ...w, pool: `${w.id}:${accountKey}`, expired: w.resetsAt != null && w.resetsAt <= now })) } });
  if (cachedOnly) return previous ? { ...decorate(previous, true), pending: true } : { accountKey, ok: false, pending: true, error: 'Kimi Code 额度等待联网同步' };
  const attempt = history.loadCache(`${key}:attempt`)?.value;
  if (!force && previous && now >= previous.sampledAt && now - previous.sampledAt < 60000) return decorate(previous, true);
  if (!force && attempt?.error && now >= attempt.at && now - attempt.at < 60000)
    return previous ? decorate(previous, true, attempt.error) : { accountKey, ok: false, error: attempt.error };
  try {
    const response = await fetchImpl('https://api.kimi.com/coding/v1/usages', {
      headers: { Authorization: `Bearer ${credential.secret}`, Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error([401, 403].includes(response.status) ? 'Kimi Code 登录已失效，请在 Kimi Code 重新登录' : `Kimi Code 额度查询失败（HTTP ${response.status}）`);
    const value = normalizeStatus(await response.json(), now);
    if (readCredential(file)?.accountKey !== accountKey) throw new Error('Kimi Code 账号已变化，等待下次同步');
    history.saveCache(key, value);
    history.saveCache(`${key}:attempt`, { at: now, error: null });
    const result = decorate(value, false);
    for (const w of result.quota.windows) if (!w.expired) history.saveQuotaSample({ source: 'kimi', ...w, timestamp: w.sampledAt });
    return result;
  } catch (e) {
    let currentAccount;
    try { currentAccount = readCredential(file)?.accountKey || null; } catch { currentAccount = null; }
    if (currentAccount !== accountKey) {
      history.saveCache('kimi-active-account', { accountKey: currentAccount });
      return { accountKey: currentAccount, ok: false, cached: false, error: 'Kimi Code 账号已变化，等待下次同步' };
    }
    const error = /^Kimi Code /.test(e.message) ? e.message : 'Kimi Code 额度暂不可用，已保留最近成功数据';
    history.saveCache(`${key}:attempt`, { at: now, error });
    return previous ? decorate(previous, true, error) : { accountKey, ok: false, cached: false, error };
  }
}

async function scanFile(file) {
  const events = new Map(), contexts = new Map();
  const desktopSteps = new Map(), evidence = new Map();
  let origin = null;
  const occurrences = new Map();
  const agent = file.split(/[\\/]/).slice(-2, -1)[0];
  let errors = false;
  const size = fs.statSync(file).size;
  if (!size) return { events: [], errors: false };
  const tail = Buffer.alloc(1), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, tail, 0, 1, size - 1); } finally { fs.closeSync(fd); }
  const stream = fs.createReadStream(file, { encoding: 'utf8', end: size - 1 });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const consume = (message, timestamp, scope = 'main') => {
    if (!message) return;
    const p = message.payload || {}, type = message.type;
    if (type === 'SubagentEvent') return consume(p.event, timestamp, p.agent_id || scope);
    let context = contexts.get(scope);
    if (!context) { context = {}; contexts.set(scope, context); }
    if (type === 'TurnBegin') { context.turn = p.id || timestamp; context.model = p.model || null; context.effort = p.effort || null; }
    if (type === 'StepBegin') { context.step = timestamp; context.model = p.model || context.model; context.effort = p.effort || context.effort; }
    if (type !== 'StatusUpdate' || !p.token_usage) return;
    const u = p.token_usage;
    // kosong TokenUsage.input excludes both cache categories.
    const values = [u.input_other, u.output, u.input_cache_read ?? 0, u.input_cache_creation ?? 0];
    if (!values.every(v => Number.isSafeInteger(v) && v >= 0) || !Number.isFinite(timestamp)) { errors = true; return; }
    const identity = p.message_id || u.message_id || `${context.turn || ''}:${context.step || timestamp}:${scope}`;
    const model = requestModel(p.model ?? context.model);
    const eventKey = `kimi:${hash(String(identity))}`;
    const priority = p.evidencePriority || 0;
    if ((evidence.get(eventKey) ?? -1) > priority) return;
    evidence.set(eventKey, priority);
    events.set(eventKey, { source: 'kimi', eventKey, timestamp, model, effort: /^(low|high|max)$/.test(p.effort || context.effort) ? p.effort || context.effort : null,
      fast: /-highspeed$/.test(model), fastKnown: /-highspeed$/.test(model), count: 1, pool: 'kimi',
      input: values[0], output: values[1], cacheRead: values[2], cacheWrite: values[3], costCents: null, pricingStatus: 'unavailable' });
  };
  const parse = line => {
      if (!line?.trim()) return;
      try {
        const row = JSON.parse(line);
        if (row.type === 'metadata') { origin = row.created_at ?? null; return; }
        const scope = row.agentId || agent;
        if (row.type === 'context.append_loop_event' && row.event?.type === 'step.begin') {
          desktopSteps.set(scope, { turnId: row.event.turnId, step: row.event.step, startedAt: time(row.time), request: null });
          return;
        }
        if (row.type === 'llm.request') {
          const step = desktopSteps.get(scope);
          // Immutable, per-request evidence. A later profile/config update
          // must never change the model or effort of a completed call.
          if (step && row.kind === 'loop' && row.turnStep === `${step.turnId}.${step.step}`
            && time(row.time) >= step.startedAt) {
            step.request = { model: requestModel(row.model), effort: row.thinkingEffort };
          }
          return;
        }
        if (row.type === 'context.append_loop_event' && row.event?.type === 'step.end') {
          const e = row.event, step = desktopSteps.get(scope);
          if (step && e.turnId === step.turnId && e.step === step.step && e.messageId && e.usage) {
            const previous = events.get(`kimi:${hash(String(e.messageId))}`);
            const model = step.request?.model && step.request.model !== 'unknown' ? step.request.model : previous?.model;
            consume({ type: 'StatusUpdate', payload: { message_id: e.messageId, model,
              effort: step.request?.effort, evidencePriority: 2, token_usage: {
                input_other: e.usage.inputOther, output: e.usage.output,
                input_cache_read: e.usage.inputCacheRead, input_cache_creation: e.usage.inputCacheCreation,
              } } }, time(row.time));
          }
          desktopSteps.delete(scope);
          return;
        }
        // Desktop 1.5 wire records are final assistant metadata, not the
        // Python CLI's streaming StatusUpdate envelope. Never import content,
        // headers, raw usage, tool arguments, or the current config's model.
        if (/^(?:human\.)?agent\.message\.appended$/.test(row.type)) {
          const entry = row.message, meta = entry?.meta, u = meta?.usage;
          if (entry?.message?.role !== 'assistant' || !u) return;
          const timestamp = time(row.time);
          const occurrence = occurrences.get(row.time) || 0;
          occurrences.set(row.time, occurrence + 1);
          const id = meta.messageId || meta.headers?.['x-request-id'] || meta.key
            || (origin != null ? `${origin}:${row.time}:${agent}:${occurrence}` : null);
          if (!id || timestamp == null) { errors = true; return; }
          if ([u.inputOther, u.output, u.inputCacheRead, u.inputCacheCreation].every(v => v === 0)) return;
          consume({ type: 'StatusUpdate', payload: { message_id: id, model: requestModel(meta.model?.model),
            evidencePriority: 1,
            token_usage: { input_other: u.inputOther, output: u.output,
              input_cache_read: u.inputCacheRead, input_cache_creation: u.inputCacheCreation } } }, timestamp);
          return;
        }
        consume(row.message, time(row.timestamp));
      }
      catch { errors = true; }
  };
  try {
    let pending;
    for await (const line of lines) { parse(pending); pending = line; }
    if (tail[0] === 10) parse(pending);
    else errors = true; // An incomplete final line must be retried after append.
  } finally { lines.close(); stream.destroy(); }
  return { events: [...events.values()], errors };
}

class KimiUsageScanner {
  constructor(root = sessionsDir()) { this.root = root; this.signatures = new Map(); }
  checkpoint() { return { parserVersion: PARSER_VERSION, signatures: [...this.signatures] }; }
  restore(value) { this.signatures = new Map(value.parserVersion === PARSER_VERSION ? value.signatures || [] : []); }
  async scan() {
    const files = [], scanErrors = [], events = new Map();
    const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file); else if (entry.name === 'wire.jsonl') files.push(file);
    } };
    try { if (fs.existsSync(this.root)) walk(this.root); }
    catch { scanErrors.push('Kimi Code 会话目录无法读取，已保留历史'); }
    for (const file of files) {
      try {
        const stat = fs.statSync(file), signature = `${stat.ino}:${stat.birthtimeMs}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        if (this.signatures.get(file) === signature) continue;
        const result = await scanFile(file);
        for (const event of result.events) {
          if (!events.has(event.eventKey) || events.get(event.eventKey).timestamp <= event.timestamp) events.set(event.eventKey, event);
        }
        if (!result.errors) this.signatures.set(file, signature);
        else scanErrors.push('Kimi Code 部分用量记录未完成或格式未知，已保留可读记录及历史');
      } catch { scanErrors.push('Kimi Code 会话无法读取，已保留历史'); }
    }
    return { events: [...events.values()], files: files.length, scanErrors: [...new Set(scanErrors)] };
  }
}
let scanner;
async function scanIncrementalKimiUsage(history) {
  const root = sessionsDir();
  if (!scanner || scanner.root !== root) scanner = new KimiUsageScanner(root);
  require('./scan-checkpoint.cjs').restore(scanner, history, 'kimi', root);
  return scanner.scan();
}
function commitKimiScan(history) { require('./scan-checkpoint.cjs').commit(scanner, history, 'kimi', scanner?.root); }
module.exports = { kimiHome, credentialsFile, sessionsDir, readCredential, normalizeStatus, fetchSubscription, scanFile, KimiUsageScanner, scanIncrementalKimiUsage, commitKimiScan };

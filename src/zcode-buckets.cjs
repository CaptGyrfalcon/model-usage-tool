const fs = require('node:fs');
// Electron's patched fs treats *.asar as a virtual directory. The collector
// needs the archive bytes, including when it runs in the Electron data worker.
const archiveFs = process.versions.electron ? require('original-fs') : fs;
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const versionCache = new Map();
function desktopVersion(env = process.env) {
  if (/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(env.ZCODE_APP_VERSION || '')) return env.ZCODE_APP_VERSION;
  const file = env.ZCODE_APP_ASAR || path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'Programs/ZCode/resources/app.asar');
  let fd;
  try {
    const stat = archiveFs.statSync(file), signature = `${stat.size}:${stat.mtimeMs}`;
    if (versionCache.get(file)?.signature === signature) return versionCache.get(file).version;
    fd = archiveFs.openSync(file, 'r');
    const prefix = Buffer.alloc(16); archiveFs.readSync(fd, prefix, 0, 16, 0);
    const size = prefix.readUInt32LE(12);
    if (size <= 0 || size > 20 * 1024 * 1024) return null;
    const bytes = Buffer.alloc(size); archiveFs.readSync(fd, bytes, 0, size, 16);
    const entry = JSON.parse(bytes.toString()).files?.['package.json'];
    if (!entry || entry.size > 65536 || entry.unpacked) return null;
    const json = Buffer.alloc(entry.size);
    archiveFs.readSync(fd, json, 0, json.length, 8 + prefix.readUInt32LE(4) + Number(entry.offset));
    const version = JSON.parse(json.toString()).version;
    if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version || '')) return null;
    versionCache.set(file, { signature, version }); return version;
  } catch { return null; }
  finally { if (fd != null) archiveFs.closeSync(fd); }
}
function clientContext(credentialsFile, env = process.env) {
  let deviceMid = null;
  try { deviceMid = JSON.parse(fs.readFileSync(path.join(path.dirname(credentialsFile), 'telemetry-state.json'), 'utf8')).deviceMid; } catch {}
  if (typeof deviceMid !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(deviceMid)) deviceMid = null;
  return { deviceMid, version: desktopVersion(env) };
}
function sourceHeaders(client) {
  if (!client?.deviceMid || !client?.version) throw new Error('ZCode 体验额度需要现有客户端设备标识和安装版本，请先启动官方客户端');
  return { 'User-Agent': `ZCode/${client.version}`, 'HTTP-Referer': 'https://zcode.z.ai', 'X-Title': 'Z Code@electron',
    'X-ZCode-App-Version': client.version, 'X-Platform': `${process.platform}-${process.arch}`,
    'X-Device-Mid': client.deviceMid, 'X-Client-Language': 'zh-CN',
    'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone };
}
function number(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function time(value) {
  const n = number(value); return n != null && n > 0 && n <= Number.MAX_SAFE_INTEGER / 1000 ? n * 1000 : null;
}
function label(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120) : fallback;
}
function normalizeBalance(payload, now = Date.now()) {
  if (payload?.code !== 0 || !Array.isArray(payload?.data?.plans) || !Array.isArray(payload?.data?.balances)) throw new Error('ZCode 体验套餐与 Token 卡余额格式无效，已保留历史');
  const plans = [], windows = [], seen = new Set();
  const data = payload.data;
  for (const p of data.plans) {
    if (!p.user_plan_id || !p.plan_id) continue;
    const planKey = hash([p.user_plan_id, p.plan_id]).slice(0, 24);
    const plan = { key: planKey, name: label(p.name, 'ZCode 权益'),
      status: ['active', 'expired', 'pending'].includes(p.status?.toLowerCase()) ? p.status.toLowerCase() : 'unknown',
      startsAt: time(p.starts_at), expiresAt: time(p.ends_at) };
    if (plan.expiresAt != null && plan.expiresAt <= now) plan.status = 'expired';
    plans.push(plan);
    for (const b of data.balances) {
      // Never assign a template's balance to every instance of that template.
      if (b.user_plan_id !== p.user_plan_id || b.plan_id !== p.plan_id || !b.bucket_id || !b.entitlement_id) continue;
      if (b.meter !== 'model_usage' || b.unit_type !== 'token') continue;
      const entitlement = p.entitlements?.find(e => e.entitlement_id === b.entitlement_id);
      if (!entitlement) continue;
      const id = `zcode-bucket-${hash([p.user_plan_id, b.bucket_id, b.entitlement_id]).slice(0, 24)}`;
      if (seen.has(id)) continue; seen.add(id);
      const totalTokens = number(b.total_units), remainingTokens = number(b.remaining_units);
      const ratio = totalTokens > 0 && remainingTokens != null && remainingTokens <= totalTokens ? remainingTokens / totalTokens : null;
      const models = [...new Set((Array.isArray(b.capabilities) ? b.capabilities : [])
        .filter(v => typeof v === 'string' && /^model:[\w.-]{1,120}$/.test(v)).map(v => v.slice(6)))];
      const period = ['daily', 'one_time', 'weekly', 'monthly'].includes(entitlement.period) ? entitlement.period : 'unknown';
      const startsAt = time(b.period_start), periodEnd = time(b.period_end), expiresAt = time(b.expires_at);
      const endAt = expiresAt ?? periodEnd;
      const expiry = [endAt, plan.expiresAt].filter(v => v != null);
      const effectiveAt = time(entitlement.effective_at);
      const notStarted = [startsAt, effectiveAt, plan.startsAt].some(v => v != null && v > now);
      windows.push({ id, pool: id, kind: 'token-bucket', planKey, planName: plan.name, period, unit: 'token', models,
        name: `${plan.name} · ${models.length ? models.join(' / ') : label(b.show_name, 'Token')}`,
        totalTokens, remainingTokens, usedTokens: number(b.used_units), availableTokens: number(b.available_units), reservedTokens: number(b.reserved_units),
        usedPercent: ratio == null ? null : (1 - ratio) * 100, percentRemaining: ratio == null ? null : ratio * 100,
        startsAt, periodEnd, resetsAt: expiry.length ? Math.min(...expiry) : null, expiresAt,
        windowMinutes: null, sampledAt: now, notStarted,
        expired: plan.status === 'expired' || expiry.some(v => v <= now),
        inactive: plan.status !== 'active' || notStarted });
    }
  }
  return { plans, windows, sampledAt: now };
}
function poolDescriptors(windows) {
  return windows.filter(w => w.kind === 'token-bucket').map(w => ({ id: w.id, source: 'zcode', label: `ZCode · ${w.name}`, typicalMs: null }));
}
module.exports = { desktopVersion, clientContext, sourceHeaders, normalizeBalance, poolDescriptors };

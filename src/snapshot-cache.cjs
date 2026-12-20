const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isRetiredGeminiDesktopPool } = require('./quota-timeline.cjs');
const SNAPSHOT_VERSION = 3;

const blocked = /^(?:email|access[_-]?token|refresh[_-]?token|api[_-]?key|windsurf_api_key|token|password|secret|authorization|cookie|credentials|prompt|content|body|remainder|raw(?:Response)?|headers|messages)$/i;
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !blocked.test(key)).map(([key, item]) => [key, clean(item)]));
}
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch {}
}
function retryTransient(fn, delays = [15, 35]) {
  for (let i = 0; ; i++) {
    try { return fn(); }
    catch (error) {
      if (error?.code === 'ENOENT' || i >= delays.length) throw error;
      sleepSync(delays[i]);
    }
  }
}
function readFileStable(file) {
  try { return { exists: true, buffer: retryTransient(() => fs.readFileSync(file)) }; }
  catch (error) { return error?.code === 'ENOENT' ? { exists: false, buffer: null } : { exists: true, buffer: null }; }
}
function readJsonStable(file) {
  try {
    return retryTransient(() => {
      const raw = fs.readFileSync(file, 'utf8');
      return { exists: true, raw, data: JSON.parse(raw) };
    });
  } catch (error) {
    return error?.code === 'ENOENT' ? { exists: false, raw: null, data: null } : { exists: true, raw: null, data: null };
  }
}
function decodeJwtClaims(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const padded = parts[1] + '='.repeat((4 - (parts[1].length % 4)) % 4);
    const claims = JSON.parse(Buffer.from(padded, 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch { return null; }
}
function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function credentialFile(file) {
  const result = readFileStable(file);
  if (!result.exists) return 'missing';
  return result.buffer ? hash(result.buffer) : null;
}
// Codex OAuth refreshes rotate access/id/refresh tokens and last_refresh for
// the same signed-in account; derive identity from stable account identifiers.
function codexAccountIdentity(file) {
  const result = readJsonStable(file);
  if (!result.exists) return 'missing';
  if (!result.data || typeof result.data !== 'object') return null;
  const data = result.data;
  const tokens = data.tokens && typeof data.tokens === 'object' ? data.tokens : null;
  const authMode = nonEmptyString(data.auth_mode);
  const apiKey = nonEmptyString(data.OPENAI_API_KEY);
  const accountId = nonEmptyString(tokens?.account_id);
  const ownerId = nonEmptyString(tokens?.login_owner_id);
  let jwtSub = null, jwtAccountId = null;
  if (!accountId || !ownerId) {
    const claims = decodeJwtClaims(tokens?.id_token) || decodeJwtClaims(tokens?.access_token);
    if (claims) {
      jwtSub = nonEmptyString(claims.sub);
      const authClaim = claims['https://api.openai.com/auth'];
      jwtAccountId = nonEmptyString(authClaim?.chatgpt_account_id) || nonEmptyString(authClaim?.chatgpt_user_id);
    }
  }
  if (accountId || ownerId || jwtSub || jwtAccountId || apiKey) {
    return hash(JSON.stringify({
      v: 1, authMode,
      apiKey: apiKey ? hash(apiKey) : null,
      accountId, ownerId,
      jwtSub: ownerId ? null : jwtSub,
      jwtAccountId: accountId ? null : jwtAccountId,
    }));
  }
  return hash(result.raw);
}
// Claude Desktop writes window layout, tray timestamps and plugin cache metadata
// into config.json continuously; only track account UUID, sign-in presence and org.
function claudeDesktopIdentity(configFile, planUsageFile = null) {
  const result = readJsonStable(configFile);
  if (!result.exists) return 'missing';
  if (!result.data || typeof result.data !== 'object') return null;
  const data = result.data;
  const accountUuid = nonEmptyString(data.lastKnownAccountUuid) || nonEmptyString(data.accountUuid);
  const hasOAuth = Boolean(data['oauth:tokenCache'] || data['oauth:tokenCacheV2']);
  let org = null;
  if (planUsageFile) {
    const usage = readJsonStable(planUsageFile);
    if (usage.data && Array.isArray(usage.data.samples) && usage.data.samples.length) {
      const latest = usage.data.samples.filter(s => Number.isFinite(Number(s?.t))).sort((a, b) => Number(a.t) - Number(b.t)).at(-1);
      org = nonEmptyString(latest?.org);
    }
  }
  if (accountUuid || !hasOAuth) {
    return hash(JSON.stringify({ v: 1, accountUuid, hasOAuth, org }));
  }
  return hash(result.raw);
}
function claudeCredentialsIdentity(file) {
  const result = readJsonStable(file);
  if (!result.exists) return 'missing';
  if (!result.data || typeof result.data !== 'object') return null;
  const data = result.data;
  const oauth = data.claudeAiOauth && typeof data.claudeAiOauth === 'object' ? data.claudeAiOauth : data;
  const accountUuid = nonEmptyString(oauth.accountUuid) || nonEmptyString(oauth.account_uuid);
  const orgUuid = nonEmptyString(oauth.organizationUuid) || nonEmptyString(oauth.organization_uuid);
  const userId = nonEmptyString(oauth.userId) || nonEmptyString(oauth.user_id);
  const email = nonEmptyString(oauth.emailAddress) || nonEmptyString(oauth.email);
  const jwtSub = nonEmptyString(decodeJwtClaims(oauth.accessToken || oauth.access_token)?.sub);
  if (accountUuid || orgUuid || userId || email || jwtSub) {
    return hash(JSON.stringify({ v: 1, accountUuid, orgUuid, userId, email: email ? email.toLowerCase() : null, jwtSub }));
  }
  return hash(result.raw);
}
function accountContext(cursorAccount) {
  const { codexHomePath } = require('./codex.cjs');
  const { claudeConfigDirs } = require('./claude-code.cjs');
  const { claudeAppDataDir } = require('./claude-quota.cjs');
  const { resolveCredential } = require('./deepseek.cjs');
  const { readCredential } = require('./devin.cjs');
  const safely = fn => { try { return retryTransient(fn); } catch { return null; } };
  const deepseek = safely(() => { const c = resolveCredential(); return c ? hash(`${c.kind}:${c.secret}`) : 'missing'; });
  const antigravity = safely(() => require('./antigravity.cjs').identityContext({ throwOnReadError: true }) || 'missing');
  const zcode = safely(() => require('./zcode.cjs').readCredential()?.accountKey || 'missing');
  const kimi = safely(() => require('./kimi.cjs').readCredential()?.accountKey || 'missing');
  const devin = safely(() => readCredential()?.accountKey || 'missing');
  const claudeDir = claudeAppDataDir();
  const files = [
    [path.join(codexHomePath(), 'auth.json'), codexAccountIdentity(path.join(codexHomePath(), 'auth.json'))],
    ...claudeConfigDirs().map(dir => {
      const file = path.join(dir, '.credentials.json');
      return [file, claudeCredentialsIdentity(file)];
    }),
    [path.join(claudeDir, 'config.json'), claudeDesktopIdentity(path.join(claudeDir, 'config.json'), path.join(claudeDir, 'plan-usage-history.json'))],
  ];
  // If a credential cannot be read, do not replay a whole-account snapshot.
  if (deepseek == null || devin == null || kimi == null || zcode == null || antigravity == null || files.some(([, key]) => key == null)) return null;
  return hash(JSON.stringify({ cursor: cursorAccount, deepseek, devin, kimi, zcode, antigravity, antigravityQuotaSchema: require("./antigravity.cjs").QUOTA_SCHEMA, files }));
}

function expireLive(data, now = Date.now()) {
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    for (const child of Object.values(value)) visit(child);
    if (Number.isFinite(value.resetsAt) && value.resetsAt <= now) {
      value.expired = true;
      for (const key of ['usedPercent', 'percentUsed', 'percentRemaining', 'officialPercentUsed',
        'inferredTotalCents', 'inferredRemainingCents', 'packageTotalCents', 'remainingTokens', 'availableTokens', 'reservedTokens']) {
        if (Object.hasOwn(value, key)) value[key] = null;
      }
      for (const key of ['quotaEstimate', 'equivalentQuota']) {
        if (value[key]) for (const field of ['percentUsed', 'percentRemaining', 'inferredTotalCents', 'inferredRemainingCents', 'packageTotalCents']) value[key][field] = null;
      }
    }
  };
  [data.cursorModels, data.otherModels, data.codex?.quota, data.claude?.quota,
    data.antigravity?.quota, data.antigravity?.subscription?.quota,
    data.zcode?.quota, data.zcode?.subscription?.quota, data.kimi?.quota, data.kimi?.subscription?.quota, data.devin?.quota, data.devin?.subscription?.quota].forEach(visit);
  return data;
}

class SnapshotCache {
  constructor(file) { this.file = file; }
  load(context, now = Date.now()) {
    if (!context) return null;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved.version !== SNAPSHOT_VERSION || saved.context !== context || !Number.isFinite(saved.data?.fetchedAt)) return null;
      const data = withoutGeminiDesktop(clean(saved.data));
      if (!data) return null;
      expireLive(data, now);
      for (const state of Object.values(data.sourceStatus || {})) state.cached = true;
      data.quotaInsights = require('./quota-insights.cjs').buildQuotaInsights(data, now);
      return data;
    } catch { return null; }
  }
  save(data, context) {
    if (!context || !data || !Number.isFinite(data.fetchedAt)) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: SNAPSHOT_VERSION, context, data: clean(data) }));
      fs.renameSync(temp, this.file);
    } finally { try { fs.unlinkSync(temp); } catch {} }
  }
}
// Older startup snapshots may still carry the retired quota source.
function withoutGeminiDesktop(data) {
  if (data.antigravity?.geminiDesktop) {
    delete data.antigravity.geminiDesktop;
    if (!data.antigravity.available) {
      data.antigravity = null;
      delete data.sourceStatus?.antigravity;
      if (Object.values(data.sourceStatus || {}).every(source => !source.ok && !source.cached)) return null;
    }
  }
  if (isRetiredGeminiDesktopPool(data.quotaTimeline?.pool)) data.quotaTimeline = null;
  else if (data.quotaTimeline?.pools) data.quotaTimeline.pools = data.quotaTimeline.pools.filter(pool => !isRetiredGeminiDesktopPool(pool.id));
  for (const key of Object.keys(data.quotaLastChangedAt || {})) {
    if (isRetiredGeminiDesktopPool(key) || isRetiredGeminiDesktopPool(key.split(":")[1])) delete data.quotaLastChangedAt[key];
  }
  return data;
}
module.exports = { SnapshotCache, accountContext, credentialFile, codexAccountIdentity, claudeDesktopIdentity, claudeCredentialsIdentity, expireLive, clean };

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const blocked = /^(?:email|access[_-]?token|refresh[_-]?token|api[_-]?key|windsurf_api_key|token|password|secret|authorization|cookie|credentials|prompt|content|body|remainder|raw(?:Response)?|headers|messages)$/i;
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !blocked.test(key)).map(([key, item]) => [key, clean(item)]));
}
function hash(value) { return createHash('sha256').update(value).digest('hex'); }
function credentialFile(file) {
  try { return hash(fs.readFileSync(file)); }
  catch (error) { return error.code === 'ENOENT' ? 'missing' : null; }
}
function accountContext(cursorAccount) {
  const { codexHomePath } = require('./codex.cjs');
  const { claudeConfigDirs } = require('./claude-code.cjs');
  const { claudeAppDataDir } = require('./claude-quota.cjs');
  const { resolveCredential } = require('./deepseek.cjs');
  const { readCredential } = require('./devin.cjs');
  const safely = fn => { try { return fn(); } catch { return null; } };
  const deepseek = safely(() => { const c = resolveCredential(); return c ? hash(`${c.kind}:${c.secret}`) : 'missing'; });
  const kimi = safely(() => require('./kimi.cjs').readCredential()?.accountKey || 'missing');
  const devin = safely(() => readCredential()?.accountKey || 'missing');
  const files = [path.join(codexHomePath(), 'auth.json'),
    ...claudeConfigDirs().map(dir => path.join(dir, '.credentials.json')),
    path.join(claudeAppDataDir(), 'config.json')].map(file => [file, credentialFile(file)]);
  // If a credential cannot be read, do not replay a whole-account snapshot.
  if (deepseek == null || devin == null || kimi == null || files.some(([, key]) => key == null)) return null;
  return hash(JSON.stringify({ cursor: cursorAccount, deepseek, devin, kimi, files }));
}

function expireLive(data, now = Date.now()) {
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    for (const child of Object.values(value)) visit(child);
    if (Number.isFinite(value.resetsAt) && value.resetsAt <= now) {
      value.expired = true;
      for (const key of ['usedPercent', 'percentUsed', 'percentRemaining', 'officialPercentUsed',
        'inferredTotalCents', 'inferredRemainingCents', 'packageTotalCents']) {
        if (Object.hasOwn(value, key)) value[key] = null;
      }
      for (const key of ['quotaEstimate', 'equivalentQuota']) {
        if (value[key]) for (const field of ['percentUsed', 'percentRemaining', 'inferredTotalCents', 'inferredRemainingCents', 'packageTotalCents']) value[key][field] = null;
      }
    }
  };
  [data.cursorModels, data.otherModels, data.codex?.quota, data.claude?.quota,
    data.kimi?.quota, data.kimi?.subscription?.quota, data.devin?.quota, data.devin?.subscription?.quota].forEach(visit);
  return data;
}

class SnapshotCache {
  constructor(file) { this.file = file; }
  load(context, now = Date.now()) {
    if (!context) return null;
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved.version !== 1 || saved.context !== context || !Number.isFinite(saved.data?.fetchedAt)) return null;
      const data = expireLive(clean(saved.data), now);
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
      fs.writeFileSync(temp, JSON.stringify({ version: 1, context, data: clean(data) }));
      fs.renameSync(temp, this.file);
    } finally { try { fs.unlinkSync(temp); } catch {} }
  }
}
module.exports = { SnapshotCache, accountContext, credentialFile, expireLive, clean };

// Standard API list equivalents; independent of subscription/AI-credit charges.
const URL = 'https://cloud.google.com/model-garden/pricing';
const VERSION = 4;
const CACHE_WRITE_START = Date.parse('2027-01-12T00:00:00Z');
const FLASH_INTRO_END = Date.parse('2027-01-01T00:00:00Z');
const FLASH_ID = 'gemini-3.8-flash';
const GEMINI_STANDARD = [
  { key: 'gemini-helium', label: 'Gemini Helium', input: 1.5, cacheRead: .075, output: 7.5, cacheWrite: 1.875 },
  { key: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', input: 1.5, cacheRead: .075, output: 7.5, cacheWrite: 1.875 },
  { key: 'gemini-4-neon', label: 'Gemini 4 Neon', input: 3, cacheRead: .15, output: 15, cacheWrite: 3.75 },
];
const GEMINI_ALIASES = Object.freeze({
  'gemini-3.8-flash-tiered': FLASH_ID,
  'gemini-pro-orchestrator-neon': 'gemini-4-neon',
  'gemini-pro-orchestrator': 'gemini-4-carbon',
  'gemini-pro-orchestrator-argon': 'gemini-4-argon',
  'gemini-flash-worker-agy': 'gemini-4-hydrogen',
});
const GEMINI_PRICING_ALIASES = Object.freeze({
  'gemini-4-neon-b': 'gemini-4-neon',
});
const CLAUDE_ALIASES = Object.freeze({
  'claude-opus-5-5-medium': 'claude-opus-5-5',
});
const GEMINI_HISTORY_VERSION = 'antigravity-gemini-aliases-and-standard-v2';
const tier = rate => ({ short: { ...rate }, long: { ...rate } });
function globalStandard({ input, cacheRead, output, cacheWrite }, now) {
  // Google bills cache creation at the input rate before the write tariff starts.
  return { provider: 'google', standard: tier({ input, cacheRead, output,
    cacheWrite: now < CACHE_WRITE_START ? input : cacheWrite }),
  cacheWriteSchedule: { startsAt: CACHE_WRITE_START, before: input, after: cacheWrite },
  note: 'Google Global Standard 原价。输出含思考。2027-01-12 起采用单列写缓存价。不含缓存存储费。' };
}
function standardAt(model, timestamp) {
  const schedule = model.standardSchedule;
  if (!schedule || !Number.isFinite(timestamp)) return model.standard;
  return timestamp < schedule.startsAt ? schedule.before : schedule.after;
}
function rateAt(model, context, timestamp) {
  const standard = standardAt(model, timestamp);
  const rate = standard[context] || standard.short;
  const schedule = model.cacheWriteSchedule;
  if (!schedule || !Number.isFinite(timestamp)) return rate;
  return { ...rate, cacheWrite: timestamp < schedule.startsAt ? schedule.before : schedule.after };
}
function models(claude = {}, now = Date.now()) {
  const google = (input, cacheRead, output, extra = {}) => ({ provider: 'google',
    standard: tier({ input, cacheRead, output, cacheWrite: input }), ...extra });
  const pro = google(2, .2, 12, { contextThreshold: 200000 });
  pro.standard.long = { input: 4, cacheRead: .4, cacheWrite: 4, output: 18 };
  const flash = google(1.5, .15, 7.5);
  flash.standardSchedule = { startsAt: FLASH_INTRO_END, before: google(.75, .075, 3.75).standard, after: flash.standard };
  flash.standard = standardAt(flash, now);
  const result = {
    ...Object.fromEntries(GEMINI_STANDARD.map(entry => [entry.key, globalStandard(entry, now)])),
    // 50% promotional billing credits do not lower the model list equivalent.
    'gemini-4-carbon': google(4, .2, 20), 'gemini-4-argon': google(4, .2, 20),
    [FLASH_ID]: flash, 'gemini-3.7-flash': google(1.5, .15, 7.5),
    'gemini-3.1-pro-preview': pro, 'gemini-3.1-pro-preview-customtools': structuredClone(pro),
  };
  for (const [name, model] of Object.entries(claude)) {
    result[name] = structuredClone(model);
  }
  return result;
}
function mergeModels(existing, claude, now) {
  const defaults = models(claude, now);
  const savedFlash = existing?.[FLASH_ID];
  const flash = savedFlash?.standardSchedule ? savedFlash : defaults[FLASH_ID];
  const merged = { ...defaults, ...existing, [FLASH_ID]: { ...flash, standard: standardAt(flash, now) } };
  // A cached catalog can straddle the cache-write tariff change while offline.
  for (const { key } of GEMINI_STANDARD) {
    const model = merged[key];
    if (model.cacheWriteSchedule) merged[key] = { ...model, standard: tier(rateAt(model, 'short', now)) };
  }
  return merged;
}
function modelKey(raw, catalog) {
  const value = String(raw || 'unknown').toLowerCase();
  if (Object.hasOwn(GEMINI_ALIASES, value)) return GEMINI_ALIASES[value];
  if (Object.hasOwn(GEMINI_PRICING_ALIASES, value)) return GEMINI_PRICING_ALIASES[value];
  if (Object.hasOwn(CLAUDE_ALIASES, value)) return CLAUDE_ALIASES[value];
  // Hub records gemini-4-helium, while the public API and agy CLI omit the 4.
  if (/^gemini-(?:4-)?helium(?:-(?:low|medium|high|xhigh))?$/.test(value)) return 'gemini-helium';
  if (/^gemini-4-neon-(?:low|medium|high|xhigh)$/.test(value)) return 'gemini-4-neon';
  if (/^gemini-4-hydrogen-(?:tiered-)?(?:low|medium|high|xhigh)$/.test(value) || value === 'gemini-4-hydrogen-tiered') return 'gemini-4-hydrogen';
  const canonical = value.replace(/^(claude-(?:fable|opus|sonnet|haiku)-\d+)\.(\d+)$/, '$1-$2');
  return catalog?.[canonical] ? canonical : value;
}
function quotaModelFilter(group) {
  const id = model => String(model || '').trim().toLowerCase().split(/[/:]/).at(-1);
  const isGemini = model => id(model).startsWith('gemini-');
  switch (group?.toLowerCase()) {
    case 'gemini models': return isGemini;
    case 'claude and gpt models': return model => Boolean(id(model) && id(model) !== 'unknown' && !isGemini(model));
    case 'gemini 4 argon': return model => modelKey(id(model)) === 'gemini-4-argon';
    default: return null;
  }
}
function normalizeGeminiEvent(event) {
  if (event.source !== 'antigravity') return event;
  const id = String(event.model || '').toLowerCase();
  if (!id.startsWith('gemini-')) return event;
  return { ...event, model: GEMINI_ALIASES[id] || event.model,
    fast: false, fastKnown: true, serviceTier: 'standard', tierSource: 'user-confirmed' };
}
const plain = s => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
function parse(text, now = Date.now()) {
  // Read the first Gemini 4 table (Standard). Never accidentally select the
  // visually adjacent Priority or Batch table or non-global price rows.
  const document = String(text);
  const tables = [...document.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(m => m[1]);
  const table = tables.find(t => /Gemini\s*4\s*Hydrogen/i.test(plain(t)));
  const markdownTable = table ? '' : [...document.matchAll(/^(?:[^\r\n]*\|[^\r\n]*(?:\r?\n|$))+/gm)]
    .map(match => match[0]).find(block => /Gemini\s*4\s*Hydrogen/i.test(block)) || '';
  const rows = table ? [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(m => [...m[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c => plain(c[1])))
    : markdownTable.split(/\r?\n/).filter(l => l.includes('|')).map(l => l.split('|').map(plain).filter(Boolean));
  const money = v => { const m = String(v).match(/\$([\d.]+)/); return m ? Number(m[1]) : null; };
  const parsed = {};
  for (const entry of GEMINI_STANDARD) {
    const start = rows.findIndex(r => r[0] === entry.label && /Input/i.test(r[1]) && /^Global$/i.test(r[2]));
    if (start < 0) continue;
    const input = money(rows[start][3]), cacheRead = money(rows[start][4]);
    // Stop at the next model if Google omits this model's output row.
    let next;
    for (const row of rows.slice(start + 1, start + 4)) {
      if (/^Gemini\b/i.test(row[0])) break;
      if (/Text output/.test(row.join(' ')) && row.includes('Global')) { next = row; break; }
    }
    const global = next?.indexOf('Global'), output = global == null ? null : money(next[global + 1]);
    if (![input, output, cacheRead].every(v => Number.isFinite(v) && v > 0) || cacheRead > input) throw Error('Antigravity Google 标准原价暂不可读');
    const cacheWrite = money(rows[start][5]) ?? (now < CACHE_WRITE_START ? entry.cacheWrite : null);
    if (!Number.isFinite(cacheWrite) || cacheWrite <= 0) throw Error('Antigravity 写缓存价格未知');
    parsed[entry.key] = globalStandard({ input, output, cacheRead, cacheWrite }, now);
  }
  if (!parsed['gemini-4-hydrogen']) throw Error('Antigravity Google 原价格式变化，保留已有价格');
  return parsed;
}
module.exports = { URL, VERSION, GEMINI_HISTORY_VERSION, GEMINI_ALIASES, models, mergeModels, parse, modelKey, quotaModelFilter, normalizeGeminiEvent, rateAt };

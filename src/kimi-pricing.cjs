// USD / million tokens, checked against the Chinese AND English sites.
// Code quota multipliers are deliberately unrelated to these API equivalents.
const KIMI_PRICING_URL = 'https://platform.kimi.ai/docs/pricing/chat';
const KIMI_CN_PRICING_URL = 'https://www.kimi.com/membership/pricing?tab=api';
const KIMI_EN_PRICING_URL = 'https://www.kimi.ai/membership/pricing?tab=api';
const KIMI_MODELS_URL = 'https://www.kimi.ai/help/kimi-code/models';
const KIMI_CACHE_URL = 'https://platform.kimi.ai/docs/guide/kimi-k3-quickstart';
const KIMI_PRICING_VERSION = 'kimi-official-catalog-2026-12-02';
const ALIASES = { 'k3': 'kimi-k3', 'k3-256k': 'kimi-k3',
  'kimi-for-coding': 'kimi-k2.7-code',
  'kimi-for-coding-highspeed': 'kimi-k2.7-code-highspeed' };
const CODE_FALLBACK_MODELS = ['k3', 'k3-256k'];
const VERIFIED_RATES = {
  'kimi-k3': { input: 3, cacheRead: .3, output: 15, cacheWrite: 3, cacheWrite1h: 6 },
  'k3.1-pro': { input: 2, cacheRead: .2, output: 10, cacheWrite: 2, cacheWrite1h: null },
  'k3.1-pro-highspeed': { input: 4, cacheRead: .2, output: 20, cacheWrite: 4, cacheWrite1h: null },
  'kimi-k2.7-code': { input: .95, cacheRead: .19, output: 4, cacheWrite: null, cacheWrite1h: null },
  'kimi-k2.7-code-highspeed': { input: 1.9, cacheRead: .38, output: 8, cacheWrite: null, cacheWrite1h: null },
  'kimi-k2.6': { input: .95, cacheRead: .16, output: 4, cacheWrite: null, cacheWrite1h: null },
};

function kimiModels(rates = VERIFIED_RATES, sourceUrls = [KIMI_PRICING_URL, KIMI_CN_PRICING_URL, KIMI_MODELS_URL, KIMI_CACHE_URL]) {
  const entries = { ...rates };
  for (const [alias, model] of Object.entries(ALIASES)) if (rates[model]) entries[alias] = rates[model];
  return Object.fromEntries(Object.entries(entries).map(([key, rate]) => [key, {
    provider: 'moonshot', standard: { short: { ...rate } },
    sourceUrls, verifiedAt: '2026-10-24',
    ...(key.endsWith('-highspeed') ? { speedLabel: 'HighSpeed' } : {}),
    note: '官方 API 原价等值，非订阅实收；按精确型号匹配，不套用订阅额度倍率。写缓存需明确 TTL；未知费率或 Code 思考路由保持未计价。',
  }]));
}

function mergeKimiModels(previous = {}) {
  const models = { ...kimiModels(), ...previous };
  // Supplement missing rate components, preserving any previously fetched rates.
  for (const [key, model] of Object.entries(kimiModels())) if (previous[key]) {
    const old = previous[key].standard?.short || {}, base = model.standard.short;
    models[key] = { ...model, ...previous[key], standard: { ...previous[key].standard,
      short: { ...base, ...old, cacheWrite: old.cacheWrite ?? base.cacheWrite,
        cacheWrite1h: old.cacheWrite1h ?? base.cacheWrite1h } } };
  }
  return models;
}

function parseKimiK3Pricing(text) {
  const plain = String(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  // Match the explicitly labelled K3 API sentence, never a nearby model's prices.
  const m = plain.match(/select\s*[`"']?kimi-k3[`"']?\s*\.\s*Pricing is\s*\$\s*([\d.]+)\/MTok for cache-hit input,\s*\$\s*([\d.]+)\/MTok for cache-miss input,\s*and\s*\$\s*([\d.]+)\/MTok for output/i);
  if (!m) throw new Error('Kimi K3 官方原价格式变化，保留已有原价');
  const [cacheRead, input, output] = m.slice(1).map(Number);
  if (![cacheRead, input, output].every(v => Number.isFinite(v) && v > 0)) throw new Error('Kimi K3 官方原价无效');
  // Legacy launch text does not publish write prices: do not invent them.
  return kimiModels({ 'kimi-k3': { input, cacheRead, output, cacheWrite: null, cacheWrite1h: null } });
}

// Mintlify's Markdown and extracted HTML omit DocTable rows. They are present
// as literal data in the public HTML's MDX payload. Read literals; NEVER eval it.
function parseKimiPricingTable(text) {
  const source = String(text).replace(/_jsxs\(_Fragment,\{children:\[`\$`,`([\d.]+)`\]\}\)/g, (_m, n) => '`$' + n + '`');
  const rates = {};
  for (const m of source.matchAll(/\[`(kimi-[a-z0-9.-]+)`,`1M tokens`,([^\]\n]+)\]/g)) {
    const key = m[1];
    if (!Object.hasOwn(VERIFIED_RATES, key)) continue;
    const headerStart = source.lastIndexOf('columns:[', m.index);
    const headerEnd = source.indexOf('],rows:', headerStart);
    const headings = [...source.slice(headerStart, headerEnd).matchAll(/title:`([^`]+)`/g)].map(x => x[1]);
    const expected = key === 'kimi-k3'
      ? ['Model', 'Unit', 'Cache Write Price (TTL 5min)', 'Cache Write Price (TTL 1h)', 'Cached Input Price', 'Input Price', 'Output Price', 'Context Window']
      : ['Model', 'Unit', 'Input Price (Cache Hit)', 'Input Price (Cache Miss)', 'Output Price', 'Context Window'];
    if (JSON.stringify(headings) !== JSON.stringify(expected)) throw new Error('Kimi 官方价格表列含义变化');
    const cells = [...m[2].matchAll(/`([^`]+)`/g)].map(x => x[1]);
    const count = key === 'kimi-k3' ? 6 : 4;
    if (cells.length !== count || !cells.at(-1).endsWith(' tokens')) continue;
    const values = cells.slice(0, -1).map(v => /^\$\d+(?:\.\d+)?$/.test(v) ? Number(v.slice(1)) : NaN);
    if (!values.every(n => Number.isFinite(n) && n > 0)) continue;
    const [cacheWrite, cacheWrite1h, cacheRead, input, output] = key === 'kimi-k3' ? values : [null, null, ...values];
    const next = { cacheWrite, cacheWrite1h, cacheRead, input, output };
    if (rates[key] && JSON.stringify(rates[key]) !== JSON.stringify(next)) throw new Error('Kimi 官方表格存在冲突价格');
    rates[key] = next;
  }
  if (!rates['kimi-k3'] || !rates['kimi-k2.7-code'] || !rates['kimi-k2.7-code-highspeed'] || !rates['kimi-k2.6'])
    throw new Error('Kimi 官方价格表不完整，保留已有价格');
  return kimiModels(rates, [KIMI_PRICING_URL, KIMI_MODELS_URL, KIMI_CACHE_URL]);
}

function parseKimiMembershipPricing(text, sourceUrl = KIMI_CN_PRICING_URL) {
  const names = { 'K3.1 Pro': 'k3.1-pro', 'K3.1 Pro Highspeed': 'k3.1-pro-highspeed', 'K3': 'kimi-k3' };
  const rates = {};
  const re = /name:`(K3\.1 Pro(?: Highspeed)?|K3)`,prices:\{input:\{value:`\$([\d.]+)`\},output:\{value:`\$([\d.]+)`\},cacheHit:\{value:`\$([\d.]+)`\},cacheWrite:\{value:`\$([\d.]+)`\}\}/g;
  for (const m of String(text).matchAll(re)) {
    const [input, output, cacheRead, cacheWrite] = m.slice(2).map(Number);
    if (![input, output, cacheRead, cacheWrite].every(n => Number.isFinite(n) && n > 0)) continue;
    const key = names[m[1]];
    rates[key] = { input, output, cacheRead, cacheWrite, cacheWrite1h: null };
  }
  if (!rates['k3.1-pro'] || !rates['k3.1-pro-highspeed']) throw new Error('Kimi 中文官网未解析到完整 K3.1 价格');
  return kimiModels(rates, [KIMI_CN_PRICING_URL, sourceUrl]);
}

function officialAsset(raw, base) {
  const url = new URL(raw, base);
  if (!['statics.moonshot.cn', 'statics.kimi.ai'].includes(url.hostname)
    || url.protocol !== 'https:' || !/^\/kimi-web-seo\/assets\/[\w-]+\.js$/.test(url.pathname))
    throw new Error('Kimi 价目资源地址未知');
  return url.href;
}

async function fetchKimiPricing(fetchText) {
  const table = async () => parseKimiPricingTable(await fetchText(KIMI_PRICING_URL));
  const membership = async () => {
    const html = await fetchText(KIMI_CN_PRICING_URL);
    const urls = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map(m => officialAsset(m[1], KIMI_CN_PRICING_URL)).slice(0, 4);
    const scripts = await Promise.all(urls.map(url => fetchText(url)));
    for (let i = 0; i < scripts.length; i++) {
      const m = scripts[i].match(/path:`\/membership\/pricing`,[\s\S]{0,160}?import\(`(\.\/[\w-]+\.js)`\)/);
      if (m) {
        const asset = officialAsset(m[1], urls[i]);
        return parseKimiMembershipPricing(await fetchText(asset), asset);
      }
    }
    throw new Error('Kimi 中文官网价目入口格式变化');
  };
  const results = await Promise.allSettled([table(), membership()]);
  const models = {}, warnings = [];
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') { warnings.push(index ? 'K3.1 中文官网原价更新失败' : 'Kimi 官方原价表更新失败'); continue; }
    for (const [key, model] of Object.entries(result.value)) {
      const oldRate = models[key]?.standard?.short;
      models[key] = model;
      if (oldRate?.cacheWrite1h != null && model.standard.short.cacheWrite1h == null)
        model.standard.short.cacheWrite1h = oldRate.cacheWrite1h;
    }
  }
  if (!Object.keys(models).length) throw new Error('Kimi 官方原价更新失败');
  return { models, warnings };
}

function priceKimiEvent(event, snapshot, fallbackSnapshot) {
  const unavailable = {
    equivalentCostCents: null, equivalentCostLowCents: null, equivalentCostHighCents: null,
    quotaEquivalentCostCents: null, quotaEquivalentCostLowCents: null, quotaEquivalentCostHighCents: null,
    inputCostCents: null, cacheReadCostCents: null, cacheWriteCostCents: null,
    cacheCostCents: null, outputCostCents: null,
    pricingSnapshotId: snapshot?.id || null, pricingStatus: 'unavailable',
  };
  const key = String(event.model || '').toLowerCase();
  if (!Object.hasOwn(VERIFIED_RATES, key) && !Object.hasOwn(ALIASES, key)) return unavailable;
  // Code K3 can route to K2.8 with thinking disabled. K3.1 Pro instead rejects
  // those requests, so a completed K3.1 Pro call can be priced without an effort label.
  const isK31 = key.startsWith('k3.1-');
  const needsThinkingEvidence = CODE_FALLBACK_MODELS.includes(key) || (isK31 && event.effort != null);
  if (needsThinkingEvidence && !['low', 'high', 'max'].includes(event.effort)) return unavailable;
  if (event.fast === true && !key.endsWith('-highspeed')) return unavailable;
  for (const selected of [snapshot, fallbackSnapshot]) {
    const rate = selected?.modelsBySource?.kimi?.[key]?.standard?.short;
    if (!rate) continue;
    const write = Number(event.cacheWrite ?? 0), write1h = Number(event.cacheWrite1h ?? 0);
    // A total cache-write count alone does not identify which TTL was used.
    if (write > 0 && (event.cacheWrite1h == null || write1h < 0 || write1h > write || !Number.isFinite(write1h))) continue;
    if (write1h > 0 && rate.cacheWrite1h == null) continue;
    const parts = {};
    let complete = true;
    for (const [token, cost] of [['input', 'inputCostCents'], ['cacheRead', 'cacheReadCostCents'],
      ['cacheWrite', 'cacheWriteCostCents'], ['output', 'outputCostCents']]) {
      const count = Number(event[token] ?? 0);
      if (!Number.isFinite(count) || count < 0 || (count > 0 && (rate[token] == null || !Number.isFinite(rate[token]) || rate[token] < 0))) { complete = false; break; }
      parts[cost] = count === 0 ? 0 : count * rate[token] * 100 / 1_000_000;
    }
    if (!complete) continue;
    if (write1h > 0) parts.cacheWriteCostCents = ((write - write1h) * rate.cacheWrite + write1h * rate.cacheWrite1h) * 100 / 1_000_000;
    parts.cacheCostCents = parts.cacheReadCostCents + parts.cacheWriteCostCents;
    const total = parts.inputCostCents + parts.cacheCostCents + parts.outputCostCents;
    return { ...unavailable, ...parts, equivalentCostCents: total,
      equivalentCostLowCents: total, equivalentCostHighCents: total,
      pricingSnapshotId: selected?.id || null, pricingStatus: isK31 ? 'official-k31-api-equivalent'
        : key.includes('k2.') || key === 'kimi-for-coding' || key === 'kimi-for-coding-highspeed' ? 'official-k2-api-equivalent' : 'official-k3-api-equivalent' };
  }
  return unavailable;
}

module.exports = { KIMI_PRICING_URL, KIMI_CN_PRICING_URL, KIMI_EN_PRICING_URL, KIMI_MODELS_URL, KIMI_CACHE_URL, KIMI_PRICING_VERSION,
  kimiModels, mergeKimiModels, parseKimiK3Pricing, parseKimiPricingTable, parseKimiMembershipPricing, fetchKimiPricing, priceKimiEvent };

const VERSION = "codex-hypothesis-2026-09-27-v2";
const GPT61_VERSION = "codex-gpt61-sol-hypothesis-2026-10-04-v1";
const GPT61_TERRA_VERSION = "codex-gpt61-terra-2p8-7-hypothesis-2026-11-01-v2";
const GPT62_VERSION = "codex-gpt62-1p4-2p8-hypothesis-2026-11-20-v1";
const GPT62_MODELS = Object.freeze(["gpt-6.2-astra", "gpt-6.2-sol"]);
const ASTRA_ALIAS_START = Date.parse("2026-11-18T00:00:00+08:00");
const ASTRA_ALIAS_END = Date.parse("2026-11-20T00:00:00+08:00");
const NOTE = "用户指定等效价格（美元/百万 tokens，输入/缓存命中/输出）：GPT-6 Astra 15/1.5/75、Sol 3/0.3/15、Luna 0.25/0.025/1.25；GPT-6.1 Sol 4/0.2/20（官方 Standard API 2×），Fast 10/0.5/50（官方 Standard API 5×）；GPT-6.1 Terra 按官方 Standard API 的普通 2.8×、Fast 7×（用户假设），分别为 2.8/0.14/14 与 7/0.35/35；GPT-6.2 Astra 11.2/0.56/56、Sol 2.8/0.14/14，普通为 Standard API 1.4×，Fast 为 2.8×；GPT-5.6 Sol 4.4/0.44/22、Terra 3.5/0.35/21、Luna 0.35/0.035/2.1。Fast 相对普通：6.2 Astra/Sol、5.6 Terra/Luna 为 2×，其余上述模型为 2.5×；未知按普通。缓存写入沿用输入价1.25×；6.1 Sol/Terra、6.2 Astra/Sol 超过272K输入应用长上下文比例。自动审批每完整 turn $0.01。升级后周额度：Pro 10×（原 Pro Lite / Pro 5×）$1000、Pro 20× $2000、Pro 50× $5000。Plus 每周 $100。非官方账单。";
// Weekly allowances are cents, before the 2026-10-30 upgrade. Pro 10× and Pro 50× double afterward; Pro 20× does not.
const PRO_QUOTA_DOUBLED_AT = Date.parse("2026-10-30T00:00:00+08:00");
const PLAN_ALIASES = {
  plus: "plus",
  pro100: "pro10x", pro10x: "pro10x", pro5x: "pro10x", prolite: "pro10x",
  pro200: "pro20x", pro20x: "pro20x", pro: "pro20x",
  pro500: "pro50x", pro50x: "pro50x",
};
const WEEKLY_CENTS = { plus: 10000, pro10x: 50000, pro20x: 200000, pro50x: 250000 };
const DOUBLED_PLANS = new Set(["pro10x", "pro50x"]);
const PLAN_NAMES = { plus: "Plus", pro10x: "Pro 10×", pro20x: "Pro 20×", pro50x: "Pro 50×" };

function canonicalCodexPlan(plan) {
  const key = String(plan || "").trim().toLowerCase().replace(/[\s_-]/g, "");
  return PLAN_ALIASES[key] || key;
}

function planName(plan) {
  const key = canonicalCodexPlan(plan);
  if (!key) return "Codex";
  return PLAN_NAMES[key] || key[0].toUpperCase() + key.slice(1);
}
const GPT61_SOL_RATE = { input: 4, cacheRead: .2, cacheWrite: 5, output: 20 };
const RATES = {
  "gpt-5.6-sol": { input: 4.4, cacheRead: .44, cacheWrite: 5.5, output: 22 },
  "gpt-5.6-luna": { input: .35, cacheRead: .035, cacheWrite: .4375, output: 2.1 },
  "gpt-5.6-terra": { input: 3.5, cacheRead: .35, cacheWrite: 4.375, output: 21 },
  "gpt-6-astra": { input: 15, cacheRead: 1.5, cacheWrite: 18.75, output: 75 },
  "gpt-6-sol": { input: 3, cacheRead: .3, cacheWrite: 3.75, output: 15 },
  "gpt-6.1-sol": GPT61_SOL_RATE,
  "gpt-6.1-terra": { input: 2.8, cacheRead: .14, cacheWrite: 3.5, output: 14 },
  "gpt-6.2-astra": { input: 11.2, cacheRead: .56, cacheWrite: 14, output: 56 },
  "gpt-6.2-sol": { input: 2.8, cacheRead: .14, cacheWrite: 3.5, output: 14 },
  "gpt-6-luna": { input: .25, cacheRead: .025, cacheWrite: .3125, output: 1.25 },
};
function modelForEvent(raw, timestamp) {
  if (!(timestamp >= ASTRA_ALIAS_START && timestamp < ASTRA_ALIAS_END)) return raw;
  return String(raw || "unknown").replace(
    /^(?:gpt-)?6-astra(?=(?:-(?:minimal|low|medium|high|xhigh|max|ultra))?(?:-fast)?$)/i, "gpt-6.2-astra",
  );
}
function pricingVersion(key) {
  if (GPT62_MODELS.includes(key)) return GPT62_VERSION;
  if (key === "gpt-6.1-terra") return GPT61_TERRA_VERSION;
  if (key === "gpt-6.1-sol") return GPT61_VERSION;
  return Object.hasOwn(RATES, key) ? VERSION : "official-standard-rate-credit-multiplier";
}
function fastMultiplier(key) {
  return GPT62_MODELS.includes(key) || key === "gpt-5.6-terra" || key === "gpt-5.6-luna" ? 2 : 2.5;
}
function model(key) {
  const rate = RATES[key];
  if (!rate) return null;
  const fast = Object.fromEntries(Object.entries(rate).map(([k,v]) => [k,v*fastMultiplier(key)]));
  if (GPT62_MODELS.includes(key) || key === "gpt-6.1-sol" || key === "gpt-6.1-terra") {
    const long = r => ({ input: r.input * 2, cacheRead: r.cacheRead * 2,
      cacheWrite: r.cacheWrite * 2, output: r.output * 1.5 });
    return { provider: "openai", standard: { short: rate, long: long(rate) },
      fast: { short: fast, long: long(fast) } };
  }
  return { provider: "openai", standard: { short: rate, long: rate }, fast: { short: fast, long: fast } };
}
function catalog(snapshot) {
  return { ...snapshot, note: `${NOTE} Cursor 仍使用官方价目表。`,
    modelsBySource: { ...snapshot?.modelsBySource, codex: {
      ...snapshot?.modelsBySource?.codex, ...Object.fromEntries(Object.keys(RATES).map(k=>[k,model(k)])),
    } } };
}
function capacity(plan, minutes, at = Date.now()) {
  if (minutes !== 10080) return null;
  const key = canonicalCodexPlan(plan);
  const base = WEEKLY_CENTS[key];
  if (base == null) return null;
  return DOUBLED_PLANS.has(key) && Number(at) > PRO_QUOTA_DOUBLED_AT ? base * 2 : base;
}
function dollarQuota(total, used) {
  if (!(total > 0) || !Number.isFinite(used)) return null;
  used=Math.max(0,used);
  return {usedCents:used,inferredTotalCents:total,inferredTotalLowCents:total,inferredTotalHighCents:total,
    inferredRemainingCents:Math.max(0,total-used),packageTotalCents:total,packageTotalSource:"configured-dollar-capacity",
    percentUsed:used/total*100,percentRemaining:Math.max(0,100-used/total*100),estimateStatus:"local-dollar-usage"};
}
function cursorCapacity(plan) {
  const name=String(plan||"").toLowerCase().replace(/[\s_-]/g,"");
  return ({pro:45000,"pro+":120000,proplus:120000,ultra:300000})[name] ?? null;
}
function quota(window, plan, localCost) {
  const reset = Number(window?.resetsAt);
  const total = capacity(plan, window?.windowMinutes, Number.isFinite(reset) ? reset : Date.now());
  if (total == null || window.expired) return null;
  return { ...dollarQuota(total,localCost),
    localEstimatedCostCents: localCost,
    accountingVersion: VERSION };
}
module.exports = { VERSION, GPT61_VERSION, GPT61_TERRA_VERSION, GPT62_VERSION, GPT62_MODELS, NOTE, RATES,
  PRO_QUOTA_DOUBLED_AT, canonicalCodexPlan, planName, modelForEvent, pricingVersion, fastMultiplier, model,
  catalog, capacity, quota, dollarQuota, cursorCapacity };

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OfficialQuota = factory();
})(globalThis, function () {
  function number(value) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
    const result = Number(value);
    return Number.isFinite(result) && result >= 0 ? result : null;
  }

  function remaining(pool, now = Date.now()) {
    if (!pool || pool.expired || pool.inactive || pool.notStarted || (pool.resetsAt != null && pool.resetsAt <= now)) return null;
    const officialUsed = number(pool.officialUsedPercent ?? pool.officialPercentUsed);
    if (officialUsed != null) return Math.max(0, 100 - officialUsed);
    // A producer with a separate official field may also carry older local estimates.
    if ("officialUsedPercent" in pool || "officialPercentUsed" in pool || pool.quotaEstimate?.estimateStatus === "local-dollar-usage") return null;
    const left = number(pool.percentRemaining);
    if (left != null) return Math.min(100, left);
    const used = number(pool.usedPercent ?? pool.percentUsed);
    return used == null ? null : Math.max(0, 100 - used);
  }

  function dollarQuota(pool) {
    const included = pool?.includedCents;
    return { limit: number(included?.limit), remaining: number(included?.remaining) };
  }

  function planLabel(name) {
    return String(name ?? "").trim().toLowerCase()
      .replace(/^(?:cursor|codex|chatgpt|claude(?: code)?|devin|antigravity|google ai|kimi(?: code)?|zcode)(?=\s|[（(])/, "")
      .replace(/[()（）]/g, " ").replace(/[\s_-]+/g, " ").trim();
  }

  function isFreePlan(name, source) {
    const plan = planLabel(name);
    return /^(?:free(?: (?:plan|tier))?|免费(?:版|套餐)?)$/.test(plan)
      || (source === "cursor" && /^hobby(?: plan)?$/.test(plan));
  }

  function isFreeOrInactivePlan(name, source) {
    return isFreePlan(name, source)
      || /^(?:no (?:active |paid )?(?:plan|subscription)|none|unsubscribed|(?:plan |subscription )?expired|(?:无|暂无)(?:有效)?套餐|未订阅|未开通(?:套餐|订阅)?|(?:套餐|订阅)已过期)$/.test(planLabel(name));
  }

  return { remaining, dollarQuota, isFreePlan, isFreeOrInactivePlan };
});

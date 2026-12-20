"use strict";

const WEEK_MINUTES = 10080;
const BAR_WIDTH = 10;

function finitePercent(value) {
  if (value == null || value === "" || value === "-") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function percentPrecision(value) {
  const number = finitePercent(value);
  if (number == null) return -1;
  if (typeof value === "string" && /e/i.test(value) === false && value.includes(".")) {
    return value.split(".")[1].replace(/0+$/, "").length;
  }
  const text = String(number);
  if (/e/i.test(text)) {
    const [coefficient, exponent] = text.toLowerCase().split("e");
    return Math.max(0, (coefficient.split(".")[1] || "").length - Number(exponent));
  }
  return (text.split(".")[1] || "").length;
}

function pickUsagePercent(...candidates) {
  const scored = candidates
    .map((value) => ({ value: finitePercent(value), precision: percentPrecision(value) }))
    .filter((item) => item.value != null);
  if (!scored.length) return null;
  scored.sort((left, right) => right.precision - left.precision);
  return scored[0].value;
}

function timestamp(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  const result = Number.isFinite(n) ? n : Date.parse(value);
  return Number.isFinite(result) && result > 0 ? result : null;
}

function isMergedPlan(plan) {
  return plan?.isMerged === true || plan?.planInfo?.includedUsagePeriod === "INCLUDED_USAGE_PERIOD_WEEKLY";
}

function quotaFromStatus(status) {
  if (!status || (status.availability && status.availability !== "available")
    || (status.weeklyIncludedStatus && status.weeklyIncludedStatus.status !== "metered")) return null;
  const week = status.weeklyIncludedUsage;
  const used = finitePercent(week?.usedCents);
  const budget = finitePercent(week?.budgetCents);
  const startsAt = timestamp(week?.periodStart);
  const resetsAt = timestamp(week?.resetsAt);
  if (used == null || !(budget > 0) || startsAt == null || resetsAt == null || resetsAt <= startsAt) return null;
  return { usedPercent: used / budget * 100, startsAt, resetsAt, windowMinutes: WEEK_MINUTES };
}

function remainingPercent(used) {
  if (used == null) return null;
  return Math.round(Math.max(0, 100 - used) * 100) / 100;
}

function progressBar(remaining) {
  const clamped = Math.max(0, Math.min(100, remaining));
  let filled = Math.round(clamped / 100 * BAR_WIDTH);
  if (clamped > 0 && filled === 0) filled = 1;
  if (clamped >= 100) filled = BAR_WIDTH;
  return `[${"█".repeat(filled)}${"░".repeat(BAR_WIDTH - filled)}]`;
}

function makePool({ id, label, hint, used, unlimited, resetsAt, sampledAt }) {
  const percent = finitePercent(used);
  return {
    id,
    label,
    hint,
    used: percent,
    remaining: percent == null ? null : remainingPercent(percent),
    unlimited: Boolean(unlimited) && percent == null,
    resetsAt: resetsAt ?? null,
    sampledAt,
  };
}

function interpretQuota({ plan, summary, period, status }, now = Date.now()) {
  if (!plan?.planInfo) throw new Error("Cursor 套餐返回格式无效");
  const merged = isMergedPlan(plan);
  const planUsage = period?.planUsage || {};
  const individual = summary?.individualUsage?.plan || {};
  const unlimited = summary?.isUnlimited === true;
  if (merged) {
    const official = quotaFromStatus(status);
    const used = official?.usedPercent ?? finitePercent(planUsage.autoPercentUsed);
    if (used == null && !unlimited) throw new Error("Cursor 共享周额度暂不可用");
    const resetsAt = official?.resetsAt ?? timestamp(plan.planInfo.includedUsageResetsAt);
    return {
      kind: "x-subscription",
      pools: [makePool({
        id: "first", label: "一方", hint: "X 自家模型池",
        used, unlimited, resetsAt, sampledAt: now,
      })],
    };
  }
  if (!summary && !period) throw new Error("Cursor 额度查询失败");
  const resetsAt = timestamp(plan.planInfo.billingCycleEnd || summary?.billingCycleEnd || period?.billingCycleEnd);
  return {
    kind: "legacy",
    pools: [
      makePool({
        id: "first", label: "一方", hint: "Cursor 一方模型",
        used: pickUsagePercent(individual.autoPercentUsed, planUsage.autoPercentUsed),
        unlimited, resetsAt, sampledAt: now,
      }),
      makePool({
        id: "third", label: "三方", hint: "Cursor 三方模型",
        used: pickUsagePercent(individual.apiPercentUsed, planUsage.apiPercentUsed),
        unlimited, resetsAt, sampledAt: now,
      }),
    ],
  };
}

const USAGE_SUMMARY = "https://cursor.com/api/usage-summary";
const PERIOD_USAGE = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage";
const PLAN_INFO = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo";
const USAGE_STATUS = "https://cursor.com/api/dashboard/v2/usage-status?scope=user";

async function collectQuota(auth, fetcher, now = Date.now()) {
  const [summaryResult, periodResult, planResult] = await Promise.allSettled([
    fetcher(auth, "GET", USAGE_SUMMARY),
    fetcher(auth, "POST", PERIOD_USAGE, {}),
    fetcher(auth, "POST", PLAN_INFO, {}),
  ]);
  if (planResult.status !== "fulfilled") throw new Error("Cursor 套餐查询失败");
  const plan = planResult.value;
  const summary = summaryResult.status === "fulfilled" ? summaryResult.value : null;
  const period = periodResult.status === "fulfilled" ? periodResult.value : null;
  let status = null;
  if (isMergedPlan(plan)) {
    try { status = await fetcher(auth, "GET", USAGE_STATUS); }
    catch { /* The IDE percent remains a fallback when the weekly ledger is down. */ }
  }
  return interpretQuota({ plan, summary, period, status }, now);
}

function formatPool(pool) {
  if (!pool) return "额度 未知";
  if (pool.unlimited) return `${pool.label} 无限`;
  if (pool.remaining == null) return `${pool.label} 未知`;
  return `${pool.label} ${pool.remaining.toFixed(2)}% ${progressBar(pool.remaining)}`;
}

function formatClock(value) {
  if (value == null) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function describePool(pool, { stale = false, digits = 2 } = {}) {
  if (!pool) return "剩余额度未知";
  const places = digits === 4 ? 4 : 2;
  const lines = [pool.hint];
  if (pool.unlimited) lines.push("套餐未返回计量百分比");
  else if (pool.remaining == null) lines.push("服务端没有返回可用百分比");
  else {
    lines.push(`剩余 ${pool.remaining.toFixed(places)}%`);
    if (pool.used != null) lines.push(`已用 ${Number(pool.used).toFixed(places)}%`);
    lines.push("进度条表示剩余比例");
  }
  const resets = formatClock(pool.resetsAt);
  const sampled = formatClock(pool.sampledAt);
  if (resets) lines.push(`重置 ${resets}`);
  if (sampled) lines.push(`采样 ${sampled}`);
  if (stale) lines.push("最近一次刷新失败，仍显示上次成功结果");
  lines.push("点击刷新");
  return lines.join("\n");
}

module.exports = {
  BAR_WIDTH,
  collectQuota,
  describePool,
  finitePercent,
  formatPool,
  interpretQuota,
  isMergedPlan,
  pickUsagePercent,
  progressBar,
  quotaFromStatus,
  remainingPercent,
};

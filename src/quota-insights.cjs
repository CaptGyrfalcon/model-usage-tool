const { remaining: officialRemaining } = require("./renderer/official-quota.js");
const MIN_FORECAST_WINDOW_MS = 5 * 60_000;

function finite(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clampPercent(value) {
  const number = finite(value);
  return number == null ? null : Math.min(100, Math.max(0, number));
}

function forecastQuota({ usedPercent, startAt, resetsAt }, now = Date.now()) {
  const used = clampPercent(usedPercent);
  const start = finite(startAt);
  const reset = finite(resetsAt);
  if (used == null || start == null || reset == null || reset <= now) return { status: "unknown", exhaustionAt: null };
  const elapsed = now - start;
  if (used < 0.5 || elapsed < MIN_FORECAST_WINDOW_MS) return { status: "unknown", exhaustionAt: null };
  if (used >= 100) return { status: "exhaust", exhaustionAt: now };
  const exhaustionAt = now + elapsed * (100 - used) / used;
  return exhaustionAt < reset
    ? { status: "exhaust", exhaustionAt: Math.round(exhaustionAt) }
    : { status: "safe", exhaustionAt: Math.round(exhaustionAt) };
}

function codexWindows(codex) {
  const windows = Array.isArray(codex?.quota?.windows) && codex.quota.windows.length
    ? codex.quota.windows
    : [codex?.quota?.primary, codex?.quota?.secondary].filter(Boolean);
  return windows.slice().sort((a, b) => (finite(a.windowMinutes) || Infinity) - (finite(b.windowMinutes) || Infinity));
}

function codexLabel(window, index, total) {
  const minutes = finite(window?.windowMinutes);
  if (minutes != null && minutes <= 360) return "Codex 5 小时";
  if (minutes != null && minutes >= 6 * 24 * 60) return "Codex 每周";
  if (window?.name) return `Codex ${window.name}`;
  return total > 1 ? `Codex 窗口 ${index + 1}` : "Codex";
}

function buildQuotaInsights(data, now = Date.now()) {
  if (!data) return [];
  const insights = [];
  const cursorPools = [
    { id: "cursor-models", label: data.cursorModels?.windowMinutes === 10080 ? "X 共享周额度" : "Cursor 模型池", pool: data.cursorModels },
    { id: "cursor-api", label: "Cursor API 池", pool: data.otherModels },
  ].filter((item) => item.pool);
  const cursorResetsAt = finite(data.billingCycleEnd);
  const cursorStartAt = finite(data.billingCycleStart);
  cursorPools.forEach(({ id, label, pool }) => {
    const shared = data.subscriptionKind === "x-subscription";
    const resetsAt = finite(pool.resetsAt) ?? (shared ? null : cursorResetsAt);
    const startAt = finite(pool.startsAt) ?? (shared ? null : cursorStartAt);
    const remainingPercent = officialRemaining({ ...pool, resetsAt }, now);
    const usedPercent = remainingPercent == null ? null : 100 - remainingPercent;
    insights.push({
      id,
      label,
      usedPercent,
      remainingPercent,
      resetsAt,
      forecast: forecastQuota({ usedPercent, startAt, resetsAt }, now),
    });
  });

  const windows = codexWindows(data.codex);
  windows.forEach((window, index) => {
    const windowMinutes = finite(window.windowMinutes);
    const resetsAt = finite(window.resetsAt);
    const remainingPercent = officialRemaining(window, now);
    const usedPercent = remainingPercent == null ? null : 100 - remainingPercent;
    insights.push({
      id: windowMinutes != null ? `codex-${windowMinutes}` : `codex-${window.slot || index}`,
      label: codexLabel(window, index, windows.length),
      usedPercent,
      remainingPercent,
      resetsAt,
      forecast: forecastQuota({
        usedPercent,
        startAt: resetsAt != null && windowMinutes != null ? resetsAt - windowMinutes * 60_000 : null,
        resetsAt,
      }, now),
    });
  });
  if (data.codex && data.codex.quota?.shortLimit !== "absent" && !insights.some((item) => item.id === "codex-300")) {
    insights.push({
      id: "codex-300",
      label: "Codex 5 小时",
      usedPercent: null,
      remainingPercent: null,
      resetsAt: null,
      forecast: { status: "unknown", exhaustionAt: null },
      pending: true,
    });
  }
  if (data.codex && !insights.some((item) => item.id === "codex-10080")) {
    insights.push({
      id: "codex-10080",
      label: "Codex 每周",
      usedPercent: null,
      remainingPercent: null,
      resetsAt: null,
      forecast: { status: "unknown", exhaustionAt: null },
      pending: true,
    });
  }
  for (const window of data.claude?.quota?.windows || []) {
    const windowMinutes = finite(window.windowMinutes);
    const resetsAt = finite(window.resetsAt);
    const remainingPercent = officialRemaining(window, now);
    const usedPercent = remainingPercent == null ? null : 100 - remainingPercent;
    insights.push({
      id: `claude-${windowMinutes}`,
      label: windowMinutes <= 360 ? "Claude 5 小时" : "Claude 每周",
      usedPercent,
      remainingPercent,
      resetsAt,
      resetEstimated: true,
      forecast: forecastQuota({ usedPercent, startAt: finite(window.startsAt), resetsAt }, now),
    });
  }
  for (const window of data.devin?.quota?.windows || []) {
    if (window.expired) continue;
    insights.push({ id: `devin-${window.windowMinutes}`, label: `Devin ${window.name}`,
      usedPercent: window.usedPercent, remainingPercent: window.percentRemaining, resetsAt: window.resetsAt,
      startEstimated: true, forecast: data.devin.subscription?.cached
        ? { status: "unknown", exhaustionAt: null }
        : forecastQuota({ usedPercent: window.usedPercent, startAt: window.startsAt, resetsAt: window.resetsAt }, now) });
  }
  for (const window of data.kimi?.quota?.windows || []) {
    if (window.expired) continue;
    insights.push({ id: window.id, label: `Kimi Code ${window.name}`,
      usedPercent: window.usedPercent, remainingPercent: window.percentRemaining, resetsAt: window.resetsAt,
      startEstimated: true, forecast: data.kimi.subscription?.cached
        ? { status: "unknown", exhaustionAt: null }
        : forecastQuota({ usedPercent: window.usedPercent, startAt: window.startsAt, resetsAt: window.resetsAt }, now) });
  }
  for (const window of data.zcode?.quota?.windows || []) {
    if (window.expired || window.notStarted || window.inactive) continue;
    insights.push({ id: window.id, label: `ZCode ${window.name}`,
      usedPercent: window.usedPercent, remainingPercent: window.percentRemaining, resetsAt: window.resetsAt,
      startEstimated: false, forecast: data.zcode.subscription?.cached || window.cached || window.kind === 'token-bucket'
        ? { status: "unknown", exhaustionAt: null }
        : forecastQuota({ usedPercent: window.usedPercent, startAt: window.startsAt, resetsAt: window.resetsAt }, now) });
  }
  for (const w of data.antigravity?.quota?.windows || []) {
    if (w.expired || w.inactive) continue;
    insights.push({ id: w.id, label: `Antigravity ${w.name}`, usedPercent: w.usedPercent,
      remainingPercent: w.percentRemaining, resetsAt: w.resetsAt,
      forecast: { status: 'unknown', exhaustionAt: null } });
  }
  insights.sort((a, b) => {
    const order = { "cursor-models": 0, "cursor-api": 1, cursor: 1, "codex-300": 2, "codex-10080": 3, "claude-300": 4, "claude-10080": 5 };
    return (order[a.id] ?? 10) - (order[b.id] ?? 10);
  });
  return insights;
}

function alertLevel(remainingPercent, warningThreshold = 20) {
  const remaining = clampPercent(remainingPercent);
  const warning = Math.min(90, Math.max(1, finite(warningThreshold) ?? 20));
  if (remaining == null || remaining > warning) return null;
  return remaining <= Math.min(10, warning / 2) ? "critical" : "warning";
}

module.exports = {
  alertLevel,
  buildQuotaInsights,
  codexWindows,
  forecastQuota,
};

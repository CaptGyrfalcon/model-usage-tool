const $ = (id) => document.getElementById(id);

let snapshot = { ok: false, loading: true, data: null };
let snapshotPushed = false;
let windowState = { fullscreen: false };
let modelUsage = null;
let modelUsageRequest = 0;
let quotaTimeline = null;
let quotaTimelineRequest = 0;
let eventPage = null;
let eventPageRequest = 0;
let pricingCatalog = null;
let pricingCatalogRequest = 0;
let eventQueryDraft = "";
let eventSearchTimer = null;
let selectedCycleKey = null;
let selectedPricingId = null;
let renderFrame = null;
let chartTooltipContext = { series: [], metric: "total" };
let customTrendUsage = null;
let customTrendKey = null;
let customTrendError = "";
let customTrendRequest = 0;
let customTrendLoading = false;
let customTrendFormKey = null;
let trendChartScroll = { key: null, left: 0 };
let chartHoveredIndex = -1;
let chartTooltipFrame = null;
let chartTooltipVisible = false;
let chartTooltipPosition = { x: 0, y: 0, targetX: 0, targetY: 0 };
let smartPanelOpen = false;
const systemMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let liquidCanvases = [];
let previousPanelFocus = null;
function reducedMotion() { return window.WidgetMotion.reduced(settings.motionPreference, systemMotion.matches); }
const fullscreenMorph = window.FullscreenMorph.create(document);
let fullscreenRequestInFlight = false;
function stopLiquidAnimation() {
  if (liquidState.raf !== null) cancelAnimationFrame(liquidState.raf);
  liquidState.raf = null;
  liquidState.lastFrame = 0;
  liquidState.lastMotion = null;
}
const LIQUID_NODES = 25;
const liquidState = {
  configs: [],
  levels: new Map(),
  wave: Array(LIQUID_NODES).fill(0),
  velocity: Array(LIQUID_NODES).fill(0),
  particles: [],
  lastFrame: 0,
  lastMotion: null,
  raf: null,
};
let liquidPoolBaseline = new Map();
let pendingLiquidEffects = new Map();
let lastLiquidSnapshotAt = null;
let settings = {
  opacity: 0.96,
  compact: false,
  orbMode: false,
  orbPool: "cursor-models",
  orbDisplayMode: "quota",
  orbPoolShape: "sphere",
  orbPoolCombined: false,
  intervalMs: 30_000,
  activeTab: "overview",
  modelRange: "month1",
  modelPrecision: "coarse",
  modelView: "list",
  modelMetric: "total",
  trendRange: "day",
  trendCustomCount: 1,
  trendCustomUnit: "day",
  trendMetric: "total",
  trendBreakdown: false,
  trendSpeedBreakdown: false,
  trendModelBreakdown: false,
  dataSource: "all",
  quotaLevelPool: "cursor-models",
  balanceRange: "day",
  eventSource: "all",
  pricingSource: "all",
  smartDock: false, // WIP: 智能贴边有严重 bug，入口已关闭。
  privacyMode: false,
  motionPreference: "system",
  openAtLogin: false,
  quotaAlerts: false, // WIP: 额度提醒有严重 bug，入口已关闭。
  alertThreshold: 20, // WIP: 提醒阈值有严重 bug，入口已关闭。
  taskbarMeters: true,
  taskbarMetersSecondary: true,
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function displayEmail(email) {
  if (!email) return "";
  return settings.privacyMode ? "****" : String(email);
}

function formatTokens(n, digits = 1) {
  const v = Number(n) || 0;
  const abs = Math.abs(v);
  if (abs >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(digits)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(digits)}K`;
  return String(Math.round(v));
}

function formatUsd(cents) {
  if (cents == null || Number.isNaN(Number(cents))) return "—";
  const dollars = Number(cents) / 100;
  const absolute = Math.abs(dollars);
  if (absolute >= 10_000_000) return `$${(dollars / 1_000_000).toFixed(3)}M`;
  if (absolute >= 10_000) return `$${(dollars / 1_000).toFixed(3)}K`;
  return `$${dollars.toFixed(2)}`;
}
function formatRequestUsd(event, cents) {
  if (event.source !== "deepseek" || cents == null) return formatUsd(cents);
  const dollars = Number(cents)/100;
  if (!Number.isFinite(dollars) || Math.abs(dollars)>=0.01 || dollars===0) return formatUsd(cents);
  return Math.abs(dollars)<0.000001 ? "<$0.000001" : `$${dollars.toFixed(6)}`;
}

const SOURCE_NAMES = { cursor: "Cursor", codex: "Codex", claude: "Claude Code", deepseek: "DeepSeek Harness", devin: "Devin", kimi: "Kimi Code" };
function formatBalance(value, currency = "CNY") {
  return value == null || !Number.isFinite(Number(value)) ? "—" : `${currency === "CNY" ? "¥" : "$"}${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false })}`;
}
function sourceName(source) {
  return SOURCE_NAMES[source] || "Cursor";
}

function formatUsdRange(low, high) {
  if (low == null && high == null) return "—";
  const a = Number(low ?? high);
  const b = Number(high ?? low);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "—";
  if (Math.abs(b - a) < Math.max(0.01, Math.abs(a) * 0.005)) return formatUsd(a);
  return `${formatUsd(a)}–${formatUsd(b)}`;
}

function formatPct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  return `${v.toFixed(2)}%`;
}

function formatCursorPct(n) {
  const v = Number(n);
  return Number.isFinite(v) ? `${v.toFixed(2)}%` : "—";
}

function formatDate(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatQuotaReset(ts) {
  if (!ts) return "";
  const reset = new Date(ts);
  const now = new Date();
  const time = `${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")}`;
  const sameDay = reset.getFullYear() === now.getFullYear()
    && reset.getMonth() === now.getMonth()
    && reset.getDate() === now.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const nextDay = reset.getFullYear() === tomorrow.getFullYear()
    && reset.getMonth() === tomorrow.getMonth()
    && reset.getDate() === tomorrow.getDate();
  if (sameDay) return `今天 ${time} 重置`;
  if (nextDay) return `明天 ${time} 重置`;
  return `${formatDate(ts)} ${time} 重置`;
}

function formatUntil(ts) {
  const remaining = Number(ts) - Date.now();
  if (!Number.isFinite(remaining)) return "等待同步";
  if (remaining <= 0) return "已到重置时间";
  const minutes = Math.max(1, Math.ceil(remaining / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days) return `${days}天${hours ? `${hours}小时` : ""}`;
  if (hours) return `${hours}小时${mins ? `${mins}分` : ""}`;
  return `${mins}分钟`;
}

function forecastText(insight) {
  if (!insight?.forecast || insight.forecast.status === "unknown") return "预测数据积累中";
  if (insight.forecast.status === "safe") return "按当前速度可撑到重置";
  if (Number(insight.remainingPercent) <= 0 || Number(insight.forecast.exhaustionAt) <= Date.now()) return "额度已耗尽，等待重置";
  return `预计 ${formatUntil(insight.forecast.exhaustionAt)}后耗尽`;
}

function formatInteger(value) {
  return new Intl.NumberFormat("zh-CN").format(Number(value) || 0);
}

function timeAgo(ts) {
  if (!ts) return "";
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 8) return "刚刚";
  if (sec < 60) return `${sec} 秒前`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`;
  return `${Math.floor(sec / 86400)} 天前`;
}

function toneClass(pct) {
  if (pct >= 95) return "danger";
  if (pct >= 80) return "warning";
  return "healthy";
}

function quotaPools(d) {
  if (!d) return [];
  const pools = [];
  const addPool = (id, name, value, remaining, detail, precision, speedUsage, metadata = {}) => {
    if (value == null || value === "") return;
    const used = Number(value);
    if (!Number.isFinite(used)) return;
    pools.push({
      id,
      name,
      used: Math.min(100, Math.max(0, used)),
      remaining: remaining != null && Number.isFinite(Number(remaining)) ? Number(remaining) : Math.max(0, 100 - used),
      detail,
      precision,
      speedUsage: speedUsage || { normal: 0, fast: 0, unknown: 0, total: 0 },
      ...metadata,
    });
  };
  if (d.cursorModels) {
    const shared = d.subscriptionKind === "x-subscription";
    const displayQuota = shared ? d.cursorModels.equivalentQuota || {} : d.cursorModels.quotaEstimate || {};
    addPool("cursor-models", shared ? "X 共享周额度" : "Cursor 模型池", d.cursorModels.expired ? null : d.cursorModels.percentUsed,
      d.cursorModels.percentRemaining, shared ? `Grok / Cursor · ${formatQuotaReset(d.cursorModels.resetsAt) || "重置时间未知"}` : "Grok / Composer", 2, d.cursorModels.speedUsage, {
      capacityCents: shared ? finiteOrNull(displayQuota.inferredTotalCents) : window.LiquidPool.capacityOf(d.cursorModels),
      usedCents: finiteOrNull(displayQuota.usedCents),
      capacityEstimated: shared || displayQuota.packageTotalSource !== "cursor-api",
      capacityBasis: shared && displayQuota.inferredTotalCents == null ? "subscription-credit" : "equivalent-dollar",
      capacityLabel: shared ? `反推等效周额度 ${displayQuota.inferredTotalCents == null ? "待反推" : `≈${formatUsd(displayQuota.inferredTotalCents)}`}${displayQuota.stale ? "（上次估算）" : ""}` : null,
      resetsAt: d.cursorModels.resetsAt,
      startsAt: d.cursorModels.startsAt,
    });
  }
  if (d.otherModels) {
    addPool("cursor-api", "Cursor API 池", d.otherModels.percentUsed, d.otherModels.percentRemaining, "Claude / GPT 等", 2, d.otherModels.speedUsage, {
      capacityCents: window.LiquidPool.capacityOf(d.otherModels),
      usedCents: Number(d.otherModels.quotaEstimate?.usedCents) || null,
      capacityEstimated: d.otherModels.quotaEstimate?.packageTotalSource !== "cursor-api",
    });
  }
  const addCodexPool = (quota, fallbackSlot) => {
    if (!quota) return;
    const used = quota.usedPercent != null && Number.isFinite(Number(quota.usedPercent)) ? Number(quota.usedPercent)
      : quota.percentRemaining != null ? 100 - Number(quota.percentRemaining) : null;
    const minutes = Number(quota.windowMinutes);
    const windowKey = Number.isFinite(minutes) && minutes > 0 ? String(minutes) : quota.slot || fallbackSlot;
    const reset = quota.expired
      ? "已重置 · 等待新请求同步"
      : formatQuotaReset(quota.resetsAt) || d.codex?.planName || "Codex";
    addPool(`codex-window-${windowKey}`, `Codex · ${quota.name || "额度窗口"}`, used, quota.percentRemaining, reset, 0, quota.speedUsage, {
      source: "codex",
      windowMinutes: Number.isFinite(minutes) ? minutes : null,
      quotaEstimate: quota.quotaEstimate || null,
      capacityCents: window.LiquidPool.capacityOf(quota),
      capacityEstimated: true,
    });
  };
  codexQuotaWindows(d.codex)
    .forEach((quota, index) => addCodexPool(quota, `slot-${index}`));
  for (const quota of claudeQuotaWindows(d.claude)) {
    const reset = quota.expired ? "已重置 · 等待新采样" : quota.resetsAt ? `${quota.resetEstimated === false ? "" : "约 "}${formatQuotaReset(quota.resetsAt)}` : "重置时间待推算";
    addPool(`claude-window-${quota.windowMinutes}`, `Claude · ${quota.name}`, quota.usedPercent, quota.percentRemaining, reset, 0, quota.speedUsage, {
      source: "claude",
      windowMinutes: quota.windowMinutes,
      quotaEstimate: quota.quotaEstimate || null,
      capacityCents: window.LiquidPool.capacityOf(quota),
      capacityEstimated: true,
    });
  }
  for (const quota of d.devin?.quota?.windows || []) {
    if (quota.expired) continue;
    addPool(`devin-window-${quota.windowMinutes}`, `Devin · ${quota.name}`, quota.usedPercent, quota.percentRemaining,
      `${formatQuotaReset(quota.resetsAt) || "重置时间未知"}${d.devin.subscription?.cached ? " · 缓存" : ""}`, 2, null,
      { source: "devin", windowMinutes: quota.windowMinutes, capacityCents: null, capacityLabel: "订阅额度 · 美元容量未知" });
  }
  for (const quota of d.kimi?.quota?.windows || []) {
    if (quota.expired) continue;
    addPool(quota.id, `Kimi Code · ${quota.name}`, quota.usedPercent, quota.percentRemaining,
      `${formatQuotaReset(quota.resetsAt) || "重置时间未知"}${d.kimi.subscription?.cached ? " · 缓存" : ""}`, 2, null,
      { source: "kimi", windowMinutes: quota.windowMinutes, capacityCents: null, capacityLabel: "订阅额度 · 美元容量未知" });
  }
  return pools;
}

function claudeQuotaWindows(claude) {
  return (claude?.quota?.windows || []).slice()
    .sort((a, b) => Number(a.windowMinutes) - Number(b.windowMinutes));
}

function usagePools(d) {
  const regular = quotaPools(d).filter((pool) => pool.source !== "codex" && pool.source !== "claude");
  const thirdParty = regular.find((pool) => pool.id === "cursor-api");
  if (thirdParty) {
    thirdParty.name = "Cursor 三方模型池";
    thirdParty.capacityCents = Number(d?.otherModels?.quotaEstimate?.inferredTotalCents) || thirdParty.capacityCents;
    thirdParty.capacityEstimated = true;
  }
  const codex = window.LiquidPool.codexPool(
    codexQuotaWindows(d?.codex),
    d?.codex?.quotaEquivalent?.inferredTotalCents,
    d?.codex?.monthlyQuota,
    d?.codex?.quota?.shortLimit
  );
  if (codex) regular.push(codex);
  const claudeWindows = claudeQuotaWindows(d?.claude);
  const claude = window.LiquidPool.codexPool(claudeWindows, null, null,
    claudeWindows.some((quota) => quota.windowMinutes === 300) ? "present" : "unknown",
    { id: "claude-combined", source: "claude", label: "Claude" });
  if (claude) regular.push(claude);
  const scales = window.LiquidPool.sizeScales(regular);
  return regular.map((pool, index) => ({ ...pool, sizeScale: scales[index] }));
}

function orbPools(d, displayMode = settings.orbDisplayMode) {
  return displayMode === "pool" ? usagePools(d) : quotaPools(d);
}

function codexQuotaWindows(codex) {
  const windows = Array.isArray(codex?.quota?.windows) && codex.quota.windows.length
    ? codex.quota.windows
    : [codex?.quota?.primary, codex?.quota?.secondary].filter(Boolean);
  return windows
    .filter((quota) => !(codex?.quota?.shortLimit === "absent" && Number(quota.windowMinutes) === 300))
    .slice()
    .sort((a, b) => (Number(a.windowMinutes) || Number.MAX_SAFE_INTEGER) - (Number(b.windowMinutes) || Number.MAX_SAFE_INTEGER));
}

function quotaInsightsForDisplay(d) {
  const supplied = Array.isArray(d?.quotaInsights) ? d.quotaInsights : [];
  const byId = new Map(supplied.map((insight) => [String(insight.id), insight]));
  const actualCodexIds = new Set();
  codexQuotaWindows(d?.codex).forEach((quota, index, windows) => {
    const minutes = Number(quota.windowMinutes);
    const id = Number.isFinite(minutes) && minutes > 0 ? `codex-${minutes}` : `codex-${quota.slot || index}`;
    const existing = byId.get(id);
    const usedPercent = Number.isFinite(Number(quota.usedPercent))
      ? Number(quota.usedPercent)
      : Math.max(0, 100 - (Number(quota.percentRemaining) || 100));
    const label = minutes <= 360
      ? "Codex 5 小时"
      : minutes >= 6 * 24 * 60
        ? "Codex 每周"
        : `Codex ${quota.name || (windows.length > 1 ? `窗口 ${index + 1}` : "额度")}`;
    actualCodexIds.add(id);
    byId.set(id, {
      ...existing,
      id,
      label,
      usedPercent,
      remainingPercent: Number.isFinite(Number(quota.percentRemaining))
        ? Number(quota.percentRemaining)
        : Math.max(0, 100 - usedPercent),
      resetsAt: Number.isFinite(Number(quota.resetsAt)) ? Number(quota.resetsAt) : null,
      forecast: existing && !existing.pending
        ? existing.forecast
        : { status: "unknown", exhaustionAt: null },
      pending: false,
    });
  });
  return [...byId.values()]
    .filter((insight) => !(d?.codex?.quota?.shortLimit === "absent" && String(insight.id) === "codex-300"))
    .filter((insight) => !insight.pending || !actualCodexIds.has(String(insight.id)))
    .sort((a, b) => {
      const order = { "cursor-models": 0, "cursor-api": 1, cursor: 1, "codex-300": 2, "codex-10080": 3, "claude-300": 4, "claude-10080": 5 };
      return (order[a.id] ?? 10) - (order[b.id] ?? 10);
    });
}

function selectedQuotaPool(pools) {
  // A missing/expired Kimi window remains an unknown Kimi selection.
  if (String(settings.orbPool).startsWith("kimi-")) return pools.find(pool => pool.id === settings.orbPool);
  return pools.find((pool) => pool.id === settings.orbPool)
    || (String(settings.orbPool).startsWith("codex-") ? pools.find((pool) => pool.source === "codex") : null)
    || (String(settings.orbPool).startsWith("claude-") ? pools.find((pool) => pool.source === "claude") : null)
    || (String(settings.orbPool).startsWith("devin-") ? pools.find((pool) => pool.source === "devin") : null)
    || pools[0];
}

function currentTankShape() {
  return window.LiquidPool.normalizeTankShape(settings.orbPoolShape);
}

function poolViewCombined() {
  return settings.orbDisplayMode === "pool" && Boolean(settings.orbPoolCombined);
}

function liquidCapacityText(pool) {
  if (pool?.capacityLabel) return pool.capacityLabel;
  if (!pool?.capacityCents) return "容量待估算";
  return `${pool.capacityEstimated ? "估算容量 " : "容量 "}${formatUsd(pool.capacityCents)}`;
}

function liquidPath(ctx, width, height, levelPercent, time, phase, amplitude) {
  const padding = 3;
  const usableHeight = height - padding * 2;
  const baseline = height - padding - usableHeight * window.LiquidPool.clamp(levelPercent) / 100;
  ctx.beginPath();
  for (let index = 0; index < LIQUID_NODES; index += 1) {
    const progress = index / (LIQUID_NODES - 1);
    const x = progress * width;
    const ambient = reducedMotion() ? 0 : Math.sin(progress * Math.PI * 3.2 + time * 0.0028 + phase) * amplitude;
    const y = baseline + liquidState.wave[index] * (0.62 + amplitude * 0.12) + ambient;
    if (!index) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
}

function liquidFill(ctx, width, height, level, time, options) {
  if (level <= 0.01) return;
  liquidPath(ctx, width, height, level, time, options.phase, options.amplitude);
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, options.top);
  gradient.addColorStop(1, options.bottom);
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.save();
  liquidPath(ctx, width, height, level, time, options.phase, options.amplitude);
  ctx.clip();
  ctx.globalAlpha = 0.28;
  ctx.fillStyle = "#ffffff";
  const surface = height - 3 - (height - 6) * window.LiquidPool.clamp(level) / 100;
  ctx.fillRect(0, surface - 1, width, 1.3);
  ctx.restore();
}

function drawLiquidCanvas(canvas, config, levels, time) {
  if (!canvas || !config || !levels) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(rect.width * dpr);
  const pixelHeight = Math.round(rect.height * dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  ctx.save();
  window.LiquidPool.clipTankShape(ctx, rect.width, rect.height, currentTankShape(), 5);
  if (Array.isArray(config.layers) && config.layers.length) {
    const animated = levels.layers || {};
    for (let index = config.layers.length - 1; index >= 0; index -= 1) {
      const layer = config.layers[index];
      const level = animated[layer.id] ?? layer.level;
      if (!(level > 0.01)) continue;
      liquidFill(ctx, rect.width, rect.height, level, time, {
        top: layer.top, bottom: layer.bottom, phase: layer.phase, amplitude: layer.amplitude,
      });
    }
  } else {
    if (config.windowed) {
      liquidFill(ctx, rect.width, rect.height, levels.weeklyLevel, time, {
        top: "rgba(122, 137, 255, 0.92)", bottom: "rgba(58, 75, 176, 0.96)", phase: 1.8, amplitude: 0.75,
      });
    }
    liquidFill(ctx, rect.width, rect.height, levels.level, time, {
      top: "rgba(76, 226, 186, 0.94)", bottom: "rgba(22, 126, 132, 0.98)", phase: 0, amplitude: 1.05,
    });
  }
  const surfaceLevel = Array.isArray(config.layers) && config.layers.length
    ? (levels.layers?.[config.layers[config.layers.length - 1].id] ?? config.remaining ?? levels.level)
    : levels.level;
  const levelY = rect.height - 3 - (rect.height - 6) * window.LiquidPool.clamp(surfaceLevel) / 100;
  for (const particle of liquidState.particles) {
    ctx.globalAlpha = Math.max(0, particle.life);
    ctx.fillStyle = particle.weekly ? "#8b9aff" : "#7cf2ce";
    ctx.beginPath();
    ctx.arc(particle.x, levelY + particle.y, particle.radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawLiquid(time) {
  const configs = new Map(liquidState.configs.map((config) => [config.id, config]));
  liquidCanvases.forEach((canvas) => {
    const config = configs.get(canvas.dataset.poolId);
    drawLiquidCanvas(canvas, config, liquidState.levels.get(config?.id), time);
  });
}

function maxLiquidLevel() {
  return Math.max(0, ...[...liquidState.levels.values()].map((levels) => Number(levels.level) || 0));
}

function stepLiquid(time) {
  liquidState.raf = null;
  if (!window.WidgetMotion.canAnimate({ visible: !document.hidden, orb: document.body.classList.contains("orb-mode"), mode: settings.orbDisplayMode, reduced: reducedMotion() })) return;
  // A real delta preserves speed on 120/144/240 Hz screens; clamp only long stalls.
  const dt = liquidState.lastFrame ? Math.min(0.034, Math.max(0, (time - liquidState.lastFrame) / 1000)) : 1 / 60;
  liquidState.lastFrame = time;
  for (const config of liquidState.configs) {
    const levels = liquidState.levels.get(config.id);
    if (!levels) continue;
    levels.level = window.WidgetMotion.approach(levels.level, config.remaining ?? 0, dt);
    levels.weeklyLevel = window.WidgetMotion.approach(levels.weeklyLevel, window.WidgetMotion.weeklyLevel(config), dt);
    if (Array.isArray(config.layers)) {
      levels.layers = levels.layers || {};
      for (const layer of config.layers) {
        const current = Number(levels.layers[layer.id]) || 0;
        levels.layers[layer.id] = window.WidgetMotion.approach(current, layer.level || 0, dt);
      }
    }
  }
  if (!reducedMotion()) {
    const nextVelocity = liquidState.velocity.slice();
    for (let index = 0; index < LIQUID_NODES; index += 1) {
      const current = liquidState.wave[index];
      const left = liquidState.wave[Math.max(0, index - 1)];
      const right = liquidState.wave[Math.min(LIQUID_NODES - 1, index + 1)];
      const acceleration = -34 * current + 105 * (left + right - current * 2);
      nextVelocity[index] = (liquidState.velocity[index] + acceleration * dt) * Math.pow(0.985, dt * 60);
    }
    for (let index = 0; index < LIQUID_NODES; index += 1) {
      liquidState.velocity[index] = nextVelocity[index];
      liquidState.wave[index] = Math.max(-10, Math.min(10, liquidState.wave[index] + nextVelocity[index] * dt));
    }
    for (const particle of liquidState.particles) {
      particle.vy += 42 * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
      particle.life -= dt * 1.55;
    }
    liquidState.particles = liquidState.particles.filter((particle) => particle.life > 0 && particle.y < 18);
  } else {
    liquidState.wave.fill(0);
    liquidState.velocity.fill(0);
    liquidState.particles = [];
  }
  drawLiquid(time);
  liquidState.raf = requestAnimationFrame(stepLiquid);
}

function ensureLiquidAnimation(configs) {
  liquidState.configs = Array.isArray(configs) ? configs : [configs].filter(Boolean);
  const ids = new Set(liquidState.configs.map((config) => config.id));
  for (const id of liquidState.levels.keys()) if (!ids.has(id)) liquidState.levels.delete(id);
  for (const config of liquidState.configs) {
    if (!liquidState.levels.has(config.id)) {
      liquidState.levels.set(config.id, { level: 0, weeklyLevel: 0, layers: {} });
    }
    const levels = liquidState.levels.get(config.id);
    if (Array.isArray(config.layers) && !levels.layers) levels.layers = {};
  }
  if (document.hidden) { stopLiquidAnimation(); return; }
  if (reducedMotion()) {
    stopLiquidAnimation();
    liquidState.wave.fill(0);
    liquidState.velocity.fill(0);
    liquidState.particles = [];
    for (const config of liquidState.configs) {
      liquidState.levels.set(config.id, { level: config.remaining ?? 0, weeklyLevel: window.WidgetMotion.weeklyLevel(config),
        layers: Object.fromEntries((config.layers || []).map((layer) => [layer.id, layer.level])) });
    }
    drawLiquid(0);
    return;
  }
  if (liquidState.raf === null) {
    liquidState.lastFrame = 0;
    liquidState.raf = requestAnimationFrame(stepLiquid);
  }
}

function splashLiquid(strength, direction = 0) {
  const tank = document.querySelector(".usage-pool-tank");
  const width = tank?.getBoundingClientRect().width || 112;
  const amount = Math.min(6, Math.max(2, Math.round(strength * 3)));
  for (let index = 0; index < amount; index += 1) {
    liquidState.particles.push({
      x: width / 2 + direction * width * 0.18 + (Math.random() - 0.5) * width * 0.16,
      y: -1,
      vx: direction * 12 + (Math.random() - 0.5) * 24,
      vy: -18 - Math.random() * 25 * strength,
      radius: 0.9 + Math.random() * 1.4,
      life: 0.75 + Math.random() * 0.25,
      weekly: Math.random() > 0.55,
    });
  }
}

function triggerLiquidRefresh(effect) {
  if (reducedMotion() || document.hidden) return;
  if (!(Number(effect?.amountCents) > 0)) return;
  const cards = [...document.querySelectorAll("[data-usage-pool]")];
  const card = cards.find((element) => element.dataset.usagePool === effect?.id)
    || (poolViewCombined() ? cards.find((element) => element.dataset.usagePool === "usage-combined") : null);
  const damage = card?.querySelector(".orb-damage");
  const drain = card?.querySelector(".orb-drain");
  if (!damage || !drain || !effect) return;
  const parts = window.LiquidPool.damageParts(effect.amountCents);
  damage.innerHTML = `<span>${parts.major}</span><small>${parts.minor}</small>`;
  damage.setAttribute("aria-label", `本次用量${parts.major}${parts.minor}`);
  const strength = Math.min(2, 0.65 + effect.levelDelta * 0.12 + Math.sqrt(effect.amountCents || 0) * 0.035);
  const durationMs = window.LiquidPool.refreshEffectDuration(effect.amountCents, settings.intervalMs);
  drain.style.setProperty("--drain-strength", strength.toFixed(2));
  drain.style.setProperty("--drain-duration", `${durationMs}ms`);
  damage.classList.remove("active");
  drain.classList.remove("active");
  void damage.offsetWidth;
  damage.classList.add("active");
  drain.classList.add("active");
  for (let index = 0; index < LIQUID_NODES; index += 1) {
    const progress = index / (LIQUID_NODES - 1);
    liquidState.velocity[index] = Math.max(-90, Math.min(90,
      liquidState.velocity[index] + Math.sin(progress * Math.PI * 2.4) * 15 * strength
    ));
  }
  if (maxLiquidLevel() > 3) splashLiquid(Math.min(1.25, strength * 0.7), 1);
}

function recordLiquidSnapshot(next, animate = true) {
  if (!next?.data || next.loading) return;
  const snapshotAt = Number(next.fetchedAt || next.data.fetchedAt) || Date.now();
  if (lastLiquidSnapshotAt != null && snapshotAt <= lastLiquidSnapshotAt) return;
  const pools = usagePools(next.data);
  const nextBaseline = new Map(pools.map((pool) => [pool.id, pool]));
  if (animate && liquidPoolBaseline.size && settings.orbMode && settings.orbDisplayMode === "pool") {
    for (const pool of pools) {
      const previous = liquidPoolBaseline.get(pool.id);
      const spend = window.LiquidPool.refreshSpend(previous, pool);
      if (!spend) continue;
      pendingLiquidEffects.set(pool.id, {
        id: pool.id,
        amountCents: spend.amountCents,
        levelDelta: spend.levelDelta,
        at: snapshotAt,
      });
    }
  }
  liquidPoolBaseline = nextBaseline;
  lastLiquidSnapshotAt = snapshotAt;
}

function handleWindowMotion(sample) {
  if (reducedMotion() || document.hidden) return;
  if (!sample || settings.orbDisplayMode !== "pool" || !settings.orbMode) return;
  const previous = liquidState.lastMotion;
  const current = { x: Number(sample.x), y: Number(sample.y), at: Number(sample.at), vx: 0, vy: 0 };
  if (!previous || !Number.isFinite(current.x + current.y + current.at)) {
    liquidState.lastMotion = current;
    return;
  }
  const dt = Math.max(8, Math.min(80, current.at - previous.at));
  current.vx = sample.settled ? 0 : (current.x - previous.x) / dt;
  current.vy = sample.settled ? 0 : (current.y - previous.y) / dt;
  const deltaVx = Math.max(-3, Math.min(3, current.vx - previous.vx));
  const deltaVy = Math.max(-3, Math.min(3, current.vy - previous.vy));
  for (let index = 0; index < LIQUID_NODES; index += 1) {
    const side = index / (LIQUID_NODES - 1) - 0.5;
    liquidState.velocity[index] += -deltaVx * side * 155 - deltaVy * Math.cos(side * Math.PI) * 20;
  }
  const impact = Math.hypot(deltaVx, deltaVy);
  if (impact > 0.42 && maxLiquidLevel() > 3) splashLiquid(Math.min(1.8, impact), Math.sign(-deltaVx));
  liquidState.lastMotion = current;
}

function renderOrbResets(d) {
  const insights = quotaInsightsForDisplay(d);
  const compact = settings.orbDisplayMode === "pool";
  const html = insights.length
    ? insights.map((insight) => {
      const atRisk = insight.forecast?.status === "exhaust";
      const detail = compact
        ? ""
        : `<small>${escapeHtml(formatQuotaReset(insight.resetsAt) || "等待重置时间")} · ${escapeHtml(forecastText(insight))}</small>`;
      const resetDetail = `${formatQuotaReset(insight.resetsAt) || "等待重置时间"} · ${forecastText(insight)}`;
      return `<div class="orb-reset-row ${atRisk ? "at-risk" : "safe"}" title="${escapeHtml(resetDetail)}">
        <span><b>${escapeHtml(insight.label)}</b>${detail}</span>
        <em class="orb-reset-time">${escapeHtml(formatUntil(insight.resetsAt))}</em>
      </div>`;
    }).join("")
    : `<div class="orb-reset-empty">正在同步全部额度重置时间…</div>`;
  if ($("orbResetList").innerHTML !== html) $("orbResetList").innerHTML = html;
}

function renderOrbShapeSwitch() {
  const root = $("orbShapeSwitch");
  if (!root) return;
  const shape = currentTankShape();
  if (root.dataset.ready !== "1") {
    root.dataset.ready = "1";
    root.innerHTML = window.LiquidPool.TANK_SHAPES.map((item) => (
      `<button type="button" data-orb-shape="${escapeHtml(item.id)}" title="${escapeHtml(item.label)}" aria-label="${escapeHtml(item.label)}"><i></i></button>`
    )).join("");
  }
  root.querySelectorAll("[data-orb-shape]").forEach((button) => {
    button.classList.toggle("active", button.dataset.orbShape === shape);
    button.setAttribute("aria-pressed", String(button.dataset.orbShape === shape));
  });
}

function renderUsagePoolGallery(pools) {
  const gallery = $("orbPoolGallery");
  const shape = currentTankShape();
  const combined = poolViewCombined();
  const tank = combined ? window.LiquidPool.combinedTank(pools) : null;
  const signature = JSON.stringify({
    combined,
    shape,
    pools: (combined ? [tank] : pools).map((pool) => [
      pool.id, pool.remaining, pool.shortRemaining, pool.weeklyRemaining, pool.weeklyOnlyRemaining,
      pool.capacityCents, pool.shortCapacityCents, pool.sizeScale,
      pool.shortLimit, pool.monthly?.currentEnd, pool.monthly?.futureResetCount, pool.monthly?.unknownCents, pool.monthly?.immediateKnown,
      pool.monthly?.cycles?.map((cycle) => [cycle.startAt, cycle.endAt, cycle.resetAt, cycle.planType, cycle.interrupted, cycle.knownUsedCents, cycle.unpricedCount, cycle.previousMonthUsedCents, cycle.previousMonthUsageKnown]),
      pool.layers?.map((layer) => [layer.id, layer.name, layer.level, layer.remainingCents]),
    ]),
  });
  if (gallery.dataset.signature !== signature) {
    gallery.dataset.signature = signature;
    gallery.innerHTML = combined
      ? renderCombinedPoolCard(tank, shape)
      : pools.map((pool) => renderUsagePoolCard(pool, shape)).join("");
    liquidCanvases = [...gallery.querySelectorAll(".usage-liquid")];
    gallery.querySelectorAll(".usage-pool-tank").forEach((element) => {
      const scale = Number(element.dataset.tankScale);
      if (scale > 0) element.style.setProperty("--tank-scale", String(scale));
    });
  }
}

function renderUsagePoolCard(pool, shape) {
  const displayedRemaining = pool.monthly ? pool.monthlyRemaining : pool.windowed ? pool.shortRemaining : pool.remaining;
  const pct = pool.precision === 2 ? formatCursorPct(displayedRemaining) : formatPct(displayedRemaining);
  const scale = Number(pool.sizeScale) > 0 ? Number(pool.sizeScale) : 1;
  const month = pool.monthly;
  const currentLabel = month?.shortLimit === "absent" ? "本周可用" : month?.shortLimit === "present" ? "5h 可用" : "当前可用";
  const currentCapacity = month?.shortLimit === "absent" ? month.weeklyCapacityCents : month?.shortCapacityCents;
  const currentPercent = month?.immediateKnown
    ? month.immediateCents === 0 ? 0 : currentCapacity > 0 ? window.LiquidPool.clamp(month.immediateCents / currentCapacity * 100) : null
    : null;
  const currentValue = currentPercent == null ? "待确认" : month.shortLimit === "absent"
    ? formatPct(pool.weeklyRemaining) : `${currentPercent > 0 ? "≈" : ""}${formatCursorPct(currentPercent)}`;
  const monthlyHistory = (month?.cycles || []).filter((cycle) => cycle.state === "completed").map((cycle) => {
    const date = (at) => new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    return `${date(cycle.startAt)}–${date(cycle.endAt)}${cycle.planType ? ` · ${cycle.planType === "prolite" ? "Pro 5×" : cycle.planType}` : ""}${cycle.interrupted ? "（提前重置）" : ""}${cycle.startAt < month.startAt ? "（本月部分）" : ""}：${cycle.usedCents == null
      ? `已知消耗 ≈${formatUsd(cycle.knownUsedCents || 0)}；${cycle.unpricedCount ? `最后额度快照之后仍有 ${cycle.unpricedCount} 条记录未计价` : "缺少历史依据"}，其余无法区分已用和未用`
      : `已用 ≈${formatUsd(cycle.usedCents)}，过期未用 ≈${formatUsd(cycle.unusedCents)}`}`;
  }).join("\n");
  const carryNote = month?.cycles?.some((cycle) => cycle.startAt < month.startAt)
    ? `\n月初跨月周已扣除上月已知消耗 ≈${formatUsd(month.previousMonthUsedCents || 0)}${month.previousMonthUsageKnown ? "。" : "；上月记录不完整，扣减仍可能不足。"}` : "";
  const resetNote = month?.cycles?.some((cycle) => cycle.interrupted)
    ? "\n已按实际提前重置分段；旧周期容量按该周期记录估算，未沿用新套餐容量。" : "";
  const monthlyNote = month ? `自然月，计入 ${month.cycleCount} 个相交周周期；后续 ${month.futureResetCount} 次周重置。${carryNote}${resetNote}\n当前可用：${month.immediateKnown ? formatUsd(month.immediateCents) : "待估算"}；本周剩余 ${formatPct(pool.weeklyRemaining)}。${month.shortLimit === "absent" ? "当前服务端未设置 5h 窗口，按周额度判断可用量。" : month.shortLimit === "present" ? `5h 剩余 ${formatCursorPct(pool.shortRemaining)}。` : "5h 限制信息尚不完整。"}\n月总量和历史用量均为估算。紫色为过期或提前重置时未用；灰色为缺少可覆盖的额度快照或后续记录未计价，无法区分已用和未用，不计入可用额度。${monthlyHistory ? `\n${monthlyHistory}` : ""}` : "";
  const codexLegend = month
    ? ""
    : pool.windowed && pool.shortLimit !== "absent"
    ? `<div class="usage-pool-legend"><span><i class="immediate"></i>5 小时可用 ${escapeHtml(formatCursorPct(pool.shortRemaining))}</span><span><i class="weekly"></i>仅周池可用 ${escapeHtml(formatPct(pool.weeklyOnlyRemaining))}</span></div>`
    : "";
  const capacity = month
    ? `${new Date(month.startAt).getMonth() + 1}月总容量 ≈${formatUsd(month.capacityCents)} ⓘ`
    : pool.windowed && pool.shortLimit !== "absent"
    ? `7天 ${pool.source === "claude" ? "≈" : ""}${formatUsd(pool.capacityCents)} · 5小时 ${pool.source === "claude" ? "≈" : ""}${formatUsd(pool.shortCapacityCents)}`
    : liquidCapacityText(pool);
  return `<article class="usage-pool-card${month ? " has-monthly" : ""}" data-usage-pool="${escapeHtml(pool.id)}">
    <div class="usage-pool-slot">
      <div class="usage-pool-tank${pool.windowed ? " codex" : ""}" data-tank-shape="${escapeHtml(shape)}" data-tank-scale="${scale.toFixed(4)}" role="meter" aria-label="${escapeHtml(pool.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number(displayedRemaining).toFixed(2)}">
        <span class="usage-pool-glass" aria-hidden="true"></span>
        <canvas class="usage-liquid" data-pool-id="${escapeHtml(pool.id)}" aria-hidden="true"></canvas>
        <i class="orb-drain" aria-hidden="true"></i>
        <output class="orb-damage" aria-live="polite"></output>
      </div>
    </div>
    <div class="usage-pool-info">
      <b>${escapeHtml(pool.name)}</b>
      <strong>${escapeHtml(month ? formatCursorPct(pool.monthlyRemaining) : pct)}<small>${month ? " 月内待用" : pool.windowed ? pool.shortLimit === "absent" ? " 本周可用" : " 5小时可用" : " 可用"}</small></strong>
      ${month ? `<span class="pool-current-availability" title="${escapeHtml(month.shortLimit === "absent" ? "当前周周期剩余可用额度占本周总容量的比例" : "当前可用额度占 5h 总容量的比例，同时受本周剩余额度限制；不含未来周期")}"><i aria-hidden="true"></i><span>${currentLabel}</span><b>${escapeHtml(currentValue)}</b></span>` : ""}
      <span class="pool-detail-hint" title="${escapeHtml(monthlyNote || capacity)}">${escapeHtml(capacity)}</span>
      ${codexLegend}
    </div>
  </article>`;
}

function renderCombinedPoolCard(tank, shape) {
  const pct = formatCursorPct(tank.remaining);
  const legend = `<div class="usage-pool-legend combined-legend">${tank.layers.map((layer) => {
    const amount = formatUsd(layer.remainingCents);
    const names = { "cursor-models": "模型", "cursor-api": "三方", "codex-future": "后续周", "codex-weekly": "本周", "codex-immediate": "可用", "codex-expired": "过期未用", "codex-unknown": "记录不足" };
    return `<span class="pool-detail-hint" title="${escapeHtml(`${layer.name} · ${formatPct(layer.share)} · ${amount}`)}"><i data-tone="${escapeHtml(layer.tone)}"></i>${escapeHtml(names[layer.tone] || layer.name)}</span>`;
  }).join("")}</div>`;
  return `<article class="usage-pool-card combined" data-usage-pool="${escapeHtml(tank.id)}">
    <div class="usage-pool-slot">
      <div class="usage-pool-tank" data-tank-shape="${escapeHtml(shape)}" data-tank-scale="1" role="meter" aria-label="${escapeHtml(tank.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number(tank.remaining).toFixed(2)}">
        <span class="usage-pool-glass" aria-hidden="true"></span>
        <canvas class="usage-liquid" data-pool-id="${escapeHtml(tank.id)}" aria-hidden="true"></canvas>
        <i class="orb-drain" aria-hidden="true"></i>
        <output class="orb-damage" aria-live="polite"></output>
      </div>
    </div>
    <div class="usage-pool-info">
      <b>${escapeHtml(tank.name)}</b>
      <strong>${escapeHtml(pct)}<small>${tank.hasMonthly ? " 合计待用" : " 合计可用"}</small></strong>
      <span>${escapeHtml(liquidCapacityText(tank))}</span>
      ${snapshot.data?.kimi ? "<span>Kimi Code 美元容量未知，额度请查看独立池</span>" : ""}
      ${snapshot.data?.devin ? "<span>Devin 美元容量未知，额度请查看独立池</span>" : ""}
      ${snapshot.data?.subscriptionKind === "x-subscription" ? "<span>X 周池金额按已采集 Cursor 模型等值与服务端比例反推；仅作估算参考</span>" : ""}
      ${legend}
    </div>
  </article>`;
}

function renderOrb(d) {
  if (!settings.orbMode || windowState.fullscreen) { stopLiquidAnimation(); return; }
  const displayMode = ["quota", "speed", "pool"].includes(settings.orbDisplayMode) ? settings.orbDisplayMode : "quota";
  if (displayMode !== "pool") stopLiquidAnimation();
  const pools = orbPools(d, displayMode);
  const poolCaption = document.querySelector(".orb-footer-pool");
  if (poolCaption) poolCaption.textContent = pools.some((pool) => pool.monthly)
    ? "青色可用 · 蓝色待重置 · 紫色过期未用" : "容器大小表示容量 · 水位表示可用";
  const selected = selectedQuotaPool(pools);
  const ring = $("orbRing");
  renderOrbResets(d);
  renderOrbShapeSwitch();
  document.body.dataset.tankShape = currentTankShape();
  const combinedBtn = $("orbCombinedBtn");
  if (combinedBtn) {
    combinedBtn.classList.toggle("active", poolViewCombined());
    combinedBtn.setAttribute("aria-pressed", poolViewCombined() ? "true" : "false");
  }
  document.querySelectorAll("[data-orb-display]").forEach((button) => {
    button.classList.toggle("active", button.dataset.orbDisplay === displayMode);
    button.setAttribute("aria-pressed", String(button.dataset.orbDisplay === displayMode));
  });
  $("orbRefreshBtn").classList.toggle("spinning", Boolean(snapshot.loading));
  $("orbPrevBtn").disabled = displayMode === "pool" || pools.length < 2;
  $("orbNextBtn").disabled = displayMode === "pool" || pools.length < 2;
  if (displayMode === "pool") renderUsagePoolGallery(pools);
  if (!selected) {
    stopLiquidAnimation();
    pendingLiquidEffects.clear();
    liquidState.configs = [];
    liquidState.levels.clear();
    const canvas = $("orbLiquid");
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    ring.style.setProperty("--orb-used", "0");
    ring.className = `orb-ring ${displayMode}-mode`;
    ring.removeAttribute("aria-valuenow");
    $("orbPercent").textContent = "—";
    $("orbValueLabel").textContent = displayMode === "pool" ? "可用" : "已用";
    $("orbCapacity").textContent = "";
    const kimiSelected = String(settings.orbPool).startsWith("kimi-");
    $("orbPoolName").textContent = kimiSelected ? "Kimi Code" : snapshot.loading ? "正在同步" : "暂无额度";
    $("orbPoolDetail").textContent = kimiSelected ? d?.kimi?.subscription?.error || "额度未知或已重置，等待新采样" : snapshot.error || "等待可用额度池";
    return;
  }
  const pct = (value) => selected.precision === 2 ? formatCursorPct(value) : formatPct(value);
  const speed = selected.speedUsage || {};
  const speedTotal = Math.max(0, Number(speed.total) || Number(speed.normal) + Number(speed.fast) + Number(speed.unknown) || 0);
  const normalPoints = speedTotal ? selected.used * Math.max(0, Number(speed.normal) || 0) / speedTotal : 0;
  const fastPoints = speedTotal ? selected.used * Math.max(0, Number(speed.fast) || 0) / speedTotal : 0;
  const unknownPoints = Math.max(0, selected.used - normalPoints - fastPoints);
  const normalEnd = unknownPoints + normalPoints;
  const fastEnd = Math.min(selected.used, normalEnd + fastPoints);
  ring.style.setProperty("--pool-scale", String(selected.sizeScale || 1));
  ring.style.setProperty("--pool-size", `${(126 * (selected.sizeScale || 1)).toFixed(1)}px`);
  ring.style.setProperty("--orb-used", selected.used.toFixed(2));
  ring.style.setProperty("--orb-unknown-end", `${unknownPoints.toFixed(3)}%`);
  ring.style.setProperty("--orb-normal-end", `${normalEnd.toFixed(3)}%`);
  ring.style.setProperty("--orb-fast-end", `${fastEnd.toFixed(3)}%`);
  ring.style.setProperty("--orb-used-end", `${selected.used.toFixed(3)}%`);
  ring.className = `orb-ring ${displayMode}-mode${displayMode === "speed" && fastPoints > 0.001 ? " has-fast" : ""}${displayMode === "pool" && selected.windowed ? " codex-pool" : ""}`;
  const meterValue = displayMode === "pool" ? selected.remaining : selected.used;
  ring.setAttribute("aria-valuenow", Number(meterValue).toFixed(1));
  ring.setAttribute("aria-valuetext", `${selected.name}${displayMode === "pool" ? "可用" : "已用"}${formatPct(meterValue)}`);
  $("orbPercent").textContent = pct(meterValue);
  $("orbValueLabel").textContent = displayMode === "pool" ? "可用" : "已用";
  $("orbCapacity").textContent = displayMode === "pool" ? liquidCapacityText(selected) : "";
  $("orbPoolName").textContent = selected.name;
  $("orbPoolDetail").textContent = displayMode === "speed"
    ? `${unknownPoints > 0.01 ? `未知 ${pct(unknownPoints)} · ` : ""}普通 ${pct(normalPoints)} · Fast ${pct(fastPoints)}`
    : displayMode === "pool"
      ? selected.windowed
        ? `青色 5 小时可用 ${pct(selected.remaining)} · 蓝色仅周池 ${pct(selected.weeklyOnlyRemaining)}`
        : `水位 ${pct(selected.remaining)} · ${liquidCapacityText(selected)}`
      : `剩余 ${pct(selected.remaining)} · ${selected.detail}`;
  if (displayMode === "pool") {
    const liquidConfigs = poolViewCombined() ? [window.LiquidPool.combinedTank(pools)] : pools;
    ensureLiquidAnimation(liquidConfigs);
    if (poolViewCombined()) {
      const merged = [...pendingLiquidEffects.values()].reduce((total, effect) => ({
        id: "usage-combined",
        amountCents: total.amountCents + effect.amountCents,
        levelDelta: total.levelDelta + effect.levelDelta,
      }), { amountCents: 0, levelDelta: 0 });
      if (merged.amountCents > 0) triggerLiquidRefresh(merged);
    } else {
      for (const effect of pendingLiquidEffects.values()) triggerLiquidRefresh(effect);
    }
    pendingLiquidEffects.clear();
  }
}

function changeOrbPool(direction) {
  const pools = orbPools(snapshot.data);
  if (pools.length < 2) return;
  const selected = selectedQuotaPool(pools);
  const current = Math.max(0, pools.findIndex((pool) => pool.id === selected?.id));
  const next = pools[(current + direction + pools.length) % pools.length];
  settings.orbPool = next.id;
  window.widget.saveSettings({ orbPool: next.id });
  renderOrb(snapshot.data);
}

const OVERVIEW_SOURCES = ["cursor", "codex", "claude", "devin", "kimi", "deepseek"];
const OVERVIEW_BRAND_ICONS = { cursor: "cursor", codex: "openai", claude: "anthropic", devin: "devin", kimi: "kimi", deepseek: "deepseek" };
const OVERVIEW_CARD_IDS = { cursor: "cursorPool", codex: "codexPool", claude: "claudePool", devin: "devinPool", kimi: "kimiPool", deepseek: "deepseekPool" };
const OVERVIEW_MISSING_HINTS = {
  cursor: "Cursor 当前额度暂不可用",
  codex: "未找到可读取的 Codex 本机会话",
  claude: "未找到可读取的 Claude Code 本机会话",
  kimi: "未找到 Kimi Code 数据，请先登录本机 Kimi Code；支持 KIMI_CODE_HOME、KIMI_SESSIONS_DIR、KIMI_USAGE_CREDENTIALS_FILE。",
  devin: "未找到 Devin 数据，请先登录本机 Devin CLI；支持 DEVIN_HOME、DEVIN_SESSIONS_DB 与 DEVIN_USAGE_CREDENTIALS_FILE。",
  deepseek: "未找到 DeepSeek Harness 数据。默认读取 ~/.dsh；支持 DSH_HOME、DSH_SESSIONS_DIR 与 DEEPSEEK_API_KEY。",
};
const OVERVIEW_SHORT_NAMES = { cursor: "Cursor", codex: "Codex", claude: "Claude", devin: "Devin", kimi: "Kimi Code", deepseek: "DeepSeek" };
const overviewExpanded = new Set();
let overviewHtml = "";

function finiteOrNull(value) {
  return value != null && value !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
}

function formatRemainingPct(value) {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(2)}%`;
}

function overviewTokens(value) {
  return finiteOrNull(value) == null ? "—" : formatTokens(value);
}

function overviewLogo(source) {
  const icon = window.ReceiptBrandIcons?.[OVERVIEW_BRAND_ICONS[source]];
  return `<span class="ov-logo ${source}" aria-hidden="true">${icon ? `<img src="${icon}" alt="">` : escapeHtml(sourceName(source).slice(0, 1))}</span>`;
}

function overviewChip(text, tone = "", title = "") {
  return `<i class="ov-chip ${tone}"${title ? ` title="${escapeHtml(title)}"` : ""}>${escapeHtml(text)}</i>`;
}

function overviewKv(label, value, title = "") {
  return `<div class="ov-kv"${title ? ` title="${escapeHtml(title)}"` : ""}><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`;
}

function overviewGroup(title, rows, extra = "") {
  const body = rows.filter(Boolean).join("");
  return `<section class="ov-group">${title ? `<h4>${escapeHtml(title)}</h4>` : ""}${body ? `<dl>${body}</dl>` : ""}${extra}</section>`;
}

function overviewNotes(...notes) {
  const items = notes.filter(Boolean);
  return items.length ? `<div class="ov-notes">${items.map((note) => `<p>${escapeHtml(note)}</p>`).join("")}</div>` : "";
}

function overviewCostParts(costs) {
  const value = costs || {};
  const parts = [["输入", value.inputCostCents], ["写缓存", value.cacheWriteCostCents], ["读缓存", value.cacheReadCostCents], ["输出", value.outputCostCents]];
  if (value.unallocatedCostCents) parts.push(["未拆分", value.unallocatedCostCents]);
  if (value.reviewCostCents) parts.push(["自动审批", value.reviewCostCents]);
  return `<div class="ov-parts">${parts.map(([label, cents]) => `<span>${label}<b>${formatUsd(cents)}</b></span>`).join("")}</div>`;
}

function overviewRing(remaining) {
  const track = `<circle class="ov-ring-track" cx="18" cy="18" r="15" pathLength="100"/>`;
  // Presentation attributes rather than inline styles: the CSP forbids style attributes.
  const value = remaining == null ? ""
    : `<circle class="ov-ring-value" cx="18" cy="18" r="15" pathLength="100" stroke-dasharray="${remaining.toFixed(2)} 100" transform="rotate(-90 18 18)"/>`;
  return `<svg class="ov-ring" viewBox="0 0 36 36" aria-hidden="true">${track}${value}</svg>`;
}

function overviewWindowHtml(w) {
  const raw = w.state ? null : finiteOrNull(w.remaining);
  const remaining = raw == null ? null : Math.min(100, Math.max(0, raw));
  const used = finiteOrNull(w.used) ?? (remaining == null ? null : 100 - remaining);
  const tone = remaining == null ? "unknown" : toneClass(used);
  const atRisk = remaining != null && w.insight?.forecast?.status === "exhaust";
  const title = [w.title, w.sub, w.insight && forecastText(w.insight)].filter(Boolean).join(" · ");
  return `<div class="ov-window ${tone}${atRisk ? " at-risk" : ""}" title="${escapeHtml(title)}">
    ${overviewRing(remaining)}
    <div class="ov-window-copy">
      <span>${escapeHtml(w.label)}</span>
      <b>${remaining == null ? "—" : formatRemainingPct(remaining)}${remaining == null ? "" : "<small>剩余</small>"}</b>
      <small>${escapeHtml(w.sub || "")}</small>
      ${atRisk ? `<em>${escapeHtml(forecastText(w.insight))}</em>` : ""}
    </div>
  </div>`;
}

function overviewSourceHtml(item) {
  const open = overviewExpanded.has(item.source);
  const id = OVERVIEW_CARD_IDS[item.source];
  return `<article class="ov-source ${item.source}${open ? " open" : ""}" id="${id}">
    <button type="button" class="ov-source-head" data-ov-toggle="${item.source}" aria-expanded="${open}" aria-controls="${id}Detail" title="展开或收起 ${escapeHtml(item.name)} 明细">
      ${overviewLogo(item.source)}
      <span class="ov-source-title"><b><span class="ov-name">${escapeHtml(item.name)}</span><span class="ov-name-short">${escapeHtml(OVERVIEW_SHORT_NAMES[item.source])}</span>${(item.chips || []).join("")}</b><small>${escapeHtml(item.sub || "")}</small></span>
      <span class="ov-head-metric"><b>${item.metric}</b><small>${escapeHtml(item.metricLabel || "今日 Token")}</small></span>
      <svg class="ov-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <div class="ov-windows">${item.body}</div>
    <div class="ov-detail" id="${id}Detail">${item.detail}</div>
  </article>`;
}

function overviewInsight(d, id, fallback) {
  const insights = d.quotaInsights || [];
  return insights.find((item) => item.id === id) || (fallback ? insights.find((item) => item.id === fallback) : null) || null;
}

function overviewStatusChips(state, extra = []) {
  const chips = [];
  if (state?.cached) chips.push(overviewChip("缓存", "warning", "使用上次成功同步的数据"));
  else if (state?.ok === false) chips.push(overviewChip("同步失败", "danger", state.error || "本次同步失败，保留上次成功值"));
  return chips.concat(extra);
}

function overviewCursor(d) {
  const shared = d.subscriptionKind === "x-subscription";
  const models = d.cursorModels;
  const other = d.otherModels;
  if (!models && !other) return null;
  const modelsQuota = shared ? models?.equivalentQuota || {} : models?.quotaEstimate || {};
  const modelsCost = models?.apiEquivalent || {};
  const otherQuota = other?.quotaEstimate || {};
  const otherCost = other?.apiEquivalent || {};
  const included = other?.includedCents || {};
  const modelsInsight = overviewInsight(d, "cursor-models", "cursor");
  const otherInsight = overviewInsight(d, "cursor-api", "cursor");
  const poolWindow = (pool, label, sub, insight) => pool && !pool.expired && !(pool.resetsAt && pool.resetsAt <= Date.now())
    ? { label, used: pool.percentUsed, remaining: finiteOrNull(pool.percentRemaining) ?? (finiteOrNull(pool.percentUsed) == null ? null : 100 - Number(pool.percentUsed)), sub, insight, title: `${label} · ${pool.hint || ""}` }
    : { label, state: "unknown", sub: "暂不可用" };
  const windows = [
    poolWindow(models, shared ? "共享周额度" : "Cursor 模型", `${shared ? "模型等值" : "已用"} ${formatUsd(modelsQuota.usedCents)} / ${modelsQuota.inferredTotalCents == null ? "待反推" : `${shared ? "≈" : ""}${formatUsd(modelsQuota.inferredTotalCents)}`}${shared && modelsQuota.stale ? " · 上次估算" : ""}`, modelsInsight),
    ...(!shared ? [poolWindow(other, "三方模型", `已计 ${formatUsd(included.used)} / ${formatUsd(included.limit ?? otherQuota.packageTotalCents)}`, otherInsight)] : []),
  ];
  const totals = d.costs?.all30Equivalent || {};
  const detail = overviewGroup("Cursor 累计 · 所有已采集账号", [
    overviewKv("今日总 Token", overviewTokens(d.tokens?.today?.total)),
    overviewKv("近 30 天总 Token", overviewTokens(d.tokens?.d30?.total)),
    overviewKv("近 30 天模型美元等值", formatUsd(totals.equivalentCostCents)),
    overviewKv("近 30 天已采集请求", formatInteger(d.eventCount)),
  ], overviewNotes("请求、模型、趋势、小票和导出累计包含新旧账号历史；下方额度只表示当前登录账号，不能跨账号相加。")) + [
    models ? overviewGroup(`当前账号 · ${shared ? "共享周额度" : "Cursor 模型"} · ${models.hint || "Grok / Composer"}`, [
      overviewKv(shared ? "模型等值已用 / 反推周额度" : "已用 / 套餐额度", `${formatUsd(modelsQuota.usedCents)} <em>/ ${modelsQuota.inferredTotalCents == null ? "待反推" : `${shared ? "≈" : ""}${formatUsd(modelsQuota.inferredTotalCents)}`}</em>`),
      overviewKv(shared ? "等效剩余额度（估算）" : "剩余额度", `${shared && modelsQuota.inferredRemainingCents != null ? "≈" : ""}${formatUsd(modelsQuota.inferredRemainingCents)}`),
      overviewKv("本周期 API 等效", formatUsd(modelsCost.equivalentCostCents)),
      shared && overviewKv("本周期 Cursor 实际计费", d.usageStatus?.available === false ? "—" : formatUsd(d.costs?.cycleCents)),
      shared && overviewKv("服务端原始额度账本", `${formatUsd(models.quotaEstimate?.usedCents)} <em>/ ${formatUsd(models.quotaEstimate?.packageTotalCents)}</em>`),
      overviewKv("总 Token / 有效", `${formatTokens(models.tokens?.total)} <em>/ ${formatTokens(models.tokens?.effective)}</em>`),
      modelsInsight && overviewKv("耗尽预测", escapeHtml(forecastText(modelsInsight))),
    ], overviewCostParts(modelsCost) + overviewNotes(models.message,
      shared ? `等效周额度 = 本周已采集 Included Cursor 模型等值 ÷ 服务端已用比例；金额按官方模型价格反推，百分比和重置仍来自服务端。估算假设共享池消耗来自已采集的 Cursor 请求；其它产品、其它设备、模型组合或速度变化会影响结果。三方模型使用额外 credits，实际计费独立展示。${modelsQuota.unknownFastCount ? "未知速度暂按普通价，确认 Fast 后反推金额会更新。" : ""}${modelsQuota.estimateStatus === "other-shared-product-usage" ? "本周发现其它产品共享用量，等效总额暂无法反推。" : ""}${modelsQuota.stale ? `金额保留上次估算，采样 ${formatDateTime(modelsQuota.sampledAt)}。` : ""}` : "",
      d.usageStatus?.error ? `${d.usageStatus.error} · 账单原采样 ${d.usageStatus.sampledAt ? formatDateTime(d.usageStatus.sampledAt) : "尚未成功"}` : "")) : "",
    shared ? overviewGroup("额外用量 · 服务端月汇总", [
      overviewKv("额外用量已计", formatUsd(d.onDemand?.usedCents)),
      overviewKv("credits 已用", formatUsd(d.onDemand?.creditsUsedCents)),
      overviewKv("月度额外用量上限", formatUsd(d.onDemand?.limitCents)),
      overviewKv("预付 credits 余额", "—"),
    ], overviewNotes("月汇总是账号级数据，可能包含 Grok 等其它产品；当前未采集预付余额，未设置的上限保持未知。")) : "",
    other ? overviewGroup(`三方模型 · ${other.hint || "Claude / GPT 等"}`, [
      overviewKv("官方已计 / 套餐额度", `${formatUsd(included.used)} <em>/ ${formatUsd(included.limit ?? otherQuota.packageTotalCents)}</em>`),
      overviewKv("第三方模型 API 等效", formatUsd(otherCost.equivalentCostCents)),
      overviewKv(`按 ${formatCursorPct(other.percentUsed)} 反推池总额`, formatUsd(otherQuota.inferredTotalCents)),
      overviewKv("总 Token / 有效", `${formatTokens(other.tokens?.total)} <em>/ ${formatTokens(other.tokens?.effective)}</em>`),
      otherInsight && overviewKv("耗尽预测", escapeHtml(forecastText(otherInsight))),
    ], overviewCostParts(otherCost) + overviewNotes(d.onDemand?.enabled ? `按需已用 ${formatUsd(d.onDemand.usedCents)}${d.onDemand.limitCents != null ? ` · 上限 ${formatUsd(d.onDemand.limitCents)}` : ""}` : "")) : "",
  ].join("");
  const reset = formatQuotaReset(models?.resetsAt ?? (shared ? null : d.billingCycleEnd));
  return {
    source: "cursor", name: "Cursor", sub: [d.planName, reset || (shared ? "周重置时间未知" : "账单周期")].filter(Boolean).join(" · "),
    chips: overviewStatusChips(d.sourceStatus?.cursor, d.usageStatus?.error ? [overviewChip("账单滞后", "warning", d.usageStatus.error)] : []),
    metric: overviewTokens(d.tokens?.today?.total),
    body: windows.map(overviewWindowHtml).join(""), detail,
  };
}

function overviewCodex(d) {
  const codex = d.codex;
  if (!codex) return null;
  const windows = codexQuotaWindows(codex);
  const insights = quotaInsightsForDisplay(d);
  const pending = insights.filter((item) => item.pending && String(item.id).startsWith("codex-"));
  const cost = codex.apiEquivalent || {};
  const rows = windows.map((quota) => {
    const used = Math.min(100, Math.max(0, Number(quota.usedPercent) || 0));
    return {
      quota,
      label: quota.name || (quota.windowMinutes ? `${quota.windowMinutes} 分钟额度` : "额度窗口"),
      used,
      remaining: finiteOrNull(quota.percentRemaining) ?? Math.max(0, 100 - used),
      sub: quota.expired ? "已重置 · 等待新请求同步" : formatQuotaReset(quota.resetsAt) || "等待重置时间",
      insight: insights.find((item) => item.id === `codex-${Number(quota.windowMinutes)}`),
    };
  });
  const cells = rows.concat(pending.map((insight) => ({ label: insight.label.replace(/^Codex\s*/, ""), state: "pending", sub: "保留窗口 · 等待下次响应同步" })));
  const windowGroups = rows.map((row) => {
    const estimate = row.quota.quotaEstimate;
    return overviewGroup(row.label, [
      estimate?.estimateStatus === "local-dollar-usage"
        && overviewKv("按累计美元消耗剩余", `${formatUsd(estimate.inferredRemainingCents)} <em>/ ${formatUsd(estimate.inferredTotalCents)}</em>`),
      overviewKv("耗尽预测", escapeHtml(forecastText(row.insight))),
    ]);
  }).join("");
  const detail = windowGroups + overviewGroup("本周期", [
    overviewKv("短周期总 Token / 有效", `${formatTokens(codex.tokens?.period?.total)} <em>/ ${formatTokens(codex.tokens?.period?.effective)}</em>`),
    overviewKv("本周期本地成本（假设价格）", formatUsdRange(cost.equivalentCostLowCents, cost.equivalentCostHighCents)),
  ], overviewCostParts(cost) + overviewNotes(
    "Pro5x 周额度按 $500、Plus 按 $100；非官方金额。自动审批每完整 turn $0.01，输入／缓存／输出均按假设价，未知 Fast 按普通。余额按官方百分比折算，与本地累计成本分别展示。",
    `${codex.periodLabel || "当前周期"} · ${formatInteger(codex.eventCount)} 次 · tier：服务端 ${formatInteger(codex.tierEvidence?.response)} / 本地 ${formatInteger(codex.tierEvidence?.local)} / 未知 ${formatInteger(codex.tierEvidence?.unknown)} · ${formatInteger(codex.files)} 个本地会话文件`,
  ));
  return {
    source: "codex", name: "Codex", sub: `${codex.planName || "Codex"} · 周额度按累计美元消耗计算`,
    chips: overviewStatusChips(d.sourceStatus?.codex),
    metric: overviewTokens(codex.tokens?.today?.total),
    body: cells.length ? cells.map(overviewWindowHtml).join("") : `<p class="ov-empty">当前套餐额度窗口暂不可用</p>`,
    detail,
  };
}

function overviewClaude(d) {
  const claude = d.claude;
  if (!claude) return null;
  const quota = claude.quota;
  const windows = claudeQuotaWindows(claude);
  const insights = quotaInsightsForDisplay(d);
  const costs = claude.costs || {};
  const rows = windows.map((window) => {
    const used = Math.min(100, Math.max(0, Number(window.usedPercent) || 0));
    const range = window.resetEstimated !== false && window.resetsLow && window.resetsHigh
      ? `推算重置区间 ${formatQuotaReset(window.resetsLow).replace(/ 重置$/, "")} – ${formatQuotaReset(window.resetsHigh)}` : "";
    return {
      window, used, label: window.name, remaining: Math.max(0, 100 - used),
      sub: window.expired ? "已重置 · 等待新采样"
        : window.resetsAt ? `${window.resetEstimated === false ? "" : "约 "}${formatQuotaReset(window.resetsAt)}` : "重置时间待推算",
      title: range,
      insight: insights.find((item) => item.id === `claude-${Number(window.windowMinutes)}`),
    };
  });
  const windowGroups = rows.map((row) => {
    const estimate = row.window.quotaEstimate || {};
    return overviewGroup(row.label, [
      overviewKv("剩余 / 容量（拟合）", estimate.inferredTotalCents
        ? `≈${formatUsd(estimate.inferredRemainingCents)} <em>/ ${formatUsd(estimate.inferredTotalCents)}（${formatUsd(estimate.inferredTotalLowCents)}–${formatUsd(estimate.inferredTotalHighCents)}）</em>`
        : "<em>数据不足，继续采样中</em>", "按本机 Claude Code 花费与额度变化拟合，已剔除混入其他来源用量的时段"),
      estimate.localPercent != null && estimate.otherPercent != null && !row.window.expired
        && overviewKv("本机 Claude Code / 其他来源", `≈${formatPct(Math.min(row.used, estimate.localPercent))} <em>/ ≈${formatPct(estimate.otherPercent)}</em>`, "其他来源：Cowork、claude.ai 网页、其他设备等；按拟合容量推算"),
      overviewKv("耗尽预测", escapeHtml(forecastText(row.insight))),
      row.title && overviewKv("推算重置区间", escapeHtml(row.title.replace(/^推算重置区间 /, ""))),
      overviewKv("采样", escapeHtml(`${row.window.source === "statusline" ? "Claude Code 状态栏" : "桌面版采样"} · ${timeAgo(row.window.sampledAt)}${row.window.stale ? " · 数据可能滞后" : ""}`)),
    ]);
  }).join("");
  const fit = quota?.fit || {};
  const quotaNote = windows.length
    ? `额度为整个账号的用量（含 Cowork、网页、其他设备），按各窗口最新观测显示。Claude Code 状态栏随会话返回额度及官方重置时间；桌面版每 15 分钟采样，重置时间为推算。空闲或未触发状态栏时不会获得新的状态栏观测。美元容量为拟合：近 ${formatInteger(fit.lookbackDays)} 天、${formatInteger(fit.intervals)} 个采样区间，剔除 ${formatInteger(fit.excludedIntervals)} 个混入其他来源的区间。${quota.stale ? `最近采样 ${timeAgo(quota.sampledAt)}，等待来源更新` : `最近采样 ${timeAgo(quota.sampledAt)}`}。`
    : "";
  const emptyReason = quota?.readError ? `读取失败：${quota.readError}` : "等待 Claude Code 状态栏返回额度，或 Claude 桌面版写入采样";
  const extraChips = [];
  if (quota?.readError) extraChips.push(overviewChip("读取失败", "danger", quota.readError));
  else if (quota?.stale) extraChips.push(overviewChip("采样滞后", "warning", `最近采样 ${timeAgo(quota.sampledAt)}，等待来源更新`));
  const detail = windowGroups
    + overviewGroup("本机花费（API 标价等效）", [
      overviewKv("今日", `${formatUsd(costs.today?.equivalentCostCents)} <em>· ${formatTokens(claude.tokens?.today?.total)} Token · 有效 ${formatTokens(claude.tokens?.today?.effective)} · ${formatInteger(claude.requests?.today)} 次</em>`),
      overviewKv("近 5 小时", `${formatUsd(costs.h5?.equivalentCostCents)} <em>· ${formatTokens(claude.tokens?.h5?.total)} Token</em>`),
      overviewKv("近 7 天", `${formatUsd(costs.d7?.equivalentCostCents)} <em>· ${formatInteger(claude.requests?.d7)} 次</em>`),
      overviewKv("近 30 天", formatUsd(costs.d30?.equivalentCostCents)),
    ], overviewCostParts(costs.d7) + overviewNotes(
      quotaNote,
      "金额为 API 标价等效；Pro／Max 订阅不按此扣费，仅用于和额度百分比对照拟合。",
      `${formatInteger(claude.files)} 个本地会话文件（含子代理） · 计价覆盖 ${formatPct(costs.d30?.coveragePercent ?? 100)}`,
    ));
  return {
    source: "claude", name: "Claude Code", sub: "本机会话 · 按 Anthropic 官方标价估算",
    chips: overviewStatusChips(d.sourceStatus?.claude, extraChips),
    metric: overviewTokens(claude.tokens?.today?.total),
    body: rows.length ? rows.map(overviewWindowHtml).join("")
      : `<p class="ov-empty" title="${escapeHtml(quota?.file || "")}">尚无 Claude 额度采样；${escapeHtml(emptyReason)}</p>`,
    detail,
  };
}

function overviewDevin(d) {
  const devin = d.devin;
  if (!devin) return null;
  const subscription = devin.subscription || {};
  const windows = (devin.quota?.windows || []).map((w) => ({
    label: w.name, used: w.usedPercent, remaining: w.percentRemaining,
    state: w.expired ? "expired" : null,
    sub: w.expired ? "已重置 · 等待新采样" : formatQuotaReset(w.resetsAt) || "重置时间未知",
    insight: overviewInsight(d, `devin-${w.windowMinutes}`),
  }));
  const error = subscription.error || devin.scanErrors?.[0];
  const chips = overviewStatusChips(d.sourceStatus?.devin?.ok === false ? d.sourceStatus.devin : { cached: subscription.cached },
    error ? [overviewChip("异常", "danger", error)] : []);
  const detail = overviewGroup("", [
    overviewKv("今日 Token", `${formatTokens(devin.tokens?.today?.total)} <em>· ${formatInteger(devin.requests?.today)} 次</em>`),
    overviewKv("近 30 天 Token", formatTokens(devin.tokens?.month?.total)),
    overviewKv("近 30 天 API 等值估算", formatUsd(devin.costs?.month?.equivalentCostCents)),
    ...Object.entries(subscription.credits || {}).map(([key, value]) => overviewKv(devinCreditLabel(key), value === -1 ? "不限 / 不按 credits 计费" : formatInteger(value))),
  ], overviewNotes(
    "额度包含整个账号；Token 来自本机 CLI。SWE-2 按官方原价展示等值费用，免费活动期间水位遵循服务端实际扣费，恢复收费后自动跟随。其他缺少单价的模型保持未计价；速度证据缺失时显示未知。",
    `${subscription.sampledAt ? `额度采样 ${formatDateTime(subscription.sampledAt)}${subscription.cached ? " · 缓存" : ""}` : "额度待同步"} · 计价覆盖 ${formatPct(devin.costs?.month?.coveragePercent ?? 100)}`,
    error,
  ));
  return {
    source: "devin", name: "Devin", sub: `${devin.planName || "Devin"} · 账户订阅额度`, chips,
    metric: overviewTokens(devin.tokens?.today?.total),
    body: windows.length ? windows.map(overviewWindowHtml).join("") : `<p class="ov-empty">额度待同步</p>`,
    detail,
  };
}

function overviewKimi(d) {
  const kimi = d.kimi;
  if (!kimi) return null;
  const subscription = kimi.subscription || {};
  const windows = (kimi.quota?.windows || []).map((w) => ({
    label: w.name, used: w.usedPercent, remaining: w.percentRemaining,
    state: w.expired ? "expired" : null,
    sub: w.expired ? "已重置 · 等待新采样" : formatQuotaReset(w.resetsAt) || "重置时间未知",
    insight: overviewInsight(d, w.id),
  }));
  const error = subscription.error || kimi.scanErrors?.[0];
  const chips = overviewStatusChips(d.sourceStatus?.kimi?.ok === false ? d.sourceStatus.kimi : { cached: subscription.cached },
    error ? [overviewChip("异常", "danger", error)] : []);
  const detail = overviewGroup("", [
    overviewKv("今日 Token", `${formatTokens(kimi.tokens?.today?.total)} <em>· ${formatInteger(kimi.requests?.today)} 次</em>`),
    overviewKv("近 30 天 Token", formatTokens(kimi.tokens?.month?.total)),
    overviewKv("近 30 天 API 等值估算", kimi.costs?.month?.pricedEvents > 0 ? formatUsd(kimi.costs.month.equivalentCostCents) : "未计价"),
  ], overviewNotes(
    "额度来自 Kimi 官方服务端，包含整个账号；Token 仅统计本机有用量证据的请求。K3.1 Pro、K3、K2.7 Code、K2.6 及已核实的高速型号按官方 API 原价等值估算，合计仅含已计价请求；K2.8 Preview 或未知费率保持未计价。实际账单与美元额度容量未知，不按模型等值反推订阅扣减。",
    `${subscription.sampledAt ? `额度采样 ${formatDateTime(subscription.sampledAt)}${subscription.cached ? " · 缓存" : ""}` : "额度待同步"} · 计价覆盖 ${formatPct(kimi.costs?.month?.coveragePercent ?? 100)}`,
    error,
  ));
  return {
    source: "kimi", name: "Kimi Code", sub: `${kimi.planName || "Kimi Code"} · 账户订阅额度`, chips,
    metric: overviewTokens(kimi.tokens?.today?.total),
    body: windows.length ? windows.map(overviewWindowHtml).join("") : `<p class="ov-empty">额度待同步</p>`,
    detail,
  };
}

function overviewDeepseek(d) {
  const deepseek = d.deepseek;
  if (!deepseek) return null;
  const wallet = deepseek.balance;
  const balances = wallet?.balances || [];
  const chips = [];
  if (wallet?.error) chips.push(overviewChip("余额异常", "danger", wallet.error));
  else if (wallet?.cached) chips.push(overviewChip("缓存", "warning", "余额来自上次成功查询"));
  const body = balances.length ? balances.map((balance) => `<div class="ov-window ov-balance">
      <div class="ov-window-copy">
        <span>${escapeHtml(balance.currency)} 余额</span>
        <b>${formatBalance(balance.total, balance.currency)}</b>
        <small>充值 ${formatBalance(balance.toppedUp, balance.currency)} · 赠送 ${formatBalance(balance.granted, balance.currency)}</small>
      </div>
      <button type="button" class="ov-link" data-ov-balance="${escapeHtml(balance.currency)}" title="在水位页查看 ${escapeHtml(balance.currency)} 余额趋势">趋势</button>
    </div>`).join("") : `<p class="ov-empty">${escapeHtml(wallet?.error || "账户余额待同步")}</p>`;
  const history = deepseek.historyImport;
  const detail = overviewGroup("", [
    overviewKv("今日 Token", `${formatTokens(deepseek.tokens?.today?.total)} <em>· ${formatInteger(deepseek.requests?.today)} 次</em>`),
    overviewKv("近 30 天 Token", formatTokens(deepseek.tokens?.month?.total)),
    history && overviewKv("已补官方历史", `${formatInteger(history.requests)} 次 <em>· ${formatTokens(history.tokens)} Token${(history.costs || []).map((cost) => ` · 实际消费 ${formatBalance(cost.amount, cost.currency)}`).join("")}</em>`),
  ], overviewNotes(
    `${wallet?.sampledAt ? `余额采样 ${formatDateTime(wallet.sampledAt)} · ` : ""}${formatInteger(deepseek.files)} 个本机会话文件`,
    wallet?.error,
    deepseek.scanErrors?.[0],
    `${history ? "历史 Token 来自官方账户日汇总，包含其他客户端调用；已覆盖日期不重复累计本机 Harness 记录。" : "Token 来自本机 Harness；余额包含整个账户的消费与充值。"}水位页可按日、周、月、年查看余额变化。`,
  ));
  return {
    source: "deepseek", name: "DeepSeek Harness", sub: "API 按量计费 · 账户余额", chips,
    metric: overviewTokens(deepseek.tokens?.today?.total), body, detail,
  };
}

function trendSum(series, key) {
  return (Array.isArray(series) ? series : []).reduce((sum, item) => sum + (Number(item?.[key]) || 0), 0);
}

function overviewHeroHtml(d) {
  const today = d.combined?.tokens?.today || {};
  const hour = d.combined?.tokens?.h1 || {};
  const all = d.sources?.all;
  const series = Array.isArray(all?.trends?.day) ? all.trends.day : [];
  const costKnown = series.length > 0 && all?.costAvailable !== false;
  const coverage = Number(all?.costCoveragePercent);
  const partial = costKnown && Number.isFinite(coverage) && coverage < 100;
  const now = Date.now();
  const peak = Math.max(0, ...series.map((item) => Number(item.total) || 0));
  const bars = series.map((item, index) => {
    const value = Number(item.total) || 0;
    const height = peak > 0 && value > 0 ? Math.max(2, (value / peak) * 34) : 1.2;
    const state = item.start > now ? "future" : item.end > now ? "current" : value > 0 ? "" : "idle";
    return `<rect class="${state}" x="${index * 10 + 1.5}" y="${(36 - height).toFixed(2)}" width="7" height="${height.toFixed(2)}" rx="1.5"><title>${escapeHtml(item.label || "")} · ${formatTokens(value)} Token</title></rect>`;
  }).join("");
  const shares = OVERVIEW_SOURCES.map((source) => ({ source, value: trendSum(d.sources?.[source]?.trends?.day, "total") }))
    .filter((item) => item.value > 0);
  const shareTotal = shares.reduce((sum, item) => sum + item.value, 0);
  let offset = 0;
  const shareBar = shares.map((item) => {
    const width = (item.value / shareTotal) * 100;
    const rect = `<rect class="${item.source}" x="${offset.toFixed(3)}" y="0" width="${width.toFixed(3)}" height="4"/>`;
    offset += width;
    return rect;
  }).join("");
  const shareLegend = shares.sort((a, b) => b.value - a.value).map((item) =>
    `<span class="${item.source}"><i></i>${escapeHtml(OVERVIEW_SHORT_NAMES[item.source])}<b>${Math.round((item.value / shareTotal) * 100)}%</b></span>`).join("");
  return `<section class="ov-hero" aria-label="今日用量">
    <div class="ov-hero-top">
      <div class="ov-hero-main">
        <span>今日总 Token<small>含缓存</small></span>
        <strong>${formatTokens(today.total)}</strong>
      </div>
      <div class="ov-hero-cost"${partial ? ` title="部分请求缺少单价，未计入；30 天计价覆盖 ${formatPct(coverage)}"` : ""}>
        <span>今日美元等效</span>
        <b>${costKnown ? `${partial ? "≈" : ""}${formatUsd(trendSum(series, "equivalentCostCents"))}` : "—"}</b>
      </div>
    </div>
    <div class="ov-hero-stats">
      <span>有效<b>${formatTokens(today.effective)}</b></span>
      <span>读缓存<b>${formatTokens(today.cacheRead)}</b></span>
      <span>写缓存<b>${formatTokens(today.cacheWrite)}</b></span>
      <span>近 1 小时<b>${formatTokens(hour.total)}</b></span>
    </div>
    ${series.length ? `<svg class="ov-spark" viewBox="0 0 240 36" preserveAspectRatio="none" role="img" aria-label="今日每小时总 Token">${bars}</svg>
    <div class="ov-spark-axis"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>` : ""}
    ${shareTotal > 0 ? `<svg class="ov-share" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">${shareBar}</svg>
    <div class="ov-share-legend" aria-label="今日各来源 Token 占比">${shareLegend}</div>` : ""}
  </section>`;
}

function overviewRecentHtml(d) {
  const last = d.combined?.lastEvent || d.lastEvent;
  if (!last) return `<p class="ov-recent ov-empty">本周期还没有可显示的用量事件</p>`;
  const tokens = last.tokens || {};
  const parts = [
    ["input", "输入", Number(tokens.input) || 0, null],
    ["cache-write", "写缓存", Number(tokens.cacheWrite) || 0, last.cacheWriteCostCents],
    ["cache-read", "读缓存", Number(tokens.cacheRead) || 0, last.cacheReadCostCents],
    ["output", "输出", Number(tokens.output) || 0, null],
  ];
  const total = parts.reduce((sum, part) => sum + part[2], 0);
  const effective = parts[0][2] + parts[3][2];
  let offset = 0;
  const bar = total > 0 ? parts.map(([key, , value]) => {
    const width = (value / total) * 100;
    const rect = `<rect class="${key}" x="${offset.toFixed(3)}" y="0" width="${width.toFixed(3)}" height="4"/>`;
    offset += width;
    return rect;
  }).join("") : "";
  return `<section class="ov-recent" aria-label="最近一次调用">
    <div class="ov-recent-head">
      ${overviewLogo(last.source || "cursor")}
      <span class="ov-source-title"><b>${escapeHtml(window.ModelDisplay.format(last))}</b><small>${sourceName(last.source)} · ${escapeHtml(timeAgo(last.at))}</small></span>
      <span class="ov-head-metric"><b>${last.equivalentCostCents == null ? "—" : formatUsd(last.equivalentCostCents)}</b><small>${last.equivalentCostCents == null ? "价格不可用" : "美元等效"}</small></span>
    </div>
    <svg class="ov-share ov-composition" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">${bar}</svg>
    <div class="ov-share-legend ov-composition-legend">
      <span class="total">总<b>${formatTokens(total)}</b></span>
      <span class="total">有效<b>${formatTokens(effective)}</b></span>
      ${parts.map(([key, label, value, cents]) => `<span class="${key}"><i></i>${label}<b>${formatTokens(value)}</b>${cents == null ? "" : `<em>${formatUsd(cents)}</em>`}</span>`).join("")}
    </div>
  </section>`;
}

function renderOverview(d) {
  renderVerification(d?.verification);
  if (!d) return;
  const items = [overviewCursor(d), overviewCodex(d), overviewClaude(d), overviewDevin(d), overviewKimi(d), overviewDeepseek(d)];
  const missing = OVERVIEW_SOURCES.filter((_source, index) => !items[index]);
  const html = `${overviewHeroHtml(d)}
    <h3 class="ov-label ov-label-quota">额度与余额<small>点击卡片查看明细</small></h3>
    <div class="ov-sources">
      ${items.filter(Boolean).map(overviewSourceHtml).join("")}
      ${missing.length ? `<section class="ov-missing" aria-label="未连接的来源">${missing.map((source) =>
        `<div>${overviewLogo(source)}<span><b>${escapeHtml(sourceName(source))}</b><small>${escapeHtml(OVERVIEW_MISSING_HINTS[source])}</small></span></div>`).join("")}</section>` : ""}
    </div>
    <h3 class="ov-label ov-label-recent">最近一次调用</h3>
    ${overviewRecentHtml(d)}`;
  if (html === overviewHtml) return;
  overviewHtml = html;
  $("overviewRoot").innerHTML = html;
}

let verificationBusy = false;
function renderVerification(state) {
  if (!$('verificationStatus') || verificationBusy) return;
  const attempt=state?.lastAttempt, good=state?.lastSuccess;
  const quota=good?.snapshots?.find(s=>s.limitId === 'codex');
  const week=[quota?.primary,quota?.secondary].find(w=>w?.windowDurationMins === 10080);
  $('verificationStatus').textContent = `后台约每 ${Math.round((state?.intervalMs || 15000)/1000)} 秒主动查询${state?.active ? ' · 实验记录中' : ' · 未标记实验'}${week ? ` · 最近主动查询剩余 ${100-week.usedPercent}%` : ''}${good ? ` · ${new Date(good.responseReceivedAt).toLocaleTimeString('zh-CN')}` : ''}${attempt && !attempt.ok ? ` · ${attempt.error}（保留失败记录）` : ''}`;
  $('verificationPanel').querySelector('[data-verification="start"]').disabled=Boolean(state?.active);
  $('verificationPanel').querySelector('[data-verification="stop"]').disabled=!state?.active;
}
$('verificationPanel').addEventListener('click',async event=>{
  const button=event.target.closest('[data-verification]');
  if(!button || verificationBusy)return;
  if(!window.widget.verification){$('verificationStatus').textContent='预览模式不执行账户查询';return;}
  verificationBusy=true;
  $('verificationPanel').querySelectorAll('button').forEach(b=>b.disabled=true);
  $('verificationStatus').textContent='正在处理…';
  let message=null;
  try {
    const result=await window.widget.verification(button.dataset.verification);
    if(button.dataset.verification==='export')message=result.canceled?'已取消导出':`已导出：${result.filePath}`;
    else if(snapshot.data)snapshot.data.verification=result;
  } catch(error){message=error.message || '操作失败';}
  finally {
    verificationBusy=false;
    $('verificationPanel').querySelectorAll('button').forEach(b=>b.disabled=false);
    renderVerification(snapshot.data?.verification);
    if(message)$('verificationStatus').textContent=message;
    if(button.dataset.verification!=='export')window.widget.refresh();
  }
});

function devinCreditLabel(key) {
  return ({ availablePromptCredits: "可用 Prompt credits", usedPromptCredits: "已用 Prompt credits",
    availableFlowCredits: "可用 Flow credits", usedFlowCredits: "已用 Flow credits",
    availableFlexCredits: "可用 Flex credits", usedFlexCredits: "已用 Flex credits",
    overageBalanceMicros: "额外余额（百万分之一美元）", acuConsumed: "已用 ACU", acuLimit: "ACU 上限" })[key] || key;
}

const precisionNotes = {
  coarse: "只按基础模型合并，Fast 与 thinking effort 均不拆分。",
  speed: "同一模型拆分标准 / Fast，thinking effort 仍合并。",
  exact: "Fast 与每一种 thinking effort 都作为独立型号统计。",
};

const MODEL_PARTS = [
  { field: "input", label: "输入", className: "input", cost: "inputCostCents" },
  { field: "cacheWrite", label: "写缓存", className: "cache-write", cost: "cacheWriteCostCents" },
  { field: "cacheRead", label: "读缓存", className: "cache-read", cost: "cacheReadCostCents" },
  { field: "output", label: "输出", className: "output", cost: "outputCostCents" },
];
const MODEL_PALETTE = ["#7fe0b6", "#8fc8ff", "#f3c277", "#c9a4ff", "#f0a488", "#6fd6d9", "#f28bc0", "#a6df7a", "#8c97ff", "#e8d57a"];
const modelExpanded = new Set();
let modelViewKey = "";
let modelListHtml = "";

function modelPaletteColor(index) {
  return index < MODEL_PALETTE.length ? MODEL_PALETTE[index] : `hsl(${(index * 137.508) % 360} 55% 66%)`;
}

function modelLogoHtml(model) {
  const brand = window.ReceiptModel?.provider(model);
  const icon = brand && window.ReceiptBrandIcons?.[brand];
  return `<span class="md-logo ${brand || "unknown"}" aria-hidden="true">${icon ? `<img src="${icon}" alt="">` : escapeHtml(String(model || "?").slice(0, 1).toUpperCase())}</span>`;
}

function modelBarHtml(row, max) {
  const total = Math.max(0, Number(row.total) || 0);
  const parts = MODEL_PARTS.map((part) => ({ ...part, value: Math.max(0, Number(row[part.field]) || 0) }));
  const sum = parts.reduce((acc, part) => acc + part.value, 0);
  const scale = max > 0 ? 100 / max : 0;
  let x = 0;
  const segments = sum > 0
    ? parts.map((part) => {
      const width = part.value * (total / sum) * scale;
      const rect = `<rect class="${part.className}" x="${x.toFixed(3)}" y="0" width="${width.toFixed(3)}" height="6"/>`;
      x += width;
      return rect;
    }).join("")
    : `<rect class="total" x="0" y="0" width="${(total * scale).toFixed(3)}" height="6"/>`;
  return `<svg class="md-bar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><g class="md-bar-fill">${segments}</g></svg>`;
}

function modelRowHtml(row, { key, max, sum, precision, costAvailable }) {
  const label = window.ModelDisplay.format(row, { precision });
  const open = modelExpanded.has(key);
  const share = sum > 0 ? (Math.max(0, Number(row.total) || 0) / sum) * 100 : 0;
  const cost = costAvailable ? formatUsd(row.costCents) : "未计价";
  const inputs = (Number(row.input) || 0) + (Number(row.cacheRead) || 0) + (Number(row.cacheWrite) || 0);
  const cells = MODEL_PARTS.map((part) => `<span class="${part.className}"><small><i></i>${part.label}</small><b>${formatTokens(row[part.field])}</b><em>${formatUsd(row[part.cost])}</em></span>`).join("")
    + `<span><small>推理 Token</small><b>${formatTokens(row.reasoning)}</b><em>含在输出中</em></span>`
    + `<span><small>缓存命中率</small><b>${inputs > 0 ? formatPct(((Number(row.cacheRead) || 0) / inputs) * 100) : "—"}</b><em>读缓存 / 全部输入</em></span>`
    + `<span><small>API 等效合计</small><b>${cost}</b><em>${formatInteger(row.count)} 次请求</em></span>`
    + (row.unallocatedCostCents ? `<span><small>未拆分费用</small><b>${formatUsd(row.unallocatedCostCents)}</b><em>无法归入四类</em></span>` : "");
  return `<article class="md-row${open ? " open" : ""}">
    <button type="button" class="md-row-head" data-md-toggle="${escapeHtml(key)}" aria-expanded="${open}" title="${escapeHtml(label)} · 展开或收起明细">
      ${modelLogoHtml(row.name || row.label)}
      <span class="md-name"><b>${escapeHtml(label)}</b><small>${formatInteger(row.count)} 次 · 有效 ${formatTokens(row.effective)} · 占 ${share < 0.1 && share > 0 ? "&lt;0.1" : share.toFixed(1)}%</small></span>
      <span class="md-value"><b>${formatTokens(row.total)}</b><small class="${costAvailable ? "" : "unpriced"}">${cost}</small></span>
    </button>
    ${modelBarHtml(row, max)}
    <div class="md-detail">${cells}</div>
  </article>`;
}

function renderModels(d) {
  const precision = settings.modelPrecision || "coarse";
  const source = settings.dataSource || "all";
  const donut = settings.modelView === "donut";
  $("modelList").hidden = donut;
  $("modelDonutPanel").hidden = !donut;
  document.querySelectorAll("[data-model-view]").forEach((button) => {
    const selected = (button.dataset.modelView === "donut") === donut;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll("[data-precision]").forEach((button) => {
    button.classList.toggle("active", button.dataset.precision === precision);
  });
  document.querySelectorAll("[data-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.source === source);
  });
  const activeUsage = modelUsage?.key === settings.modelRange ? modelUsage : null;
  const view = activeUsage?.sources?.[source] || activeUsage?.sources?.all;
  if (!view) {
    const option = $("modelRangeSelect").selectedOptions[0];
    $("modelCount").textContent = "读取中";
    $("modelSubtitle").textContent = `${option?.textContent || "所选范围"} · 正在聚合持久化历史`;
    modelListHtml = "";
    modelViewKey = "";
    $("modelList").innerHTML = `<div class="empty-state md-loading">正在计算模型用量…</div>`;
    $("modelDonutContent").innerHTML = `<div class="empty-state md-loading">正在计算模型用量…</div>`;
    $("modelDonutNote").textContent = "";
    return;
  }
  const viewKey = [source, precision, settings.modelRange, donut ? `donut:${settings.modelMetric}` : "list"].join("|");
  const animate = viewKey !== modelViewKey && !reducedMotion() && !document.hidden;
  modelViewKey = viewKey;
  $("modelCount").textContent = `${formatInteger(view.eventCount)} 次`;
  $("modelSubtitle").textContent = `${view.label || "全部"} · ${view.periodLabel || "当前周期"} · 按总 Token（含缓存）排序`;
  const unknownSpeed = ["all", "codex"].includes(source) ? donut ? " 环状图中 Codex 速度未知的请求并入非 Fast；原始记录不变。" : " Codex 优先持久化服务端响应 service_tier；抓不到响应时回退到本地请求记录，旧记录可能显示速度未知。" : "";
  $("precisionNote").textContent = precisionNotes[precision] + unknownSpeed;
  if (donut) { renderModelDonut(activeUsage, view, animate); return; }
  const rows = (view.modelBreakdowns?.[precision] || []).slice()
    .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
  const max = Math.max(1, ...rows.map((row) => Number(row.total) || 0));
  const sum = rows.reduce((acc, row) => acc + Math.max(0, Number(row.total) || 0), 0);
  const legend = `<div class="md-legend" aria-hidden="true">${MODEL_PARTS.map((part) => `<span class="${part.className}"><i></i>${part.label}</span>`).join("")}<small>条长为总 Token，相对第一名</small></div>`;
  const html = rows.length
    ? legend + rows.map((row) => modelRowHtml(row, {
      key: `${precision}:${JSON.stringify([row.name || row.label, row.fastKnown === false ? null : Boolean(row.fast), row.effort || ""])}`,
      max, sum, precision, costAvailable: view.costAvailable,
    })).join("")
    : `<div class="empty-state">所选范围暂无模型明细</div>`;
  if (!animate && html === modelListHtml) return;
  modelListHtml = html;
  $("modelList").classList.toggle("animate", animate);
  $("modelList").innerHTML = html;
}

let modelDonutState = null;
function modelColor(key) {
  let hash = 0;
  for (const char of key) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 65% 68%)`;
}
function renderModelDonut(usage, view, animate = false) {
  const metric = ["total", "effective", "costCents"].includes(settings.modelMetric) ? settings.modelMetric : "total";
  const label = metric === "costCents" ? "美元等效" : metric === "effective" ? "有效 Token" : "总 Token";
  const format = metric === "costCents" ? formatUsd : formatTokens;
  const result = window.UsageCharts.modelSlices(usage.sources, { source: settings.dataSource, precision: settings.modelPrecision, metric });
  modelDonutState = { ...result, metric, label };
  document.querySelectorAll("[data-model-metric]").forEach((button) => button.classList.toggle("active", button.dataset.modelMetric === metric));
  $("modelSubtitle").textContent = `${view.label || "全部"} · ${view.periodLabel || "当前周期"} · ${label}占比`;
  const coverage = Number(view.costCoveragePercent);
  $("modelDonutNote").textContent = `占比按${label}计算，所有模型均保留；悬停或聚焦图例查看详情。${metric === "costCents" ? ` 仅统计已知价格，计价覆盖 ${Number.isFinite(coverage) ? formatPct(coverage) : "未知"}；未计价用量不代表免费。DeepSeek 官方日账单按消费日汇率换算，本机会话为官方单价估算。` : ""}`;
  const content = $("modelDonutContent");
  content.classList.toggle("animate", animate);
  if (!result.rows.length) {
    content.innerHTML = `<div class="empty-state">所选范围暂无模型用量</div>`;
    return;
  }
  const visible = result.rows.filter((row) => row.percent > 0).length;
  const gap = visible > 1 ? 0.5 : 0;
  // Presentation attributes rather than inline styles: the CSP forbids style attributes.
  const circles = result.rows.map((row, index) => {
    if (!(row.percent > 0)) return "";
    const length = row.percent > gap * 3 ? row.percent - gap : row.percent;
    return `<circle class="md-donut-slice" data-donut-index="${index}" cx="100" cy="100" r="74" pathLength="100" fill="none" stroke="${modelPaletteColor(index)}" stroke-width="22" stroke-dasharray="${length.toFixed(3)} ${(100 - length).toFixed(3)}" stroke-dashoffset="${(-row.offset).toFixed(3)}" transform="rotate(-90 100 100)"><title>${escapeHtml(row.label)} · ${escapeHtml(format(row.value))} · ${row.percent.toFixed(2)}%</title></circle>`;
  }).join("");
  const legend = result.rows.map((row, index) => `<button type="button" class="md-donut-row" data-donut-index="${index}">
      <svg class="md-dot" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.5" fill="${modelPaletteColor(index)}"/></svg>
      ${modelLogoHtml(row.name || row.label)}
      <span class="md-name"><b>${escapeHtml(row.label)}</b><small>${formatInteger(row.count)} 次 · ${format(row.value)}</small></span>
      <strong>${row.percent.toFixed(row.percent >= 10 ? 1 : 2)}%</strong>
    </button>`).join("");
  content.innerHTML = `<div class="md-donut-visual"><svg class="md-donut-svg" viewBox="0 0 200 200" role="img" aria-label="${label}按模型分布"><circle class="md-donut-track" cx="100" cy="100" r="74" fill="none" stroke-width="22"/>${circles}</svg><div class="md-donut-center"><span id="modelDonutLabel">${label}合计</span><strong id="modelDonutValue">${format(result.total)}</strong><small id="modelDonutShare">${result.total > 0 ? `${result.rows.length} 个分组` : "暂无可计算占比的用量"}</small></div></div><div class="md-donut-legend">${legend}</div>`;
}
function highlightModelDonut(index = -1) {
  if (!modelDonutState || !$("modelDonutValue")) return;
  const row = modelDonutState.rows[index];
  const format = modelDonutState.metric === "costCents" ? formatUsd : formatTokens;
  $("modelDonutContent").querySelectorAll("[data-donut-index]").forEach((element) => {
    element.classList.toggle("muted", Boolean(row) && Number(element.dataset.donutIndex) !== index);
    element.classList.toggle("selected", Boolean(row) && Number(element.dataset.donutIndex) === index);
  });
  $("modelDonutLabel").textContent = row?.label || `${modelDonutState.label}合计`;
  $("modelDonutValue").textContent = format(row?.value ?? modelDonutState.total);
  $("modelDonutShare").textContent = row ? `${row.percent.toFixed(2)}% · ${formatInteger(row.count)} 次` : `${modelDonutState.rows.length} 个分组`;
}

async function loadModelRange(range) {
  const request = ++modelUsageRequest;
  settings.modelRange = range;
  modelUsage = null;
  window.widget.saveSettings({ modelRange: range });
  if (snapshot.data) renderModels(snapshot.data);
  try {
    const next = await window.widget.getModelUsage(range);
    if (request !== modelUsageRequest) return;
    modelUsage = next;
    if (snapshot.data) renderModels(snapshot.data);
  } catch (error) {
    if (request !== modelUsageRequest) return;
    $("modelCount").textContent = "失败";
    $("modelList").innerHTML = `<div class="empty-state">模型历史读取失败：${escapeHtml(error?.message || error)}</div>`;
    $("modelDonutContent").innerHTML = $("modelList").innerHTML;
  }
}

function formatMetric(value, metric) {
  return metric === "equivalentCostCents" ? formatUsd(value, true) : formatTokens(value);
}

function axisValue(value, metric) {
  if (metric === "equivalentCostCents") return formatUsd(value, true);
  return formatTokens(value, 0);
}

function compositionSegmentDefinitions(metric) {
  if (metric === "equivalentCostCents") {
    return [
      { key: "inputCostCents", label: "输入", className: "input" },
      { key: "cacheWriteCostCents", label: "缓存写入", className: "cache-write" },
      { key: "cacheReadCostCents", label: "缓存读取", className: "cache-read" },
      { key: "outputCostCents", label: "输出", className: "output" },
      { key: "unallocatedCostCents", label: "未拆分", className: "other" },
    ];
  }
  if (metric === "effective") {
    return [
      { key: "input", label: "输入", className: "input" },
      { key: "output", label: "输出", className: "output" },
    ];
  }
  return [
    { key: "input", label: "输入", className: "input" },
    { key: "cacheWrite", label: "缓存写入", className: "cache-write" },
    { key: "cacheRead", label: "缓存读取", className: "cache-read" },
    { key: "output", label: "输出", className: "output" },
  ];
}

function speedLaneDefinitions() {
  return [
    { id: "normal", label: "非 Fast", className: "speed-normal" },
    { id: "fast", label: "Fast", className: "speed-fast" },
  ];
}

function readTrendPath(item, path, fallback = 0) {
  let cursor = item;
  for (const key of path) {
    cursor = cursor?.[key];
  }
  const value = Number(cursor);
  return Number.isFinite(value) ? value : fallback;
}

function chartSegmentDefinitions(metric, options = {}) {
  if (options.modelBreakdown) {
    const models = [...new Set((options.series || []).flatMap((item) => Object.keys(item.models || {})))].sort();
    return models.map((model) => ({
      key: model, label: window.ModelDisplay.format(model, { precision: "coarse" }), className: "model", color: modelColor(model),
      read: (item) => Math.max(0, readTrendPath(item, ["models", model, metric])),
    }));
  }
  const breakdown = Boolean(options.breakdown);
  const speedBreakdown = Boolean(options.speedBreakdown);
  const parts = breakdown ? compositionSegmentDefinitions(metric) : [];
  const metricKey = metric === "equivalentCostCents"
    ? "equivalentCostCents"
    : metric === "effective" ? "effective" : "total";
  if (!speedBreakdown) {
    return parts.map((part) => ({
      ...part,
      read: (item) => Math.max(0, Number(item[part.key]) || 0),
    }));
  }
  return speedLaneDefinitions().flatMap((lane) => {
    const fallback = (item) => (lane.id === "normal" && !item.speed ? Math.max(0, Number(item[metricKey]) || 0) : 0);
    if (!breakdown) {
      return [{
        key: `${lane.id}-${metricKey}`,
        label: lane.label,
        className: lane.className,
        read: (item) => Math.max(0, readTrendPath(item, ["speed", lane.id, metricKey], fallback(item))),
      }];
    }
    return parts.map((part) => ({
      key: `${lane.id}-${part.key}`,
      label: `${lane.label} · ${part.label}`,
      className: `${part.className} ${lane.className}`,
      read: (item) => Math.max(0, readTrendPath(item, ["speed", lane.id, part.key], lane.id === "normal" && !item.speed ? Number(item[part.key]) || 0 : 0)),
    }));
  });
}

function chartSvg(series, metric, range, breakdown = false, speedBreakdown = false, modelBreakdown = false, animate = false) {
  if (!series?.length) return `<div class="empty-state">暂无趋势数据</div>`;
  const fullscreen = Boolean(windowState.fullscreen);
  const custom = range === "custom";
  const width = custom ? Math.max(fullscreen ? 1400 : 400, series.length * 10 + 100) : fullscreen ? 1400 : 400;
  const height = fullscreen ? 460 : 236;
  const left = fullscreen ? 76 : 45;
  const top = fullscreen ? 24 : 14;
  const plotWidth = custom || fullscreen ? width - left - 28 : 344;
  const plotHeight = fullscreen ? height - top - 76 : 170;
  const baseY = top + plotHeight;
  const stacked = breakdown || speedBreakdown || modelBreakdown;
  const segmentDefs = chartSegmentDefinitions(metric, { breakdown, speedBreakdown, modelBreakdown, series });
  const segmentValue = (item, def) => (def.read ? def.read(item) : Number(item[def.key]) || 0);
  const values = series.map((item) => stacked
    ? segmentDefs.reduce((sum, def) => sum + Math.max(0, segmentValue(item, def)), 0)
    : Math.max(0, Number(item[metric]) || 0));
  const maxValue = Math.max(...values, 1);
  const slot = plotWidth / series.length;
  const gap = custom ? 3 : fullscreen
    ? range === "month" ? 7 : range === "day" ? 12 : 32
    : range === "month" ? 2.2 : range === "day" ? 3.2 : 8;
  const barWidth = Math.max(3, slot - gap);
  const labelIndexes = custom
    ? new Set(series.map((_item, index) => index).filter((index) => index % Math.max(1, Math.ceil(85 / slot)) === 0))
    : range === "week"
    ? new Set(series.map((_item, index) => index))
    : range === "month"
      ? new Set([0, 4, 9, 14, 19, 24, 29])
      : new Set([0, 4, 8, 12, 16, 20, 23]);
  const grid = [0, 0.5, 1]
    .map((ratio) => {
      const y = baseY - ratio * plotHeight;
      return `<line class="chart-grid" x1="${left}" y1="${y}" x2="${left + plotWidth}" y2="${y}"/><text class="axis-y" x="${left - 7}" y="${y + 4}" text-anchor="end">${escapeHtml(axisValue(maxValue * ratio, metric))}</text>`;
    })
    .join("");
  const bars = series
    .map((item, index) => {
      const value = values[index];
      const barHeight = value ? Math.max(2, (value / maxValue) * plotHeight) : 0;
      const x = left + index * slot + (slot - barWidth) / 2;
      const label = labelIndexes.has(index)
        ? `<text class="axis-x" x="${x + barWidth / 2}" y="${baseY + 22}" text-anchor="middle">${escapeHtml(item.shortLabel)}</text>`
        : "";
      const hitX = left + index * slot;
      const hitbox = `<rect class="chart-hitbox" x="${hitX.toFixed(2)}" y="${top}" width="${slot.toFixed(2)}" height="${plotHeight}" />`;
      if (!stacked) {
        const y = baseY - barHeight;
        return `<g class="chart-column" data-chart-index="${index}">${hitbox}<rect class="chart-bar" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${barHeight.toFixed(2)}" rx="${Math.min(4, barWidth / 2)}"></rect>${label}</g>`;
      }
      let y = baseY;
      const rects = segmentDefs.map((def, segmentIndex) => {
        const segment = Math.max(0, segmentValue(item, def));
        const heightValue = segment ? Math.max(1, segment / maxValue * plotHeight) : 0;
        y -= heightValue;
        return `<rect class="chart-segment ${def.className}"${def.color ? ` fill="${def.color}"` : ""} x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${heightValue.toFixed(2)}" rx="${segmentIndex === segmentDefs.length - 1 ? Math.min(3, barWidth / 2) : 0}"></rect>`;
      }).join("");
      return `<g class="chart-column" data-chart-index="${index}">${hitbox}${rects}${label}</g>`;
    })
    .join("");
  return `<svg class="bar-chart${custom ? " custom-range" : ""}${animate ? " animate" : ""}"${custom ? ` width="${width}"` : ""} viewBox="0 0 ${width} ${height}" role="img" aria-label="消耗柱状图">${grid}${bars}</svg>`;
}

function customTrendPayload() {
  return { count: settings.trendCustomCount || 1, unit: settings.trendCustomUnit || "day" };
}

async function loadCustomTrends() {
  const payload = customTrendPayload();
  const key = JSON.stringify(payload);
  const request = ++customTrendRequest;
  customTrendKey = key;
  customTrendLoading = true;
  customTrendError = "";
  customTrendUsage = null;
  try {
    const next = await window.widget.getTrendUsage(payload);
    if (request !== customTrendRequest) return;
    customTrendUsage = next;
  } catch (error) {
    if (request !== customTrendRequest) return;
    customTrendError = error?.message || String(error);
  }
  if (request !== customTrendRequest) return;
  customTrendLoading = false;
  if (snapshot.data && settings.trendRange === "custom") renderTrends(snapshot.data);
}

// Entrance animations replay only when a view's selection changes (or the tab is opened), never on refresh.
let viewMotion = {};
function viewEntrance(view, key) {
  const changed = viewMotion[view] !== key;
  viewMotion[view] = key;
  return changed && !reducedMotion() && !document.hidden;
}

function sourceLogoHtml(source, className = "vw-logo") {
  const icon = window.ReceiptBrandIcons?.[OVERVIEW_BRAND_ICONS[source]];
  return `<span class="${className}" aria-hidden="true">${icon ? `<img src="${icon}" alt="">` : escapeHtml(sourceName(source).slice(0, 1))}</span>`;
}

function compositionBarHtml(row, className = "ev-bar") {
  const parts = MODEL_PARTS.map((part) => ({ ...part, value: Math.max(0, Number(row[part.field]) || 0) }));
  const sum = parts.reduce((acc, part) => acc + part.value, 0);
  let x = 0;
  const rects = sum > 0 ? parts.map((part) => {
    const width = part.value / sum * 100;
    const rect = `<rect class="${part.className}" x="${x.toFixed(3)}" y="0" width="${width.toFixed(3)}" height="4"/>`;
    x += width;
    return rect;
  }).join("") : "";
  return `<svg class="${className}" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">${rects}</svg>`;
}

function renderTrends(d) {
  const range = settings.trendRange || "day";
  const custom = range === "custom";
  const chart = $("trendChart");
  const scrollKey = custom ? JSON.stringify(customTrendPayload()) : range;
  if (trendChartScroll.key !== scrollKey) {
    trendChartScroll = { key: scrollKey, left: 0 };
  } else if (chart.querySelector(".bar-chart")) {
    // Loading/error placeholders have no overflow; don't save their reset offset.
    trendChartScroll.left = chart.scrollLeft;
  }
  $("trendCustomForm").hidden = !custom;
  const formKey = JSON.stringify(customTrendPayload());
  if (customTrendFormKey !== formKey) {
    $("trendCustomCount").value = settings.trendCustomCount || 1;
    $("trendCustomUnit").value = settings.trendCustomUnit || "day";
    customTrendFormKey = formKey;
  }
  if (custom && customTrendKey !== JSON.stringify(customTrendPayload())) loadCustomTrends();
  const source = settings.dataSource || "all";
  const view = custom
    ? customTrendUsage?.sources?.[source] || { label: source === "all" ? "全部" : sourceName(source), trends: {}, costAvailable: true }
    : d.sources?.[source] || d.sources?.all || { trends: d.trends, costAvailable: true, label: "Cursor" };
  let metric = settings.trendMetric || "total";
  if (metric === "costCents") metric = "equivalentCostCents";
  const modelBreakdown = Boolean(settings.trendModelBreakdown);
  const breakdown = !modelBreakdown && Boolean(settings.trendBreakdown);
  const speedBreakdown = !modelBreakdown && Boolean(settings.trendSpeedBreakdown);
  if (metric === "equivalentCostCents" && !view.costAvailable) metric = "total";
  if (breakdown && metric === "effective") metric = "total";
  const series = view.trends?.[range] || [];
  const total = series.reduce((sum, item) => sum + (Number(item[metric]) || 0), 0);
  const peak = series.reduce((best, item) => !best || (item[metric] || 0) > (best[metric] || 0) ? item : best, null);
  const unit = window.TrendRange.units[settings.trendCustomUnit || "day"];
  const resolution = custom ? customTrendUsage?.range.label || `近 ${settings.trendCustomCount || 1} ${unit?.label || "天"}`
    : range === "day" ? "今天 · 每小时聚合" : range === "week" ? "最近 7 天 · 每日聚合" : "最近 30 天 · 每日聚合";
  const draftUnit = window.TrendRange.units[$("trendCustomUnit").value];
  $("trendCustomHint").textContent = customTrendError || `按${draftUnit?.bucketLabel || "小时"}聚合 · N 为 1–100`;
  $("trendResolution").textContent = `${view.label || "全部"} · ${resolution}`;
  const pending = custom && (customTrendLoading || customTrendError);
  // Average only over buckets that have started, so today's future hours don't dilute it.
  const now = Date.now();
  const elapsed = series.filter((item) => !(Number(item.start) > now));
  const bucket = custom ? unit?.bucketLabel || "时段" : range === "day" ? "小时" : "天";
  const hasPeak = !pending && peak && Number(peak[metric]) > 0;
  $("trendTotalLabel").textContent = `${metric === "equivalentCostCents" ? "美元等效" : metric === "effective" ? "有效 Token" : "总 Token"}合计`;
  $("trendTotal").textContent = pending ? "—" : formatMetric(total, metric);
  $("trendPeakLabel").textContent = hasPeak ? `峰值 · ${peak.label || peak.shortLabel}` : "峰值";
  $("trendPeakLabel").title = $("trendPeakLabel").textContent;
  $("chartPeak").textContent = hasPeak ? formatMetric(peak[metric], metric) : "—";
  $("trendAvgLabel").textContent = `平均 / ${bucket}`;
  $("trendAvg").textContent = !pending && elapsed.length ? formatMetric(total / elapsed.length, metric) : "—";
  hideChartTooltip();
  chartTooltipContext = { series, metric, breakdown, speedBreakdown, modelBreakdown };
  if (pending) {
    $("trendChart").innerHTML = `<div class="empty-state">${customTrendLoading ? "正在读取历史趋势…" : `读取失败：${escapeHtml(customTrendError)}，请点击应用重试`}</div>`;
  } else {
    const animate = viewEntrance("trends", JSON.stringify([source, range, metric, breakdown, speedBreakdown, modelBreakdown, custom && customTrendPayload(), Boolean(windowState.fullscreen), series.length > 0]));
    $("trendChart").innerHTML = chartSvg(series, metric, range, breakdown, speedBreakdown, modelBreakdown, animate);
  }
  chart.scrollLeft = trendChartScroll.left;
  $("legendItems").innerHTML = trendLegendHtml(metric, breakdown, speedBreakdown, modelBreakdown, series);
  document.querySelectorAll("[data-range]").forEach((button) => button.classList.toggle("active", button.dataset.range === range));
  document.querySelectorAll("[data-metric]").forEach((button) => {
    button.disabled = button.dataset.metric === "equivalentCostCents" && !view.costAvailable;
    button.classList.toggle("active", button.dataset.metric === metric);
  });
  document.querySelectorAll("[data-source]").forEach((button) => button.classList.toggle("active", button.dataset.source === source));
  $("breakdownBtn").classList.toggle("active", breakdown);
  $("breakdownBtn").setAttribute("aria-pressed", String(breakdown));
  $("speedBreakdownBtn").classList.toggle("active", speedBreakdown);
  $("speedBreakdownBtn").setAttribute("aria-pressed", String(speedBreakdown));
  $("modelBreakdownBtn").classList.toggle("active", modelBreakdown);
  $("modelBreakdownBtn").setAttribute("aria-pressed", String(modelBreakdown));
  const coverage = Number(view.costCoveragePercent);
  const priceDate = d.pricing?.fetchedAt ? formatDate(d.pricing.fetchedAt) : "内置";
  $("trendFootnote").textContent = `覆盖 ${Number.isFinite(coverage) ? formatPct(coverage) : "—"} · 价表 ${priceDate} · Codex 使用 9/18 假设计价并按 Fast 2.5×，自动审批每完整 turn $0.01；Cursor 使用官方价。DeepSeek 官方日账单按消费日汇率换算，本机会话为官方单价估算。`;
}

function chartTooltipTarget(clientX, clientY) {
  const tooltip = $("chartTooltip");
  const rect = tooltip.getBoundingClientRect();
  const gap = 16;
  const edge = 10;
  let x = clientX + gap;
  let y = clientY + gap;
  if (x + rect.width > window.innerWidth - edge) x = clientX - rect.width - gap;
  if (y + rect.height > window.innerHeight - edge) y = clientY - rect.height - gap;
  return {
    x: Math.max(edge, Math.min(x, window.innerWidth - rect.width - edge)),
    y: Math.max(edge, Math.min(y, window.innerHeight - rect.height - edge)),
  };
}

function animateChartTooltip() {
  chartTooltipFrame = null;
  if (!chartTooltipVisible) return;
  const position = chartTooltipPosition;
  position.x += (position.targetX - position.x) * 0.3;
  position.y += (position.targetY - position.y) * 0.3;
  if (Math.abs(position.targetX - position.x) < 0.1) position.x = position.targetX;
  if (Math.abs(position.targetY - position.y) < 0.1) position.y = position.targetY;
  $("chartTooltip").style.translate = `${position.x.toFixed(2)}px ${position.y.toFixed(2)}px`;
  if (position.x !== position.targetX || position.y !== position.targetY) {
    chartTooltipFrame = requestAnimationFrame(animateChartTooltip);
  }
}

function moveChartTooltip(clientX, clientY, immediate = false) {
  const target = chartTooltipTarget(clientX, clientY);
  chartTooltipPosition.targetX = target.x;
  chartTooltipPosition.targetY = target.y;
  if (immediate || reducedMotion()) {
    chartTooltipPosition.x = target.x;
    chartTooltipPosition.y = target.y;
    $("chartTooltip").style.translate = `${target.x.toFixed(2)}px ${target.y.toFixed(2)}px`;
    if (chartTooltipFrame !== null) cancelAnimationFrame(chartTooltipFrame);
    chartTooltipFrame = null;
    return;
  }
  if (chartTooltipFrame === null) chartTooltipFrame = requestAnimationFrame(animateChartTooltip);
}

function trendModelSwatch(color) {
  return `<svg class="trend-model-swatch" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="5" fill="${color}"/></svg>`;
}

function trendLegendHtml(metric, breakdown, speedBreakdown, modelBreakdown = false, series = []) {
  if (modelBreakdown) return chartSegmentDefinitions(metric, { modelBreakdown, series })
    .map((def) => `<span class="legend-key">${trendModelSwatch(def.color)}${escapeHtml(def.label)}</span>`).join("");
  const composition = breakdown
    ? `<span class="legend-key input"><i></i>输入</span><span class="legend-key cache-write"><i></i>缓存写入</span><span class="legend-key cache-read"><i></i>缓存读取</span><span class="legend-key output"><i></i>输出</span>`
    : "";
  const speed = speedBreakdown
    ? `<span class="legend-key speed-normal"><i></i>非 Fast</span><span class="legend-key speed-fast"><i></i>Fast</span>`
    : "";
  if (speed && composition) return `${speed}${composition}`;
  if (composition) return composition;
  if (speed) return speed;
  return `<i></i><b id="legendText">${metric === "effective" ? "有效 Token 新增" : metric === "total" ? "总 Token 新增（含缓存）" : "美元等效费用新增"}</b>`;
}

function fillChartTooltip(index) {
  const item = chartTooltipContext.series[index];
  if (!item) return false;
  const metric = chartTooltipContext.metric;
  const breakdown = Boolean(chartTooltipContext.breakdown);
  const speedBreakdown = Boolean(chartTooltipContext.speedBreakdown);
  const modelBreakdown = Boolean(chartTooltipContext.modelBreakdown);
  const definitions = breakdown || speedBreakdown || modelBreakdown
    ? chartSegmentDefinitions(metric, { breakdown, speedBreakdown, modelBreakdown, series: chartTooltipContext.series })
    : compositionSegmentDefinitions(metric);
  const parts = definitions.map((definition) => ({
    ...definition,
    value: Math.max(0, definition.read ? definition.read(item) : Number(item[definition.key]) || 0),
  })).filter((part) => !(speedBreakdown || modelBreakdown) || part.value > 0);
  const partTotal = parts.reduce((sum, part) => sum + part.value, 0);
  $("chartTooltip").classList.toggle("wide", modelBreakdown || Boolean(speedBreakdown && breakdown));
  $("chartTooltipLabel").textContent = item.label || item.shortLabel || "该时段";
  $("chartTooltipTotal").textContent = formatMetric(item[metric], metric);
  $("chartTooltipRows").innerHTML = parts.map((part) => {
    const percent = partTotal > 0 ? part.value / partTotal * 100 : 0;
    return `<div class="chart-tooltip-row ${part.className}"><span>${part.color ? trendModelSwatch(part.color) : "<i></i>"}${escapeHtml(part.label)}</span><b>${escapeHtml(formatMetric(part.value, metric))}</b><em>${percent.toFixed(percent >= 10 ? 0 : 1)}%</em></div>`;
  }).join("");
  $("chartTooltipMeta").innerHTML = `<span>${formatInteger(item.count)} 次调用</span><span>${metric === "equivalentCostCents" ? "事件价格已锁定" : metric === "effective" ? "不含缓存命中" : "包含缓存命中"}</span>`;
  return true;
}

function hideChartTooltip() {
  if (!$("chartTooltip")) return;
  chartTooltipVisible = false;
  chartHoveredIndex = -1;
  $("chartTooltip").classList.remove("visible", "wide");
  $("chartTooltip").setAttribute("aria-hidden", "true");
  $("trendChart")?.querySelector(".bar-chart")?.classList.remove("has-hover");
  $("trendChart")?.querySelectorAll(".chart-column.is-hovered").forEach((column) => column.classList.remove("is-hovered"));
  if (chartTooltipFrame !== null) {
    cancelAnimationFrame(chartTooltipFrame);
    chartTooltipFrame = null;
  }
}

function handleChartPointerMove(event) {
  const column = event.target.closest?.(".chart-column");
  if (!column || !$("trendChart").contains(column)) {
    hideChartTooltip();
    return;
  }
  const index = Number(column.dataset.chartIndex);
  const firstShow = !chartTooltipVisible;
  if (index !== chartHoveredIndex) {
    if (!fillChartTooltip(index)) return;
    chartHoveredIndex = index;
    $("trendChart").querySelector(".chart-column.is-hovered")?.classList.remove("is-hovered");
    column.classList.add("is-hovered");
    $("trendChart").querySelector(".bar-chart")?.classList.add("has-hover");
  }
  chartTooltipVisible = true;
  $("chartTooltip").classList.add("visible");
  $("chartTooltip").setAttribute("aria-hidden", "false");
  moveChartTooltip(event.clientX, event.clientY, firstShow);
}

function liveQuotaPoints(d) {
  if (!d) return [];
  const at = d.fetchedAt || Date.now();
  const windows = Array.isArray(d.codex?.quota?.windows) && d.codex.quota.windows.length
    ? d.codex.quota.windows
    : [d.codex?.quota?.primary, d.codex?.quota?.secondary].filter(Boolean);
  return [
    d.cursorModels && { source: "cursor", pool: d.cursorModels.samplePool || d.cursorModels.quotaPool || "cursor-models", timestamp: d.cursorModels.sampledAt ?? at,
      windowMinutes: d.cursorModels.windowMinutes, usedPercent: d.cursorModels.officialPercentUsed ?? d.cursorModels.percentUsed,
      resetsAt: d.cursorModels.resetsAt ?? (d.subscriptionKind === "x-subscription" ? null : d.billingCycleEnd),
      startsAt: d.cursorModels.startsEstimated ? null : d.cursorModels.startsAt ?? (d.subscriptionKind === "x-subscription" ? null : d.billingCycleStart) },
    d.otherModels && { source: "cursor", pool: d.otherModels.samplePool || "other-models", timestamp: d.otherModels.sampledAt ?? at,
      usedPercent: d.otherModels.percentUsed, resetsAt: d.otherModels.resetsAt ?? d.billingCycleEnd, startsAt: d.otherModels.startsAt ?? d.billingCycleStart },
    ...windows.map((window) => ({
      source: "codex",
      pool: `${window.slot || "window"}-${window.windowMinutes}`,
      timestamp: at,
      usedPercent: window.usedPercent,
      windowMinutes: window.windowMinutes,
      resetsAt: window.resetsAt,
    })),
    ...claudeQuotaWindows(d.claude).filter((window) => !window.expired).map((window) => ({
      source: "claude",
      pool: window.pool,
      timestamp: window.sampledAt ?? at,
      usedPercent: window.officialUsedPercent ?? window.usedPercent,
      windowMinutes: window.windowMinutes,
      resetsAt: window.resetsAt,
    })),
    ...(d.devin?.subscription?.cached ? [] : d.devin?.quota?.windows || []).filter(w => !w.expired).map(w => ({
      source: "devin", pool: w.pool, timestamp: w.sampledAt, usedPercent: w.usedPercent,
      windowMinutes: w.windowMinutes, resetsAt: w.resetsAt, startsAt: w.startsAt,
    })),
    ...(d.kimi?.subscription?.cached ? [] : d.kimi?.quota?.windows || []).filter(w => !w.expired).map(w => ({
      source: "kimi", pool: w.pool, timestamp: w.sampledAt, usedPercent: w.usedPercent,
      windowMinutes: w.windowMinutes, resetsAt: w.resetsAt, startsAt: w.startsAt,
    })),
  ].filter(Boolean);
}

function formatDateTime(ts) {
  if (!ts) return "—";
  const date = new Date(ts);
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function speedLabel(event) {
  if (event?.fastKnown === false) return { text: "速度未知", className: "unknown" };
  return event?.fast ? { text: "Fast", className: "fast" } : { text: "非 Fast", className: "normal" };
}

function levelChartSvg(series, cycle, timeline = {}, animate = false) {
  const balanceMode = timeline.kind === "balance";
  if (!series?.length) return `<div class="empty-state">${balanceMode ? "这个周期还没有余额采样；成功刷新后开始记录" : "这个周期还没有水位采样"}</div>`;
  const fullscreen = Boolean(windowState.fullscreen);
  const width = fullscreen ? 1400 : 400;
  const height = fullscreen ? 420 : 232;
  const left = fullscreen ? (balanceMode ? 96 : 76) : balanceMode ? 78 : 42;
  const top = fullscreen ? 24 : 14;
  const plotWidth = fullscreen ? width - left - 28 : width - left - 12;
  const plotHeight = fullscreen ? height - top - 64 : 168;
  const baseY = top + plotHeight;
  const valueOf = (item) => Number(balanceMode ? item.balance : item.remainingPercent) || 0;
  const values = series.map(valueOf);
  const padding = Math.max(0.01, (Math.max(...values) - Math.min(...values)) * 0.1);
  const minValue = balanceMode ? Math.min(...values) - padding : 0;
  const maxValue = balanceMode ? Math.max(...values) + padding : 100;
  const minAt = balanceMode ? cycle.startAt : series[0].at;
  const maxAt = balanceMode ? Math.min(cycle.endAt, Date.now()) : series[series.length - 1].at;
  const span = Math.max(1, maxAt - minAt);
  const xOf = (at) => left + ((at - minAt) / span) * plotWidth;
  const yOf = (value) => baseY - ((value - minValue) / (maxValue - minValue)) * plotHeight;
  const points = series.map((item) => `${xOf(item.at).toFixed(1)},${yOf(valueOf(item)).toFixed(1)}`);
  const area = `${xOf(series[0].at).toFixed(1)},${baseY.toFixed(1)} ${points.join(" ")} ${xOf(series.at(-1).at).toFixed(1)},${baseY.toFixed(1)}`;
  const ticks = (balanceMode ? [minValue, (minValue + maxValue) / 2, maxValue] : [0, 50, 100]).map((value) => {
    const y = yOf(value);
    return `<line class="chart-grid" x1="${left}" y1="${y}" x2="${left + plotWidth}" y2="${y}"/><text class="axis-y" x="${left - 7}" y="${y + 4}" text-anchor="end">${balanceMode ? formatBalance(value, timeline.currency) : `${value}%`}</text>`;
  }).join("");
  const labels = [series[0], series[Math.floor(series.length / 2)], series[series.length - 1]]
    .filter((item, index, list) => list.findIndex((entry) => entry.at === item.at) === index)
    .map((item, index, list) => `<text class="axis-x" x="${xOf(item.at).toFixed(1)}" y="${baseY + 22}" text-anchor="${list.length > 1 && index === list.length - 1 ? "end" : index === 0 && list.length > 1 ? "start" : "middle"}">${escapeHtml(formatDateTime(item.at))}</text>`)
    .join("");
  const dots = series.map((item, index) => item.projected ? "" : `<circle class="level-dot" data-level-index="${index}" cx="${xOf(item.at).toFixed(1)}" cy="${yOf(valueOf(item)).toFixed(1)}" r="2.4"></circle>`).join("");
  const hits = series.map((item, index) => {
    if (item.projected) return "";
    const x = xOf(item.at);
    const widthHit = Math.max(8, plotWidth / Math.max(series.length, 1));
    return `<rect class="chart-hitbox" data-level-index="${index}" x="${(x - widthHit / 2).toFixed(1)}" y="${top}" width="${widthHit.toFixed(1)}" height="${plotHeight}"></rect>`;
  }).join("");
  // Clip the reference to the existing data domain; never add its end to series.
  const reference = window.UsageCharts.uniformSegment(cycle, minAt, maxAt);
  const uniform = reference.length ? `<polyline class="uniform-line" points="${reference.map((point) => `${xOf(point.at).toFixed(1)},${yOf(point.remainingPercent).toFixed(1)}`).join(" ")}"><title>匀速使用：周期初 100%，周期末 0%</title></polyline>` : "";
  return `<svg class="bar-chart level-chart${animate ? " animate" : ""}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${balanceMode ? "DeepSeek 余额变化趋势" : "额度水位与匀速使用参考线"}">${ticks}<polygon class="level-area" points="${area}"></polygon>${uniform}<polyline class="level-line" pathLength="100" points="${points.join(" ")}"></polyline>${dots}${hits}${labels}</svg>`;
}

function renderLevels() {
  const timeline = quotaTimeline || snapshot.data?.quotaTimeline;
  const pools = timeline?.pools || [];
  const balanceMode = timeline?.kind === "balance";
  $("balanceRangeSwitch").hidden = !balanceMode;
  $("balanceRangeSwitch").querySelectorAll("[data-balance-range]").forEach((button) => {
    button.classList.toggle("active", button.dataset.balanceRange === (settings.balanceRange || "day"));
  });
  $("levelLegendText").textContent = balanceMode ? `${timeline.currency} 余额` : "剩余额度";
  $("levelFootnote").textContent = balanceMode ? (timeline.reconstructedCount
    ? "历史每日余额按官方充值、赠送与扣款账单回算，并与当前钱包核对；日内曲线不代表实际扣款时间。后续数据来自实时查询，余额包含整个账户的消费。"
    : "余额从首次成功查询开始记录，未采集的时间没有历史数据。余额变化含充值、赠送及其他设备消费，不等同于本机消费。") : "曲线来自每次刷新写入的额度采样；当前点会叠加上一次同步结果。";
  const activePool = timeline?.pool || settings.quotaLevelPool;
  $("levelPoolSwitch").innerHTML = pools.map((pool) => {
    const active = pool.id === activePool;
    const label = pool.label.replace(/^(Cursor|Codex|Claude|Devin|DeepSeek)\s+/, "");
    const source = pool.source || (String(pool.id).startsWith("other-") ? "cursor" : String(pool.id).split("-")[0]);
    return `<button type="button" class="lv-pool${active ? " active" : ""}" data-level-pool="${escapeHtml(pool.id)}" aria-pressed="${active}" title="${escapeHtml(pool.label)}${pool.hasData ? "" : " · 暂无采样"}"${pool.hasData ? "" : " disabled"}>${sourceLogoHtml(source)}${escapeHtml(label)}</button>`;
  }).join("");
  const cycles = timeline?.cycles || [];
  $("levelCycleSelect").innerHTML = cycles.length
    ? cycles.map((cycle) => `<option value="${escapeHtml(cycle.key)}"${cycle.key === timeline.cycle?.key ? " selected" : ""}>${escapeHtml(cycle.label)}</option>`).join("")
    : `<option value="">暂无周期</option>`;
  $("levelSubtitle").textContent = timeline?.cycle
    ? `${pools.find((pool) => pool.id === timeline.pool)?.label || "额度池"} · ${timeline.cycle.label}`
    : "各账期内剩余额度变化";
  const start = timeline?.cycle?.startRemaining;
  const end = timeline?.cycle?.endRemaining;
  const formatLevel = (value) => value == null ? "—" : balanceMode ? formatBalance(value, timeline.currency) : formatCursorPct(value);
  $("levelStart").textContent = formatLevel(start);
  $("levelTotal").textContent = formatLevel(end);
  $("levelEndLabel").textContent = Number(timeline?.cycle?.endAt) > Date.now() ? "最新" : "周期末";
  const sampleCount = timeline?.sampleCount ?? (timeline?.series?.filter((point) => !point.projected).length || 0);
  $("levelPeak").textContent = sampleCount
    ? `${sampleCount} 个${balanceMode ? "数据" : "采样"}点`
    : "尚无采样";
  const series = timeline?.series || [];
  const animate = viewEntrance("levels", JSON.stringify([timeline?.pool, timeline?.cycle?.key, settings.balanceRange, Boolean(windowState.fullscreen), series.length > 0]));
  $("levelChart").innerHTML = levelChartSvg(series, timeline?.cycle, timeline || {}, animate);
  const reference = timeline?.cycle?.reference;
  // Pace: the uniform-usage reference at the latest real sample. Only with a known cycle reference; never guessed.
  const lastSample = series.filter((point) => !point.projected).at(-1);
  const pace = !balanceMode && reference && lastSample ? window.UsageCharts.uniformRemaining(timeline.cycle, lastSample.at) : null;
  const paceNode = $("levelPace");
  paceNode.classList.toggle("up", pace != null && end != null && Number(end) >= pace);
  paceNode.classList.toggle("down", pace != null && end != null && Number(end) < pace);
  if (balanceMode) {
    $("levelPaceLabel").textContent = "已采样净变化";
    paceNode.textContent = timeline.change == null ? "—" : `${timeline.change >= 0 ? "+" : ""}${formatBalance(timeline.change, timeline.currency)}`;
    paceNode.title = "含充值、赠送及其他设备消费，不等同于本机消费";
  } else {
    $("levelPaceLabel").textContent = `匀速应剩${reference?.estimated ? "（起点推算）" : ""}`;
    paceNode.textContent = pace == null ? "—" : formatCursorPct(pace);
    paceNode.title = pace == null ? "周期结束时间未知，无法给出匀速参考"
      : `最新采样 ${formatDateTime(lastSample.at)} 时按匀速使用应剩 ${formatCursorPct(pace)}；${Number(end) >= pace ? "实际剩余高于参考" : "实际剩余低于参考"}`;
  }
  $("uniformLegend").hidden = !reference;
  $("uniformNote").textContent = reference
    ? `${timeline.cycle.interrupted ? `本周期于 ${formatDateTime(timeline.cycle.endAt)} 提前重置，原定结束时间为 ${formatDateTime(timeline.cycle.scheduledEndAt)}。` : ""}虚线为匀速使用参考：${formatDateTime(reference.startAt)} 的 100% → ${formatDateTime(reference.endAt)} 的 0%。仅显示已有采样的时间范围。${reference.estimated ? " 周期起点按常规周期长度推算。" : ""}`
    : balanceMode ? `${timeline.change == null ? "至少两个采样点后显示变化额。" : `已采样期间净变化 ${timeline.change >= 0 ? "+" : ""}${formatBalance(timeline.change, timeline.currency)}。`} 日、周、月、年按本机自然周期统计，周一为每周起点。` : "周期结束时间未知，暂不显示匀速参考线。";
}

function eventCostCents(event) {
  return event?.equivalentCostCents;
}

function renderEvents() {
  const page = eventPage;
  $("eventSourceSwitch").querySelectorAll("[data-event-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.eventSource === (settings.eventSource || "all"));
  });
  if (!page) {
    $("eventCount").textContent = "读取中";
    $("eventSubtitle").textContent = "正在读取本地历史库";
    $("eventList").innerHTML = `<div class="empty-state">正在加载请求明细…</div>`;
    $("eventPager").innerHTML = "";
    return;
  }
  $("eventCount").textContent = `${formatInteger(page.total)} ${page.events.some((event) => event.pool === "deepseek-platform-daily") ? "条记录" : "次"}`;
  $("eventSubtitle").textContent = page.total ? `第 ${page.offset + 1}–${Math.min(page.offset + page.events.length, page.total)} 条` : "没有匹配的请求";
  const animate = viewEntrance("events", JSON.stringify([settings.eventSource || "all", eventQueryDraft, page.offset, page.total > 0, Boolean(windowState.fullscreen)]));
  let day = "";
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const dayLabel = (date) => {
    const same = (other) => date.getFullYear() === other.getFullYear() && date.getMonth() === other.getMonth() && date.getDate() === other.getDate();
    const base = `${date.getMonth() + 1}月${date.getDate()}日`;
    return same(today) ? `今天 · ${base}` : same(yesterday) ? `昨天 · ${base}` : date.getFullYear() === today.getFullYear() ? base : `${date.getFullYear()}年${base}`;
  };
  $("eventList").innerHTML = page.events.length
    ? page.events.map((event) => {
      const speed = speedLabel(event);
      const speedEvidence = { 'user-confirmed': '速度由用户确认', 'local-request-observed': '请求发生时采样的本地模型参数', response: '服务端返回的速度证据' }[event.tierSource] || speed.text;
      const model = window.ModelDisplay.format(event);
      const date = new Date(event.timestamp);
      const key = Number.isFinite(date.getTime()) ? date.toDateString() : "";
      const header = key && key !== day ? `<div class="ev-day">${escapeHtml(dayLabel(date))}</div>` : "";
      day = key || day;
      const daily = event.pool === "deepseek-platform-daily";
      const time = !key ? "—" : daily ? "全天" : `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
      const cost = event.equivalentCostHighCents > event.equivalentCostLowCents
        ? `${formatRequestUsd(event, event.equivalentCostLowCents)}–${formatRequestUsd(event, event.equivalentCostHighCents)}`
        : formatRequestUsd(event, eventCostCents(event));
      const tokens = MODEL_PARTS.map((part) => `<span class="${part.className}"><i></i>${part.label} <b>${formatTokens(event[part.field])}</b></span>`).join("");
      const portalBilling = event.billingBasis?.source === "cursor-dashboard-v2";
      const usageLabel = { included: "订阅内 Included", on_demand: "额外用量", credits: "credits 用量" }[event.billingBasis?.usageType] || "计费类型未知";
      const billing = event.billingAmount != null ? portalBilling
        ? `<div class="ev-billing">官方计费 ${formatBalance(event.billingAmount, event.billingCurrency)} · ${usageLabel}</div>`
        : `<div class="ev-billing">${event.billingKind === "estimated" ? "估算" : "官方实收"} ${formatBalance(event.billingAmount, event.billingCurrency)}${event.billingBasis ? ` · 官方价格 ${escapeHtml(event.billingBasis.priceDate)} · ${event.billingBasis.period === "peak" ? "高峰" : event.billingBasis.period === "offpeak" ? "空闲" : "节假日未知，费用范围"}` : ""}${event.fxRate != null ? ` · 1 CNY = ${escapeHtml(event.fxRate)} USD · 汇率 ${escapeHtml(event.fxDate)} (${escapeHtml(event.fxSource)})${event.fxDate !== event.billingDate ? " · 最近已发布工作日" : ""}` : " · 美元汇率待获取"}</div>` : "";
      return `${header}<article class="ev-row">
        ${modelLogoHtml(event.model)}
        <div class="ev-main">
          <div class="ev-title"><b title="${escapeHtml(model)}">${escapeHtml(model)}</b>
            <div class="ev-meta"><span>${time}</span><span>${sourceName(event.source)}</span>${daily ? `<span>官方日汇总 · ${formatInteger(event.count)} 次请求</span>` : ""}<span class="speed-pill ${speed.className}" title="${escapeHtml(speedEvidence)}">${speed.text}</span></div>
          </div>
          <div class="ev-cost"><b>${escapeHtml(cost)}</b><small>${event.billingKind === "estimated" ? "估算 · " : ""}美元等效</small></div>
          <div class="ev-comp">${compositionBarHtml(event)}<div class="ev-tokens">${tokens}</div>${billing}</div>
        </div>
      </article>`;
    }).join("")
    : `<div class="empty-state">没有匹配的请求记录</div>`;
  $("eventList").classList.toggle("animate", animate);
  const pageCount = Math.max(1, Math.ceil((page.total || 0) / (page.limit || 40)));
  const current = Math.floor((page.offset || 0) / (page.limit || 40)) + 1;
  $("eventPager").innerHTML = pageCount > 1 ? `
    <button type="button" class="vw-btn" id="eventPrev" aria-label="上一页" ${page.offset <= 0 ? "disabled" : ""}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>上一页</button>
    <span>${current} / ${pageCount}</span>
    <button type="button" class="vw-btn" id="eventNext" aria-label="下一页" ${page.offset + page.events.length >= page.total ? "disabled" : ""}>下一页<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>
  ` : "";
  $("eventPrev")?.addEventListener("click", () => loadEventPage(Math.max(0, page.offset - page.limit)));
  $("eventNext")?.addEventListener("click", () => loadEventPage(page.offset + page.limit));
}

function formatRate(value) {
  if (value == null || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `$${number}`;
}

function renderPricing() {
  const catalog = pricingCatalog;
  if (!catalog) {
    $("pricingCount").textContent = "读取中";
    $("pricingList").innerHTML = `<div class="empty-state">正在读取价目表…</div>`;
    return;
  }
  $("pricingSourceSwitch").querySelectorAll("[data-pricing-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.pricingSource === (settings.pricingSource || "all"));
  });
  const snapshots = catalog.snapshots || [];
  $("pricingSnapshotSelect").innerHTML = snapshots.length
    ? snapshots.map((item, index) => {
      const latest = index === 0 ? "当日 · " : "历史 · ";
      const when = new Date(item.fetchedAt).toLocaleString("zh-CN");
      return `<option value="${item.id}"${Number(item.id) === Number(catalog.selectedId) ? " selected" : ""}>${latest}${escapeHtml(when)}</option>`;
    }).join("")
    : `<option value="">尚无已保存的价目表</option>`;
  $("pricingCount").textContent = `${formatInteger(catalog.rows?.length || 0)} 档`;
  $("pricingSubtitle").textContent = catalog.snapshot
    ? `${catalog.snapshot.status === "remote" || catalog.snapshot.status === "official" ? "官方" : "内置"}价目 · ${catalog.snapshot.modelCount} 个模型`
    : "按模型与 Fast / 非 Fast 分档";
  $("pricingNote").textContent = `${["all", "kimi"].includes(settings.pricingSource) ? "Kimi 官方 API 原价等值（美元 / 百万 Token，2026-10-24 核验）：K3.1 Pro / Highspeed 来自中文官网最新价格组件；K3、K2.7 Code / HighSpeed、K2.6 来自开放平台完整价格表。不套用订阅额度倍率。K3 写缓存 5min / 1h 分开计费，TTL 未知或对应费率未知时不计价；K3.1 的 1h 写缓存价未确认。K2.8 Preview 尚未查到独立官方 Token 标价，保持未计价。非订阅实收。 " : ""}${catalog.snapshot?.note || "价格单位为每百万 Token 美元。"}${["all", "devin"].includes(settings.pricingSource) ? " Devin 显示模型原价等值，SWE-2 写缓存按输入价估算；免费活动与额度扣费以服务端实际数据为准。" : ""}`;
  // Consecutive tiers of the same source + model share one card; catalog order is preserved.
  const groups = [];
  for (const row of catalog.rows || []) {
    const last = groups.at(-1);
    if (last && last.source === row.source && last.model === row.model) last.rows.push(row);
    else groups.push({ source: row.source, model: row.model, rows: [row] });
  }
  const rate = (value) => `<b class="${value != null && Number(value) === 0 ? "zero" : ""}">${escapeHtml(formatRate(value))}</b>`;
  const animate = viewEntrance("pricing", JSON.stringify([settings.pricingSource || "all", catalog.selectedId, Boolean(windowState.fullscreen)]));
  $("pricingList").classList.toggle("animate", animate);
  $("pricingList").innerHTML = groups.length
    ? `<div class="pr-head pr-cols" aria-hidden="true"><span>$ / 百万 Token</span><span>输入</span><span>输出</span><span>写缓存</span><span>读缓存</span></div>
      ${groups.map((group) => `<article class="pr-group">
        <header>${modelLogoHtml(group.model)}<b>${escapeHtml(window.ModelDisplay.format(group.model, { precision: "coarse" }))}</b><small>${sourceName(group.source)}</small></header>
        ${group.rows.map((row) => `<div class="pr-tier pr-cols" role="group" aria-label="${escapeHtml(`${row.speedLabel} · ${row.contextLabel}：输入 ${formatRate(row.input)}，输出 ${formatRate(row.output)}，写缓存 ${formatRate(row.cacheWrite)}，读缓存 ${formatRate(row.cacheRead)}`)}">
          <span class="pr-tier-name"><span class="speed-pill ${row.speed === "fast" ? "fast" : "normal"}">${escapeHtml(row.speedLabel)}</span><small>${escapeHtml(row.contextLabel)}</small></span>
          ${rate(row.input)}${rate(row.output)}<span class="pr-cache-rate">${rate(row.cacheWrite)}${row.cacheWrite1h != null ? `<small>1h ${formatRate(row.cacheWrite1h)}</small>` : ""}</span>${rate(row.cacheRead)}
        </div>`).join("")}
      </article>`).join("")}`
    : `<div class="empty-state">这份价目表里没有可展示的档位</div>`;
}

function renderActiveView(d) {
  if (!d) return;
  if (settings.compact && !windowState.fullscreen && !settings.orbMode) { renderOverview(d); return; }
  if (settings.activeTab === "models") renderModels(d);
  else if (settings.activeTab === "trends") renderTrends(d);
  else if (settings.activeTab === "levels") renderLevels();
  else if (settings.activeTab === "events") renderEvents();
  else if (settings.activeTab === "pricing") renderPricing();
  else renderOverview(d);
}

function setActiveTab(tab, persist = false) {
  const valid = ["overview", "models", "trends", "levels", "events", "pricing", "receipt"].includes(tab) ? tab : "overview";
  settings.activeTab = valid;
  const visible = settings.compact && !windowState.fullscreen && !settings.orbMode ? "overview" : valid;
  if (valid !== "trends" && valid !== "levels") hideChartTooltip();
  document.querySelectorAll(".tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === visible);
    button.setAttribute("aria-current", button.dataset.tab === visible ? "page" : "false");
  });
  document.querySelectorAll(".view").forEach((view) => view.classList.toggle("active", view.id === `${visible}View`));
  if (persist) {
    if (valid === "models") modelViewKey = "";
    viewMotion = {};
    window.widget.saveSettings({ activeTab: valid });
    if (valid === "levels") loadQuotaTimeline();
    if (valid === "events") loadEventPage(0);
    if (valid === "pricing") loadPricingCatalog();
    renderActiveView(snapshot.data);
  }
}

function renderStatus() {
  const d = snapshot.data;
  const syncing = Boolean(snapshot.loading || snapshot.refreshing);
  $("bootstrapState").hidden = Boolean(d);
  if (!d) {
    $("bootstrapState").innerHTML = snapshot.loading
      ? '<span class="loading-indicator" aria-hidden="true"></span><b>正在读取用量</b><p>首次扫描可能需要一点时间，历史记录会完整保留。</p>'
      : '<b>暂时无法同步</b><p>请确认本机已有 Cursor 登录或 Codex 会话，然后点击顶栏刷新重试。</p>';
    $("planBadge").textContent = snapshot.loading ? "连接中" : "待同步";
    $("planLine").textContent = snapshot.loading ? "正在读取本机用量" : "等待可用数据";
  }
  const dot = $("liveDot");
  $("refreshBtn").classList.toggle("spinning", syncing);
  $("refreshBtn").disabled = syncing;
  $("priceBtn").disabled = syncing;
  $("orbRefreshBtn").disabled = syncing;
  $("orbRefreshBtn").classList.toggle("spinning", syncing);
  if (syncing) {
    dot.className = "live-dot syncing";
    $("statusText").textContent = d ? snapshot.cached ? "已显示本地缓存 · 后台同步中…" : "正在同步最新用量…" : "正在读取本机用量…";
    $("syncCountdown").textContent = d ? timeAgo(d.fetchedAt) : "";
    return;
  }
  if (!snapshot.ok) {
    dot.className = "live-dot error";
    $("statusText").textContent = d ? `离线数据 · ${snapshot.error || "同步失败"}` : snapshot.error || "等待数据";
    $("syncCountdown").textContent = d ? timeAgo(d.fetchedAt) : "";
    return;
  }
  dot.className = "live-dot";
  const cursorState = d?.sourceStatus?.cursor;
  const codexState = d?.sourceStatus?.codex;
  const claudeState = d?.sourceStatus?.claude;
  if (cursorState?.ok === false || codexState?.ok === false || d?.sourceStatus?.devin?.ok === false || d?.sourceStatus?.kimi?.ok === false) dot.className = "live-dot warning";
  const cursorText = cursorState?.ok ? "Cursor 云端" : cursorState?.cached ? "Cursor 本地缓存" : null;
  const localText = [codexState?.ok && "Codex", claudeState?.ok && "Claude Code", d?.deepseek && "DeepSeek Harness"].filter(Boolean).join(" / ");
  const sourceText = [cursorText, localText && `${localText} 本机`, d?.kimi && `Kimi Code${d.kimi.subscription?.cached ? " 缓存" : ""}`, d?.devin && `Devin${d.devin.subscription?.cached ? " 缓存" : ""}`].filter(Boolean).join(" + ") || "本地缓存";
  $("statusText").textContent = `${sourceText} · ${timeAgo(d?.fetchedAt)}`;
  const seconds = Math.max(0, Math.ceil(((d?.fetchedAt || Date.now()) + Number(settings.intervalMs || 30_000) - Date.now()) / 1000));
  $("syncCountdown").textContent = seconds > 0 ? `${seconds}s 后刷新` : "等待同步";
}

function renderSourceHealth() {
  const status = snapshot.data?.sourceStatus || {};
  $("sourceHealth").innerHTML = `<b>数据来源</b>${["cursor", "codex", "claude", "deepseek", "devin", "kimi"].map((source) => {
    const state = status[source];
    const label = source === "kimi" ? "Kimi Code 订阅 / 本机" : source === "devin" ? "Devin 订阅 / 本机" : source === "cursor" ? "Cursor 云端" : `${sourceName(source)} 本机`;
    const healthy = snapshot.ok && state?.ok;
    const text = snapshot.loading ? "同步中" : state?.cached ? "使用缓存" : healthy ? "已同步" : "暂不可用";
    return `<div><span>${label}</span><strong class="${healthy ? "healthy" : "warning"}">${text}</strong>${["deepseek", "devin", "kimi"].includes(source) && state?.error ? `<small>${escapeHtml(state.error)}</small>` : ""}</div>`;
  }).join("")}<small>${snapshot.data?.fetchedAt ? `最近采集 ${escapeHtml(formatDateTime(snapshot.data.fetchedAt))}` : "等待首次采集"} · 历史 ${formatInteger(snapshot.data?.persistence?.count || 0)} 条<br>缓存可能滞后；同步失败不会删除已保存的历史。可点顶栏刷新重试。</small>`;
}

function render() {
  const orbMode = Boolean(settings.orbMode) && !windowState.fullscreen;
  document.body.classList.toggle("compact", Boolean(settings.compact) && !windowState.fullscreen && !orbMode);
  document.body.classList.toggle("fullscreen", Boolean(windowState.fullscreen));
  document.body.classList.toggle("orb-mode", orbMode);
  document.body.classList.toggle("orb-pool-layout", orbMode && settings.orbDisplayMode === "pool");
  document.body.classList.toggle("orb-pool-combined", orbMode && poolViewCombined());
  document.body.classList.toggle("privacy", Boolean(settings.privacyMode));
  document.body.classList.toggle("reduce-motion", reducedMotion());
  document.body.classList.toggle("smart-docked", Boolean(windowState.smartDocked));
  $("compactBtn").classList.toggle("active", Boolean(settings.compact) && !windowState.fullscreen && !orbMode);
  $("compactBtn").disabled = Boolean(windowState.fullscreen);
  $("orbBtn").classList.toggle("active", orbMode);
  $("orbBtn").disabled = Boolean(windowState.fullscreen);
  $("fullscreenBtn").classList.toggle("active", Boolean(windowState.fullscreen));
  $("fullscreenBtn").classList.toggle("is-fullscreen", windowState.fullscreen);
  $("fullscreenBtn").title = windowState.fullscreen ? "退出全屏（Esc / F11）" : "全屏仪表盘（F11）";
  $("smartBtn").classList.toggle("active", smartPanelOpen || settings.privacyMode);
  $("smartPanel").hidden = !smartPanelOpen || orbMode;
  $("smartDockToggle").checked = Boolean(settings.smartDock);
  $("privacyToggle").checked = Boolean(settings.privacyMode);
  $("startupToggle").checked = Boolean(settings.openAtLogin);
  $("taskbarMetersToggle").checked = settings.taskbarMeters !== false;
  $("taskbarSecondaryToggle").checked = settings.taskbarMetersSecondary !== false;
  $("taskbarSecondaryToggle").disabled = settings.taskbarMeters === false;
  $("motionSelect").value = settings.motionPreference || "system";
  $("alertToggle").checked = Boolean(settings.quotaAlerts);
  $("alertThresholdSelect").value = String(settings.alertThreshold || 20);
  $("alertThresholdSelect").disabled = !settings.quotaAlerts;
  $("opacity").value = Math.round((settings.opacity ?? 0.96) * 100);
  $("intervalSelect").value = String(settings.intervalMs || 30_000);
  $("modelRangeSelect").value = settings.modelRange || "month1";
  setActiveTab(settings.activeTab, false);
  renderStatus();
  if (smartPanelOpen) renderSourceHealth();
  const d = snapshot.data;
  renderOrb(d);
  if (!d) return;
  if (d.modelUsage?.key === settings.modelRange && modelUsage?.key !== settings.modelRange) modelUsage = d.modelUsage;
  const sourceCount = [d.cursorModels, d.codex, d.claude, d.deepseek, d.devin, d.kimi].filter(Boolean).length;
  $("planBadge").textContent = sourceCount > 1 ? `${sourceCount} 源` : d.codex ? "Codex" : d.claude ? "Claude Code" : d.deepseek ? "DeepSeek" : d.kimi ? "Kimi Code" : d.devin ? "Devin" : d.planName || "Cursor";
  const accountParts = [];
  if (d.email) accountParts.push(displayEmail(d.email));
  if (d.cursorModels) accountParts.push(`Cursor ${d.planName || ""}`.trim());
  if (d.codex) accountParts.push(`Codex ${d.codex.planName || ""}`.trim());
  if (d.claude) accountParts.push("Claude Code");
  if (d.deepseek) accountParts.push("DeepSeek Harness");
  if (d.kimi) accountParts.push(`Kimi Code ${d.kimi.planName}`);
  if (d.devin) accountParts.push(`Devin ${d.devin.planName}`);
  $("planLine").textContent = accountParts.join(" · ") || "本机用量历史";
  $("priceBtn").title = d.pricing?.fetchedAt
    ? `手动更新官方价目表 · 当前 ${new Date(d.pricing.fetchedAt).toLocaleString("zh-CN")}`
    : "手动更新官方价目表";
  if (!orbMode) renderActiveView(d);
}

function scheduleRender() {
  if (fullscreenRequestInFlight) return;
  if (renderFrame !== null) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = null;
    if (!fullscreenRequestInFlight) render();
  });
}

async function setFullscreen(force) {
  if (fullscreenRequestInFlight || windowState.fullscreenTransition) return;
  if (typeof force === "boolean" && force === Boolean(windowState.fullscreen)) return;
  fullscreenRequestInFlight = true;
  let plan = null;
  const wasInert = document.body.inert;
  document.body.inert = true;
  try {
    endTitlebarDrag();
    if (!reducedMotion() && document.startViewTransition && window.widget.prepareFullscreenMorph) {
      plan = await window.widget.prepareFullscreenMorph(force);
      if (plan) {
        fullscreenMorph.stage(plan, !plan.fullscreen);
        await window.widget.stageFullscreenMorph(plan.id);
        // The native viewport stays fixed for the entire shared-element transition.
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        await fullscreenMorph.animate(plan, () => {
          windowState = { ...windowState, fullscreen: plan.fullscreen };
          render();
        });
        const next = await window.widget.finishFullscreenMorph(plan.id);
        windowState = { ...windowState, ...next };
      }
    } else {
      const next = await window.widget.toggleFullscreen(force);
      windowState = { ...windowState, ...next };
    }
  } catch (error) {
    console.error("切换全屏失败", error);
    if (plan) {
      const next = await window.widget.finishFullscreenMorph(plan.id).catch(() => null);
      if (next) windowState = { ...windowState, ...next };
    }
  } finally {
    fullscreenMorph.cleanup();
    document.body.inert = wasInert;
    fullscreenRequestInFlight = false;
    render();
  }
}

function applyWindowState(next) {
  if (fullscreenRequestInFlight) return;
  windowState = { ...windowState, ...next };
  scheduleRender();
}

function setSmartPanel(open) {
  smartPanelOpen = Boolean(open);
  $("smartPanel").hidden = !smartPanelOpen || Boolean(settings.orbMode);
  $("smartBtn").classList.toggle("active", smartPanelOpen || settings.privacyMode);
  $("smartBtn").setAttribute("aria-expanded", String(smartPanelOpen));
  document.querySelectorAll(".shell > header, .sync-strip, .tabs, main.content, footer").forEach((element) => { element.inert = smartPanelOpen; });
  if (smartPanelOpen) {
    previousPanelFocus = document.activeElement;
    renderSourceHealth();
    $("smartCloseBtn").focus();
  } else if (previousPanelFocus?.isConnected) previousPanelFocus.focus();
}

async function loadQuotaTimeline() {
  if (!window.widget.getQuotaTimeline) {
    quotaTimeline = snapshot.data?.quotaTimeline || null;
    if (settings.activeTab === "levels") renderLevels();
    return;
  }
  const request = ++quotaTimelineRequest;
  try {
    const next = await window.widget.getQuotaTimeline({
      pool: settings.quotaLevelPool,
      cycleKey: selectedCycleKey,
      range: settings.balanceRange || "day",
      now: Date.now(),
      live: liveQuotaPoints(snapshot.data),
    });
    if (request !== quotaTimelineRequest) return;
    quotaTimeline = next;
    selectedCycleKey = next?.cycle?.key || selectedCycleKey;
    if (settings.activeTab === "levels") renderLevels();
  } catch (error) {
    if (request !== quotaTimelineRequest) return;
    showToast("额度水位读取失败，可刷新重试", true);
    console.error("读取额度水位失败", error);
  }
}

async function loadEventPage(offset = 0) {
  if (!window.widget.queryUsageEvents) {
    eventPage = eventPage || { total: 0, offset: 0, limit: 40, events: [] };
    if (settings.activeTab === "events") renderEvents();
    return;
  }
  const request = ++eventPageRequest;
  try {
    const next = await window.widget.queryUsageEvents({
      source: settings.eventSource || "all",
      query: eventQueryDraft,
      offset,
      limit: 40,
    });
    if (request !== eventPageRequest) return;
    eventPage = next;
    if (settings.activeTab === "events") renderEvents();
  } catch (error) {
    if (request !== eventPageRequest) return;
    showToast("请求明细读取失败，可刷新重试", true);
    console.error("读取请求明细失败", error);
  }
}

async function loadPricingCatalog() {
  if (!window.widget.getPricingCatalog) {
    if (settings.activeTab === "pricing") renderPricing();
    return;
  }
  const request = ++pricingCatalogRequest;
  try {
    const next = await window.widget.getPricingCatalog({
      snapshotId: selectedPricingId,
      source: settings.pricingSource || "all",
    });
    if (request !== pricingCatalogRequest) return;
    pricingCatalog = next;
    selectedPricingId = next?.selectedId ?? selectedPricingId;
    if (settings.activeTab === "pricing") renderPricing();
  } catch (error) {
    if (request !== pricingCatalogRequest) return;
    showToast("价目表读取失败，可刷新重试", true);
    console.error("读取价目表失败", error);
  }
}

let exportBusy = false;
let toastTimer;
function showToast(message, error = false) {
  const toast = $("actionToast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.toggle("error", error);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 9000 : 5000);
}

async function exportEvents(kind) {
  if (exportBusy) return;
  if (!window.widget.exportUsageEvents) { showToast("请在桌面应用中导出完整历史"); return; }
  exportBusy = true;
  const buttons = [$("eventExportCsv"), $("eventExportJson")];
  buttons.forEach((button) => { button.disabled = true; });
  $("eventExport" + (kind === "csv" ? "Csv" : "Json")).classList.add("busy");
  // Capture the filter before opening the native save dialog.
  const filter = { kind, source: settings.eventSource || "all", query: eventQueryDraft };
  try {
    const result = await window.widget.exportUsageEvents(filter);
    if (result?.canceled) showToast("已取消导出");
    else if (result?.ok) showToast(`已导出 ${formatInteger(result.count)} 条请求`);
    else showToast(result?.error || "导出失败，请重试", true);
  } catch { showToast("导出失败，请重试", true); }
  finally {
    exportBusy = false;
    buttons.forEach((button) => { button.disabled = false; button.classList.remove("busy"); });
  }
}

function handleLevelPointerMove(event) {
  const hit = event.target.closest("[data-level-index]");
  if (!hit) {
    hideChartTooltip();
    return;
  }
  const index = Number(hit.dataset.levelIndex);
  const point = quotaTimeline?.series?.[index];
  if (!point) return;
  $("chartTooltipLabel").textContent = formatDateTime(point.at);
  $("chartTooltipTotal").textContent = `剩余 ${formatCursorPct(point.remainingPercent)}`;
  $("chartTooltipRows").innerHTML = `<div>已用 ${formatCursorPct(point.usedPercent)}</div>`;
  if (quotaTimeline?.kind === "balance") {
    $("chartTooltipTotal").textContent = `余额 ${formatBalance(point.balance, quotaTimeline.currency)}`;
    $("chartTooltipRows").innerHTML = `<div>充值余额 ${formatBalance(point.toppedUp, quotaTimeline.currency)}</div><div>赠送余额 ${formatBalance(point.granted, quotaTimeline.currency)}</div>`;
    if (point.origin === "platform-ledger-daily") $("chartTooltipRows").innerHTML += "<div>官方日账单回算</div>";
  }
  const uniform = window.UsageCharts.uniformRemaining(quotaTimeline?.cycle, point.at);
  if (uniform != null) $("chartTooltipRows").innerHTML += `<div>匀速参考剩余 ${formatCursorPct(uniform)}</div><div>实际水位${point.remainingPercent >= uniform ? "高于" : "低于"}参考 ${Math.abs(point.remainingPercent - uniform).toFixed(2)} 个百分点</div>`;
  $("chartTooltipMeta").textContent = quotaTimeline?.cycle?.label || "";
  const firstShow = !chartTooltipVisible;
  chartTooltipVisible = true;
  $("chartTooltip").classList.add("visible");
  $("chartTooltip").setAttribute("aria-hidden", "false");
  moveChartTooltip(event.clientX, event.clientY, firstShow);
}

document.querySelectorAll(".tab").forEach((button) => {
  button.addEventListener("click", () => setActiveTab(button.dataset.tab, true));
});
$("trendChart").addEventListener("pointermove", handleChartPointerMove, { passive: true });
$("trendChart").addEventListener("pointerleave", hideChartTooltip);
$("levelChart").addEventListener("pointermove", handleLevelPointerMove, { passive: true });
$("levelChart").addEventListener("pointerleave", hideChartTooltip);
$("levelPoolSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-level-pool]");
  if (!button || button.disabled) return;
  settings.quotaLevelPool = button.dataset.levelPool;
  selectedCycleKey = null;
  window.widget.saveSettings({ quotaLevelPool: settings.quotaLevelPool });
  loadQuotaTimeline();
});
$("levelCycleSelect").addEventListener("change", (event) => {
  selectedCycleKey = event.target.value || null;
  loadQuotaTimeline();
});
$("balanceRangeSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-balance-range]");
  if (!button) return;
  settings.balanceRange = button.dataset.balanceRange;
  selectedCycleKey = null;
  window.widget.saveSettings({ balanceRange: settings.balanceRange });
  loadQuotaTimeline();
});
$("eventSourceSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-event-source]");
  if (!button) return;
  settings.eventSource = button.dataset.eventSource;
  window.widget.saveSettings({ eventSource: settings.eventSource });
  loadEventPage(0);
});
$("eventSearch").addEventListener("input", (event) => {
  eventQueryDraft = event.target.value;
  eventPageRequest += 1;
  clearTimeout(eventSearchTimer);
  eventSearchTimer = setTimeout(() => loadEventPage(0), 220);
});
$("eventExportCsv").addEventListener("click", () => exportEvents("csv"));
$("eventExportJson").addEventListener("click", () => exportEvents("json"));
$("pricingSourceSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-pricing-source]");
  if (!button) return;
  settings.pricingSource = button.dataset.pricingSource;
  window.widget.saveSettings({ pricingSource: settings.pricingSource });
  loadPricingCatalog();
});
$("pricingSnapshotSelect").addEventListener("change", (event) => {
  selectedPricingId = event.target.value ? Number(event.target.value) : null;
  loadPricingCatalog();
});
document.querySelectorAll("[data-source]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.dataSource = button.dataset.source;
    const view = settings.trendRange === "custom"
      ? customTrendUsage?.sources?.[settings.dataSource]
      : snapshot.data?.sources?.[settings.dataSource];
    const partial = { dataSource: settings.dataSource };
    if (settings.trendMetric === "equivalentCostCents" && view && !view.costAvailable) {
      settings.trendMetric = "total";
      partial.trendMetric = "total";
    }
    window.widget.saveSettings(partial);
    renderActiveView(snapshot.data);
  });
});
document.querySelectorAll("[data-precision]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.modelPrecision = button.dataset.precision;
    window.widget.saveSettings({ modelPrecision: settings.modelPrecision });
    if (snapshot.data) renderModels(snapshot.data);
  });
});
document.querySelectorAll("[data-range]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.trendRange = button.dataset.range;
    window.widget.saveSettings({ trendRange: settings.trendRange });
    if (snapshot.data) renderTrends(snapshot.data);
  });
});
document.querySelectorAll("[data-metric]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.trendMetric = button.dataset.metric;
    window.widget.saveSettings({ trendMetric: settings.trendMetric });
    if (snapshot.data) renderTrends(snapshot.data);
  });
});

$("trendCustomUnit").addEventListener("change", () => {
  const unit = window.TrendRange.units[$("trendCustomUnit").value];
  $("trendCustomHint").textContent = `按${unit.bucketLabel}聚合 · N 为 1–100`;
});
$("trendCustomForm").addEventListener("submit", (event) => {
  event.preventDefault();
  let range;
  try {
    range = window.TrendRange.normalize({ count: $("trendCustomCount").value, unit: $("trendCustomUnit").value });
  } catch (error) {
    $("trendCustomHint").textContent = error.message;
    return;
  }
  settings.trendRange = "custom";
  settings.trendCustomCount = range.count;
  settings.trendCustomUnit = range.unit;
  window.widget.saveSettings({ trendRange: "custom", trendCustomCount: range.count, trendCustomUnit: range.unit });
  loadCustomTrends();
  if (snapshot.data) renderTrends(snapshot.data);
});

$("breakdownBtn").addEventListener("click", () => {
  settings.trendBreakdown = !settings.trendBreakdown;
  settings.trendModelBreakdown = false;
  const partial = { trendBreakdown: settings.trendBreakdown, trendModelBreakdown: false };
  if (settings.trendBreakdown && settings.trendMetric === "effective") {
    settings.trendMetric = "total";
    partial.trendMetric = "total";
  }
  window.widget.saveSettings(partial);
  if (snapshot.data) renderTrends(snapshot.data);
});
$("speedBreakdownBtn").addEventListener("click", () => {
  settings.trendSpeedBreakdown = !settings.trendSpeedBreakdown;
  settings.trendModelBreakdown = false;
  window.widget.saveSettings({ trendSpeedBreakdown: settings.trendSpeedBreakdown, trendModelBreakdown: false });
  if (snapshot.data) renderTrends(snapshot.data);
});
$("modelBreakdownBtn").addEventListener("click", () => {
  settings.trendModelBreakdown = !settings.trendModelBreakdown;
  if (settings.trendModelBreakdown) {
    settings.trendBreakdown = false;
    settings.trendSpeedBreakdown = false;
  }
  window.widget.saveSettings({ trendModelBreakdown: settings.trendModelBreakdown,
    trendBreakdown: settings.trendBreakdown, trendSpeedBreakdown: settings.trendSpeedBreakdown });
  if (snapshot.data) renderTrends(snapshot.data);
});

$("refreshBtn").addEventListener("click", () => window.widget.refresh());
async function refreshPriceCatalog() {
  const buttons = [$("priceBtn"), $("priceQuickBtn")];
  if (buttons.some((button) => button.disabled)) return;
  buttons.forEach((button) => { button.disabled = true; });
  $("priceBtn").classList.add("spinning");
  try {
    const result = await window.widget.refreshPricing();
    if (!result?.ok) throw new Error(result?.error || "价目表更新失败");
    await loadPricingCatalog();
    const errors = result.data?.pricing?.refreshErrors || [];
    showToast(errors.length ? `价格更新未全部成功，保留可用价格：${errors.join("；")}` : "价目表已更新", errors.length > 0);
  } catch (error) {
    showToast(error.message || "价目表更新失败", true);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
    $("priceBtn").classList.remove("spinning");
  }
}
$("priceBtn").addEventListener("click", refreshPriceCatalog);
$("priceQuickBtn").addEventListener("click", refreshPriceCatalog);
$("fullscreenBtn").addEventListener("click", () => setFullscreen());
let titlebarPointer = null;
const titlebarControls = ".window-actions, button, input, select, a";
$("titlebar").addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || windowState.fullscreen || windowState.fullscreenTransition || fullscreenRequestInFlight || event.target.closest(titlebarControls)) return;
  titlebarPointer = event.pointerId;
  $("titlebar").setPointerCapture(event.pointerId);
  window.widget.titlebarDrag?.("start");
});
$("titlebar").addEventListener("pointermove", (event) => {
  if (event.pointerId === titlebarPointer && !windowState.fullscreen) window.widget.titlebarDrag?.("move");
});
function endTitlebarDrag(event) {
  if (event && event.pointerId !== titlebarPointer) return;
  const pointer = titlebarPointer;
  titlebarPointer = null;
  if (pointer === null) return;
  if ($("titlebar").hasPointerCapture(pointer)) $("titlebar").releasePointerCapture(pointer);
  window.widget.titlebarDrag?.("end");
}
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
  $("titlebar").addEventListener(name, endTitlebarDrag);
}
window.addEventListener("blur", () => endTitlebarDrag());
$("titlebar").addEventListener("dblclick", (event) => {
  if (event.button !== 0 || event.target.closest(titlebarControls)) return;
  event.preventDefault();
  setFullscreen();
});
$("exitFullscreenBtn").addEventListener("click", () => setFullscreen(false));
$("orbBtn").addEventListener("click", () => window.widget.saveSettings({ orbMode: true, compact: false }));
$("closeBtn").addEventListener("click", () => window.widget.hide());
$("dashBtn").addEventListener("click", () => window.widget.openDashboard());
$("compactBtn").addEventListener("click", () => window.widget.saveSettings({ compact: !settings.compact, orbMode: false }));
$("smartBtn").addEventListener("click", () => setSmartPanel(!smartPanelOpen));
$("healthBtn").addEventListener("click", () => setSmartPanel(true));
$("smartCloseBtn").addEventListener("click", () => setSmartPanel(false));
$("overviewRoot").addEventListener("click", (event) => {
  const currency = event.target.closest("[data-ov-balance]")?.dataset.ovBalance;
  if (currency) {
    settings.quotaLevelPool = `deepseek-balance-${currency}`;
    selectedCycleKey = null;
    window.widget.saveSettings({ quotaLevelPool: settings.quotaLevelPool });
    setActiveTab("levels", true);
    return;
  }
  const toggle = event.target.closest("[data-ov-toggle]");
  if (!toggle || document.body.classList.contains("fullscreen") || document.body.classList.contains("compact")) return;
  const source = toggle.dataset.ovToggle;
  const open = !overviewExpanded.has(source);
  if (open) overviewExpanded.add(source);
  else overviewExpanded.delete(source);
  toggle.setAttribute("aria-expanded", String(open));
  const card = toggle.closest(".ov-source");
  card.classList.toggle("open", open);
  if (open) card.scrollIntoView({ behavior: reducedMotion() ? "instant" : "smooth", block: "nearest" });
});
$("motionSelect").addEventListener("change", (event) => window.widget.saveSettings({ motionPreference: event.target.value }));
$("startupToggle").addEventListener("change", (event) => window.widget.saveSettings({ openAtLogin: event.target.checked }));
$("taskbarMetersToggle").addEventListener("change", (event) => window.widget.saveSettings({ taskbarMeters: event.target.checked }));
$("taskbarSecondaryToggle").addEventListener("change", (event) => window.widget.saveSettings({ taskbarMetersSecondary: event.target.checked }));
// WIP: 智能贴边、额度提醒、提醒阈值有严重 bug，入口已关闭。
$("smartDockToggle").addEventListener("change", (event) => window.widget.saveSettings({ smartDock: event.target.checked }));
$("privacyToggle").addEventListener("change", (event) => window.widget.saveSettings({ privacyMode: event.target.checked }));
$("alertToggle").addEventListener("change", (event) => window.widget.saveSettings({ quotaAlerts: event.target.checked }));
$("alertThresholdSelect").addEventListener("change", (event) => window.widget.saveSettings({ alertThreshold: Number(event.target.value) }));
$("modelRangeSelect").addEventListener("change", (event) => loadModelRange(event.target.value));
document.querySelectorAll("[data-model-view]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.modelView = button.dataset.modelView;
    window.widget.saveSettings({ modelView: settings.modelView });
    if (snapshot.data) renderModels(snapshot.data);
  });
});
document.querySelectorAll("[data-model-metric]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.modelMetric = button.dataset.modelMetric;
    window.widget.saveSettings({ modelMetric: settings.modelMetric });
    if (snapshot.data) renderModels(snapshot.data);
  });
});
$("modelList").addEventListener("click", (event) => {
  const toggle = event.target.closest("[data-md-toggle]");
  if (!toggle || document.body.classList.contains("fullscreen")) return;
  const key = toggle.dataset.mdToggle;
  const open = !modelExpanded.has(key);
  if (open) modelExpanded.add(key);
  else modelExpanded.delete(key);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.closest(".md-row").classList.toggle("open", open);
  modelListHtml = "";
});
document.querySelectorAll(".ls-logo[data-brand]").forEach((node) => {
  const icon = window.ReceiptBrandIcons?.[OVERVIEW_BRAND_ICONS[node.dataset.brand]];
  node.innerHTML = icon ? `<img src="${icon}" alt="">`
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/></svg>';
});
for (const type of ["pointerover", "focusin", "click"]) {
  $("modelDonutContent").addEventListener(type, (event) => {
    const target = event.target.closest("[data-donut-index]");
    if (target) highlightModelDonut(Number(target.dataset.donutIndex));
  });
}
$("modelDonutContent").addEventListener("pointerleave", () => highlightModelDonut());
$("modelDonutContent").addEventListener("focusout", (event) => {
  if (!$("modelDonutContent").contains(event.relatedTarget)) highlightModelDonut();
});
$("orbPrevBtn").addEventListener("click", () => changeOrbPool(-1));
$("orbNextBtn").addEventListener("click", () => changeOrbPool(1));
document.querySelectorAll("[data-orb-display]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.orbDisplayMode = button.dataset.orbDisplay;
    window.widget.saveSettings({ orbDisplayMode: settings.orbDisplayMode });
    renderOrb(snapshot.data);
  });
});
const orbShapeSwitch = $("orbShapeSwitch");
if (orbShapeSwitch) {
  orbShapeSwitch.addEventListener("click", (event) => {
    const button = event.target.closest("[data-orb-shape]");
    if (!button) return;
    const shape = window.LiquidPool.normalizeTankShape(button.dataset.orbShape);
    if (shape === currentTankShape()) return;
    settings.orbPoolShape = shape;
    window.widget.saveSettings({ orbPoolShape: shape });
    renderOrb(snapshot.data);
  });
}
const orbCombinedBtn = $("orbCombinedBtn");
if (orbCombinedBtn) {
  orbCombinedBtn.addEventListener("click", () => {
    settings.orbPoolCombined = !settings.orbPoolCombined;
    window.widget.saveSettings({ orbPoolCombined: settings.orbPoolCombined });
    render();
  });
}
$("orbRestoreBtn").addEventListener("click", () => window.widget.saveSettings({ orbMode: false }));
$("orbRefreshBtn").addEventListener("click", () => window.widget.refresh());
$("orbHideBtn").addEventListener("click", () => window.widget.hide());
$("intervalSelect").addEventListener("change", (event) => {
  settings.intervalMs = Number(event.target.value);
  window.widget.saveSettings({ intervalMs: settings.intervalMs });
  renderStatus();
});
$("opacity").addEventListener("input", (event) => {
  settings.opacity = Number(event.target.value) / 100;
  window.widget.setOpacity(settings.opacity);
});
$("opacity").addEventListener("change", () => window.widget.saveSettings({ opacity: settings.opacity }));

window.widget.onSnapshot((next) => {
  snapshotPushed = true;
  recordLiquidSnapshot(next, true);
  snapshot = next;
  if (next.loading) {
    renderStatus();
    if (smartPanelOpen) renderSourceHealth();
    return;
  }
  customTrendKey = null;
  customTrendRequest += 1;
  customTrendLoading = false;
  if (next.data?.modelUsage?.key === settings.modelRange) modelUsage = next.data.modelUsage;
  if (next.data?.quotaTimeline && !quotaTimeline) quotaTimeline = next.data.quotaTimeline;
  if (settings.activeTab === "levels") loadQuotaTimeline();
  if (settings.activeTab === "events") loadEventPage(eventPage?.offset || 0);
  if (settings.activeTab === "pricing") loadPricingCatalog();
  scheduleRender();
});
window.widget.onSettings((next) => {
  settings = { ...settings, ...next };
  if (settings.orbMode && smartPanelOpen) setSmartPanel(false);
  scheduleRender();
});
window.widget.onWindowState((next) => {
  applyWindowState(next);
});
window.widget.onWindowMotion?.(handleWindowMotion);
window.widget.onFullscreenRequest?.(setFullscreen);

window.addEventListener("keydown", (event) => {
  if (event.key === "Tab" && smartPanelOpen) {
    const items = [...$("smartPanel").querySelectorAll("button, select, input, summary")].filter((item) => !item.disabled && item.getClientRects().length);
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    return;
  }
  if (event.key === "Escape" && smartPanelOpen) {
    event.preventDefault();
    setSmartPanel(false);
  } else if (event.key === "F11" || (event.key === "Escape" && windowState.fullscreen)) {
    event.preventDefault();
    setFullscreen(event.key === "Escape" ? false : undefined);
  } else if (settings.orbMode && event.key === "Escape") {
    event.preventDefault();
    window.widget.saveSettings({ orbMode: false });
  } else if (settings.orbMode && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    changeOrbPool(event.key === "ArrowLeft" ? -1 : 1);
  }
});

document.documentElement.addEventListener("mouseenter", () => window.widget.setPointerPresence?.(true));
document.documentElement.addEventListener("mouseleave", () => window.widget.setPointerPresence?.(false));

systemMotion.addEventListener("change", scheduleRender);
document.addEventListener("visibilitychange", () => {
  document.body.classList.toggle("view-hidden", document.hidden);
  if (document.hidden) { stopLiquidAnimation(); hideChartTooltip(); }
  else scheduleRender();
});
new ResizeObserver(() => {
  if (!document.hidden && settings.orbMode && settings.orbDisplayMode === "pool" && reducedMotion()) drawLiquid(0);
}).observe($("orbPoolGallery"));
setInterval(() => {
  if (document.hidden) return;
  renderStatus();
  if (settings.orbMode && !windowState.fullscreen) {
    // Only countdown text depends on the clock. Quota amounts come from snapshots.
    renderOrbResets(snapshot.data);
  }
}, 1000);
Promise.all([window.widget.getSettings(), window.widget.getSnapshot(), window.widget.getWindowState()]).then(([savedSettings, initialSnapshot, initialWindowState]) => {
  settings = { ...settings, ...savedSettings };
  if (!snapshotPushed) snapshot = initialSnapshot;
  recordLiquidSnapshot(snapshot, false);
  modelUsage = snapshot.data?.modelUsage || null;
  quotaTimeline = snapshot.data?.quotaTimeline || null;
  windowState = { ...windowState, ...initialWindowState };
  if ($("eventSearch")) $("eventSearch").value = eventQueryDraft;
  render();
  if (settings.activeTab === "levels") loadQuotaTimeline();
  if (settings.activeTab === "events") loadEventPage(0);
  if (settings.activeTab === "pricing") loadPricingCatalog();
});

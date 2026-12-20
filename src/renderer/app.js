const $ = (id) => document.getElementById(id);

let snapshot = { ok: false, loading: true, data: null };
let snapshotPushed = false;
let windowState = { fullscreen: false };
let modelUsage = null;
let modelUsageRequest = 0;
let quotaTimeline = null;
let quotaTimelineRequest = 0;
let levelChartFrame = 0;
let levelProviderKey = "";
let levelPeriodKey = "";
const providerLevelPools = {};
const levelProviderPool = {};
let eventPage = null;
let eventPageRequest = 0;
let pricingCatalog = null;
let pricingCatalogRequest = 0;
let eventQueryDraft = "";
let eventSearchTimer = null;
const eventQueries = new Map();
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
let activityHoveredCell = null;
let activityByDay = new Map();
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
  fullscreenLayout: "features",
  fullscreenProvider: "all",
  modelRange: "month1",
  modelPrecision: "coarse",
  modelProviderDimension: "model",
  modelView: "list",
  modelMetric: "total",
  trendRange: "day",
  trendCustomCount: 1,
  trendCustomUnit: "day",
  trendMetric: "total",
  trendBreakdown: false,
  trendSpeedBreakdown: false,
  trendModelBreakdown: false,
  heatModelSort: false,
  heatDollar: false,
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

const SOURCE_NAMES = { cursor: "Cursor", codex: "Codex", claude: "Claude Code", deepseek: "DeepSeek Harness", devin: "Devin", kimi: "Kimi Code", antigravity: "Antigravity", zcode: "ZCode" };
function formatBalance(value, currency = "CNY") {
  return value == null || !Number.isFinite(Number(value)) ? "—" : `${currency === "CNY" ? "¥" : "$"}${Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4, useGrouping: false })}`;
}
function sourceName(source) {
  return SOURCE_NAMES[source] || "Cursor";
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

function orbSourceIsFree(d, source) {
  const provider = source === "cursor" ? d : d?.[source];
  return window.OfficialQuota.isFreePlan(provider?.planName, source)
    || window.OfficialQuota.isFreePlan(provider?.subscription?.planName, source);
}

function quotaPools(d) {
  if (!d) return [];
  const pools = [];
  const now = Date.now();
  const addPool = (id, name, quota, detail, precision, source) => {
    const remaining = window.OfficialQuota.remaining(quota, now);
    if (remaining == null || orbSourceIsFree(d, source)) return;
    const dollars = window.OfficialQuota.dollarQuota(quota);
    pools.push({
      id, name, source, detail, precision, remaining, used: 100 - remaining,
      speedUsage: quota.speedUsage,
      capacityCents: dollars.limit,
      remainingCents: dollars.remaining,
      resetsAt: quota.resetsAt,
      startsAt: quota.startsAt,
    });
  };
  const shared = d.subscriptionKind === "x-subscription";
  addPool("cursor-models", shared ? "X 共享周额度" : "Cursor 模型池", d.cursorModels, "Grok / Composer", 2, "cursor");
  addPool("cursor-api", "Cursor 三方模型池", d.otherModels, "Claude / GPT 等", 2, "cursor");
  for (const [index, quota] of codexQuotaWindows(d.codex).entries()) {
    const key = quota.windowMinutes || quota.slot || `slot-${index}`;
    addPool(`codex-window-${key}`, `Codex · ${quota.name || "额度窗口"}`, quota,
      formatQuotaReset(quota.resetsAt) || "重置时间未知", 0, "codex");
  }
  for (const quota of claudeQuotaWindows(d.claude)) {
    addPool(`claude-window-${quota.windowMinutes}`, `Claude · ${quota.name}`, quota,
      claudeQuotaTiming(quota), 0, "claude");
  }
  for (const [source, provider] of [
    ["devin", d.devin], ["kimi", d.kimi], ["antigravity", d.antigravity], ["zcode", d.zcode],
  ]) {
    for (const quota of provider?.quota?.windows || []) {
      const id = source === "devin" ? `devin-window-${quota.windowMinutes}` : quota.id;
      const detail = source === "zcode"
        ? [zcodeQuotaAmount(quota), zcodeQuotaTiming(quota)].filter(Boolean).join(" · ")
        : formatQuotaReset(quota.resetsAt) || "重置时间未知";
      const cached = provider.subscription?.cached || quota.cached ? " · 缓存" : "";
      addPool(id, `${sourceName(source)} · ${quota.name}`, quota, detail + cached, 2, source);
    }
  }
  return pools;
}

function claudeQuotaWindows(claude) {
  return (claude?.quota?.windows || []).slice()
    .sort((a, b) => Number(a.windowMinutes) - Number(b.windowMinutes));
}

function usagePools(d) {
  const pools = pairAntigravityPools(d, quotaPools(d));
  const scales = window.LiquidPool.sizeScales(pools);
  return pools.map((pool, index) => {
    const sized = { ...pool, sizeScale: scales[index] };
    if (!pool.shortId) return sized;
    const { total, immediate } = window.LiquidPool.dualWindowLevels(pool.weeklyPool?.remaining, pool.shortPool?.remaining);
    const layers = [
      { ...window.LiquidPool.layerTone("cursor-models"), id: "immediate", level: immediate },
      { ...window.LiquidPool.layerTone(immediate == null ? "codex-unknown" : "codex-weekly"),
        id: "week", level: total },
    ];
    return { ...sized, layers };
  });
}

function orbPools(d, displayMode = settings.orbDisplayMode) {
  if (displayMode === "pool") return usagePools(d);
  const pools = quotaPools(d);
  return displayMode === "quota" ? pairAntigravityPools(d, pools) : pools;
}

function pairAntigravityPools(d, pools) {
  if (!pools.some(pool => pool.source === "antigravity")) return pools;
  const pairs = new Map();
  for (const quota of d?.antigravity?.quota?.windows || []) {
    const period = quota.windowMinutes === 10080 ? "week" : quota.windowMinutes === 300 ? "short" : null;
    if (!period || !quota.group || !quota.id) continue;
    if (!pairs.has(quota.group)) pairs.set(quota.group, {});
    pairs.get(quota.group)[period] ??= quota.id;
  }
  const byId = new Map(pools.map(pool => [pool.id, pool]));
  const merged = new Map();
  for (const [group, { week, short }] of pairs) {
    if (!week || !short) continue;
    const weeklyPool = byId.get(week);
    const shortPool = byId.get(short);
    const visible = weeklyPool || shortPool;
    if (!visible) continue;
    const pair = { ...visible, id: week, shortId: short, name: `Antigravity · ${group}`,
      weeklyPool, shortPool };
    merged.set(week, pair);
    merged.set(short, pair);
  }
  return [...new Set(pools.map(pool => merged.get(pool.id) || pool))];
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
    const remainingPercent = window.OfficialQuota.remaining(quota);
    const usedPercent = remainingPercent == null ? null : 100 - remainingPercent;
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
      remainingPercent,
      resetsAt: finiteOrNull(quota.resetsAt),
      forecast: existing && !existing.pending && remainingPercent != null && existing.remainingPercent != null && Math.abs(remainingPercent - existing.remainingPercent) < .01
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

function selectedQuotaPool(pools, d = snapshot.data) {
  const id = settings.orbPool;
  const selected = pools.find(pool => pool.id === id || (pool.shortId && pool.shortId === id));
  if (selected) return selected;
  const source = String(id).split("-")[0];
  if (["antigravity", "zcode", "kimi"].includes(source) && !orbSourceIsFree(d, source)) return undefined;
  const fallback = ["codex", "claude", "devin"].includes(source) ? pools.find(pool => pool.source === source) : null;
  return fallback || pools[0];
}

function currentTankShape() {
  return window.LiquidPool.normalizeTankShape(settings.orbPoolShape);
}

function officialCombinedPools(pools) {
  return pools.flatMap(pool => pool.shortId ? [pool.weeklyPool, pool.shortPool] : [pool])
    .filter(pool => pool?.capacityCents > 0 && pool.remainingCents != null);
}

function poolViewCombined() {
  return settings.orbDisplayMode === "pool" && Boolean(settings.orbPoolCombined)
    && officialCombinedPools(quotaPools(snapshot.data)).length > 0;
}

function liquidCapacityText(pool) {
  return pool?.capacityCents > 0 ? `官方容量 ${formatUsd(pool.capacityCents)}` : "额度百分比";
}

function liquidSurfacePoints(width, height, levelPercent, time, phase, amplitude, back = false) {
  const padding = 3;
  const usableHeight = height - padding * 2;
  const baseline = height - padding - usableHeight * window.LiquidPool.clamp(levelPercent) / 100;
  const points = [];
  for (let index = 0; index < LIQUID_NODES; index += 1) {
    const progress = index / (LIQUID_NODES - 1);
    const x = progress * width;
    const freq = back ? 2.6 : 3.2;
    const speed = back ? -0.0021 : 0.0028;
    const ambient = reducedMotion() ? 0 : Math.sin(progress * Math.PI * freq + time * speed + phase + (back ? 1.4 : 0)) * amplitude * (back ? 0.85 : 1);
    const waveOffset = back ? -liquidState.wave[index] * 0.35 : liquidState.wave[index] * (0.62 + amplitude * 0.12);
    points.push([x, baseline + waveOffset + ambient]);
  }
  return points;
}

function traceLiquidWave(ctx, points, width, height, closeBody = true) {
  ctx.beginPath();
  for (let index = 0; index < points.length; index += 1) {
    const [x, y] = points[index];
    if (!index) ctx.moveTo(x, y);
    else {
      const [px, py] = points[index - 1];
      ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
    }
  }
  const [lx, ly] = points[points.length - 1];
  ctx.lineTo(lx, ly);
  if (closeBody) {
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
  }
}

function liquidFill(ctx, width, height, level, time, options) {
  if (level <= 0.01) return;
  // Subtle translucent back-wave for depth parallax
  if (!reducedMotion()) {
    const backPoints = liquidSurfacePoints(width, height, level, time, options.phase, options.amplitude, true);
    ctx.save();
    traceLiquidWave(ctx, backPoints, width, height, true);
    ctx.globalAlpha = 0.32;
    ctx.fillStyle = options.top;
    ctx.fill();
    ctx.restore();
  }
  const points = liquidSurfacePoints(width, height, level, time, options.phase, options.amplitude, false);
  traceLiquidWave(ctx, points, width, height, true);
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, options.top);
  gradient.addColorStop(1, options.bottom);
  ctx.fillStyle = gradient;
  ctx.fill();
  // Curved specular meniscus highlight following the real wave spline
  ctx.save();
  traceLiquidWave(ctx, points, width, height, false);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.44)";
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  ctx.stroke();
  // Subtle ambient rising micro-bubbles inside the liquid body
  if (!reducedMotion() && level > 14) {
    const topY = height - 3 - (height - 6) * window.LiquidPool.clamp(level) / 100;
    const span = Math.max(8, height - topY - 4);
    ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
    for (let b = 0; b < 3; b += 1) {
      const cycle = ((time * (0.00018 + b * 0.00005) + b * 0.37 + options.phase * 0.13) % 1);
      const bx = width * (0.24 + b * 0.26) + Math.sin(time * 0.0018 + b * 2.1) * 3.5;
      const by = height - 4 - cycle * span;
      const br = 0.9 + (b % 2) * 0.55;
      ctx.globalAlpha = Math.sin(cycle * Math.PI) * 0.35;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
  }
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
      if (layer.level == null || !(level > 0.01)) continue;
      liquidFill(ctx, rect.width, rect.height, level, time, layer);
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
  const card = cards.find((element) => element.dataset.usagePool === effect.id || (element.dataset.shortPool && element.dataset.shortPool === effect.id))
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
  const pools = quotaPools(next.data);
  const nextBaseline = new Map(pools.map((pool) => [pool.id, pool]));
  if (animate && liquidPoolBaseline.size && settings.orbMode && settings.orbDisplayMode === "pool") {
    for (const pool of pools) {
      const previous = liquidPoolBaseline.get(pool.id);
      if (pool.remainingCents == null || previous?.remainingCents == null || previous.resetsAt !== pool.resetsAt) continue;
      const amountCents = previous.remainingCents - pool.remainingCents;
      if (!(amountCents > 0)) continue;
      pendingLiquidEffects.set(pool.id, {
        id: pool.id,
        amountCents,
        levelDelta: Math.max(0, previous.remaining - pool.remaining),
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
  const insights = quotaInsightsForDisplay(d).filter(insight => {
    const source = insight.id === "other-models" ? "cursor" : String(insight.id).split("-")[0];
    return !orbSourceIsFree(d, source);
  });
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

function renderUsagePoolGallery(pools, tank) {
  const gallery = $("orbPoolGallery");
  const shape = currentTankShape();
  const combined = Boolean(tank);
  const signature = JSON.stringify({
    combined,
    shape,
    pools: (combined ? [tank] : pools).map((pool) => [
      pool.id, pool.name, pool.remaining, pool.detail, pool.capacityCents, pool.sizeScale,
      pool.layers?.map((layer) => [layer.id, layer.name, layer.level, layer.remainingCents]),
      pool.shortId && [pool.weeklyPool?.remaining, pool.weeklyPool?.detail, pool.shortPool?.remaining, pool.shortPool?.detail],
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

const DUAL_QUOTA_LAYER_SUMMARY = "分层示意 · 青绿当前可用 · 蓝紫待 5h 重置";

function renderUsagePoolCard(pool, shape) {
  const remaining = formatRemainingPct(pool.remaining);
  const scale = Number(pool.sizeScale) > 0 ? Number(pool.sizeScale) : 1;
  const periods = pool.shortId ? [
    [pool.weeklyPool, "week", "周"],
    [pool.shortPool, "short", "5h"],
  ].map(([quota, id, name]) => ({
    id, name, detail: quota?.detail, percent: quota ? formatRemainingPct(quota.remaining) : "—",
  })) : null;
  const layerSummary = periods && (pool.weeklyPool && pool.shortPool
    ? DUAL_QUOTA_LAYER_SUMMARY
    : "分层待同步");
  const meterAttributes = periods
    ? `role="img" aria-label="${escapeHtml([pool.name, ...periods.map(period => `${period.name}剩余 ${period.percent}`)].join(" · "))}"`
    : `role="meter" aria-label="${escapeHtml(pool.name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Number(pool.remaining).toFixed(2)}"`;
  const layerKey = pool.weeklyPool && pool.shortPool
    ? `<span class="usage-pool-layer-key" title="${layerSummary}"><b>当前可用</b><b>待 5h 重置</b></span>`
    : `<span>${layerSummary}</span>`;
  const details = periods ? `<div class="usage-pool-periods">${periods.map(period =>
    `<div data-period="${period.id}" title="${escapeHtml(period.detail || "等待额度采样")}">
      <small>${period.name}剩余</small><strong>${period.percent}</strong>
    </div>`).join("")}</div>${layerKey}`
    : `<strong>${remaining}<small> 剩余</small></strong><span>${escapeHtml(pool.detail)}</span>`;
  const shortId = periods ? ` data-short-pool="${escapeHtml(pool.shortId)}"` : "";
  return `<article class="usage-pool-card" data-usage-pool="${escapeHtml(pool.id)}"${shortId}>
    <div class="usage-pool-slot">
      <div class="usage-pool-tank" data-tank-shape="${escapeHtml(shape)}" data-tank-scale="${scale.toFixed(4)}" ${meterAttributes}${layerSummary ? ` title="${layerSummary}"` : ""}>
        <span class="usage-pool-glass" aria-hidden="true"></span>
        <canvas class="usage-liquid" data-pool-id="${escapeHtml(pool.id)}" aria-hidden="true"></canvas>
        <i class="orb-drain" aria-hidden="true"></i>
        <output class="orb-damage" aria-live="polite"></output>
      </div>
    </div>
    <div class="usage-pool-info">
      <b>${escapeHtml(pool.name)}</b>
      ${details}
    </div>
  </article>`;
}

function renderCombinedPoolCard(tank, shape) {
  const pct = formatCursorPct(tank.remaining);
  const legend = `<div class="usage-pool-legend combined-legend">${tank.layers.map((layer) => {
    const amount = formatUsd(layer.remainingCents);
    const names = { "cursor-models": "模型", "cursor-api": "三方" };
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
      <strong>${escapeHtml(pct)}<small> 可用</small></strong>
      <span>${escapeHtml(liquidCapacityText(tank))}</span>
      ${legend}
    </div>
  </article>`;
}

function renderDualQuotaOrb(ring, pool) {
  const { weeklyPool, shortPool } = pool;
  const week = weeklyPool?.remaining ?? null;
  const short = shortPool?.remaining ?? null;
  const levels = window.LiquidPool.dualWindowLevels(week, short);
  const minimumArc = 10 / 3.6;
  const total = levels.total > 0 ? Math.max(levels.total, minimumArc) : 0;
  const shortEnd = levels.immediate > 0 ? Math.min(total, Math.max(levels.immediate, 22 / 3.6)) : 0;
  const weekOnly = total - shortEnd;
  const gap = shortEnd > 0 && weekOnly > 4 / 3.6 ? Math.min(5 / 3.6, weekOnly * 0.35) : 0;
  ring.className = levels.immediate == null ? "orb-ring quota-mode dual-quota unknown-split" : "orb-ring quota-mode dual-quota";
  ring.style.setProperty("--orb-short-end", `${shortEnd}%`);
  ring.style.setProperty("--orb-week-start", `${shortEnd + gap}%`);
  ring.style.setProperty("--orb-used-end", `${total}%`);
  const display = value => value == null ? "—" : formatCursorPct(value);
  const summary = `周剩余 ${display(week)} · 5h 剩余 ${display(short)}`;
  const layerSummary = levels.immediate == null ? "分层待同步" : DUAL_QUOTA_LAYER_SUMMARY;
  const resetDetail = [
    weeklyPool && `周 ${weeklyPool.detail}`, shortPool && `5h ${shortPool.detail}`,
  ].filter(Boolean).join(" · ");
  ring.setAttribute("aria-label", `${pool.name}剩余额度`);
  ring.setAttribute("aria-valuenow", String(week ?? short));
  ring.setAttribute("aria-valuetext", summary);
  ring.title = [summary, layerSummary, resetDetail].filter(Boolean).join("\n");
  $("orbPercent").textContent = display(week);
  $("orbValueLabel").textContent = "周剩余";
  $("orbCapacity").textContent = `5h 剩余 ${display(short)}`;
  $("orbPoolName").textContent = pool.name;
  $("orbPoolDetail").textContent = layerSummary;
  scheduleGliderSync();
}

function renderOrb(d) {
  if (!settings.orbMode || windowState.fullscreen) { stopLiquidAnimation(); return; }
  const displayMode = ["quota", "speed", "pool"].includes(settings.orbDisplayMode) ? settings.orbDisplayMode : "quota";
  if (displayMode !== "pool") stopLiquidAnimation();
  const pools = orbPools(d, displayMode);
  const officialPools = displayMode === "pool" ? officialCombinedPools(pools) : [];
  const tank = settings.orbPoolCombined && officialPools.length ? window.LiquidPool.combinedTank(officialPools) : null;
  const selected = displayMode === "pool" ? pools[0] : selectedQuotaPool(pools, d);
  const ring = $("orbRing");
  ring.title = "";
  ring.setAttribute("aria-label", displayMode === "pool" ? "可用额度比例" : "额度已用比例");
  renderOrbResets(d);
  renderOrbShapeSwitch();
  document.body.dataset.tankShape = currentTankShape();
  const combinedBtn = $("orbCombinedBtn");
  if (combinedBtn) {
    combinedBtn.disabled = !officialPools.length;
    combinedBtn.title = officialPools.length ? "合计有官方金额的额度" : "暂无可合计的官方额度金额";
    combinedBtn.classList.toggle("active", Boolean(tank));
    combinedBtn.setAttribute("aria-pressed", String(Boolean(tank)));
  }
  document.querySelectorAll("[data-orb-display]").forEach((button) => {
    button.classList.toggle("active", button.dataset.orbDisplay === displayMode);
    button.setAttribute("aria-pressed", String(button.dataset.orbDisplay === displayMode));
  });
  $("orbRefreshBtn").classList.toggle("spinning", Boolean(snapshot.loading));
  $("orbPrevBtn").disabled = displayMode === "pool" || pools.length < 2;
  $("orbNextBtn").disabled = displayMode === "pool" || pools.length < 2;
  if (displayMode === "pool") renderUsagePoolGallery(pools, tank);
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
    ring.removeAttribute("aria-valuetext");
    $("orbPercent").textContent = "—";
    $("orbValueLabel").textContent = displayMode === "pool" ? "可用" : "已用";
    $("orbCapacity").textContent = "";
    const selectedSource = String(settings.orbPool).split("-")[0];
    const showUnavailable = !orbSourceIsFree(d, selectedSource);
    const antigravitySelected = showUnavailable && selectedSource === "antigravity";
    const zcodeSelected = showUnavailable && selectedSource === "zcode";
    const kimiSelected = showUnavailable && selectedSource === "kimi";
    $("orbPoolName").textContent = antigravitySelected ? "Antigravity" : zcodeSelected ? "ZCode" : kimiSelected ? "Kimi Code" : snapshot.loading ? "正在同步" : "暂无额度";
    $("orbPoolDetail").textContent = antigravitySelected ? String(settings.orbPool).startsWith("antigravity-model-") ? "旧逐模型额度已停用，请选择官方共享组" : d?.antigravity?.subscription?.error || "额度未知，等待本机官方客户端采样" : zcodeSelected ? d?.zcode?.subscription?.error || "额度未知或已重置，等待新采样" : kimiSelected ? d?.kimi?.subscription?.error || "额度未知或已重置，等待新采样" : snapshot.error || "等待可用额度池";
    return;
  }
  if (displayMode === "quota" && selected.shortId) {
    renderDualQuotaOrb(ring, selected);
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
  ring.className = `orb-ring ${displayMode}-mode`;
  const meterValue = displayMode === "pool" ? selected.remaining : selected.used;
  ring.setAttribute("aria-valuenow", Number(meterValue).toFixed(1));
  ring.setAttribute("aria-valuetext", `${selected.name}${displayMode === "pool" ? "可用" : "已用"}${formatPct(meterValue)}`);
  $("orbPercent").textContent = pct(meterValue);
  $("orbValueLabel").textContent = displayMode === "pool" ? "可用" : "已用";
  $("orbCapacity").textContent = displayMode === "pool" ? liquidCapacityText(selected) : "";
  $("orbPoolName").textContent = selected.name;
  $("orbPoolDetail").textContent = displayMode === "speed"
    ? `${unknownPoints > 0.01 ? `未知 ${pct(unknownPoints)} · ` : ""}普通 ${pct(normalPoints)} · Fast ${pct(fastPoints)}`
    : `剩余 ${pct(selected.remaining)} · ${selected.detail}`;
  if (displayMode === "pool") {
    const liquidConfigs = tank ? [tank] : pools;
    ensureLiquidAnimation(liquidConfigs);
    if (tank) {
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
  scheduleGliderSync();
}

function changeOrbPool(direction) {
  const pools = orbPools(snapshot.data);
  if (pools.length < 2) return;
  const selected = selectedQuotaPool(pools, snapshot.data);
  const current = Math.max(0, pools.findIndex((pool) => pool.id === selected?.id));
  const next = pools[(current + direction + pools.length) % pools.length];
  settings.orbPool = next.id;
  window.widget.saveSettings({ orbPool: next.id });
  renderOrb(snapshot.data);
}

const OVERVIEW_SOURCES = ["cursor", "codex", "claude", "devin", "kimi", "deepseek", "zcode", "antigravity"];
const OVERVIEW_BRAND_ICONS = { cursor: "cursor", codex: "openai", claude: "anthropic", devin: "devin", kimi: "kimi", antigravity: "antigravity", zcode: "zcode", deepseek: "deepseek" };
const OVERVIEW_CARD_IDS = { cursor: "cursorPool", codex: "codexPool", claude: "claudePool", devin: "devinPool", kimi: "kimiPool", antigravity: "antigravityPool", zcode: "zcodePool", deepseek: "deepseekPool" };
const OVERVIEW_MISSING_HINTS = {
  cursor: "Cursor 当前额度暂不可用",
  codex: "未找到可读取的 Codex 本机会话",
  claude: "未找到可读取的 Claude Code 本机会话",
  antigravity: "请运行并登录本机 Antigravity，仅读取官方客户端本地状态；支持 ANTIGRAVITY_HOME、ANTIGRAVITY_APP_DATA 和 ANTIGRAVITY_BINARY。",
  zcode: "未找到 ZCode 数据，请先登录本机 ZCode；支持 ZCODE_HOME、ZCODE_DATA_BASE_DIR、ZCODE_SESSIONS_DB、ZCODE_USAGE_CREDENTIALS_FILE。",
  kimi: "未找到 Kimi Code 数据，请先登录本机 Kimi Code；支持 KIMI_CODE_HOME、KIMI_SESSIONS_DIR、KIMI_USAGE_CREDENTIALS_FILE。",
  devin: "未找到 Devin 数据，请先登录本机 Devin CLI；支持 DEVIN_HOME、DEVIN_SESSIONS_DB 与 DEVIN_USAGE_CREDENTIALS_FILE。",
  deepseek: "未找到 DeepSeek Harness 数据。默认读取 ~/.dsh；支持 DSH_HOME、DSH_SESSIONS_DIR 与 DEEPSEEK_API_KEY。",
};
const OVERVIEW_SHORT_NAMES = { cursor: "Cursor", codex: "Codex", claude: "Claude", devin: "Devin", kimi: "Kimi Code", antigravity: "Antigravity", zcode: "ZCode", deepseek: "DeepSeek" };
const overviewProviders = { cursor: overviewCursor, codex: overviewCodex, claude: overviewClaude, devin: overviewDevin, kimi: overviewKimi, deepseek: overviewDeepseek, zcode: overviewZCode, antigravity: overviewAntigravity };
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

function overviewMetering(d, source, tokens, quotaSource, extra = []) {
  const month = d.sources?.[source]?.trends?.month || [];
  const costs = source === "cursor" ? d.costs?.all30Equivalent : d[source]?.costs?.month ?? d[source]?.costs?.d30;
  const cents = costs?.pricedEvents > 0 ? costs.equivalentCostCents
    : month.some((item) => item.pricedEquivalentCostCents != null) ? trendSum(month, "pricedEquivalentCostCents") : null;
  const total = tokens ?? (month.length ? trendSum(month, "total") : null);
  const equivalent = cents == null ? (total > 0 ? "未计价" : "—") : formatUsd(cents);
  return overviewGroup("", [
    overviewKv("近 30 天 Token", overviewTokens(total), source === "cursor" ? "用量含所有已采集账号。额度对应当前登录账号。" : ""),
    overviewKv("近 30 天 API 费用", equivalent, "仅统计已计价记录"),
    overviewKv("额度来源", escapeHtml(quotaSource)),
    ...extra,
  ]);
}

function overviewRing(remaining) {
  const track = `<circle class="ov-ring-track" cx="18" cy="18" r="15" pathLength="100"/>`;
  // Presentation attributes rather than inline styles: the CSP forbids style attributes.
  const value = remaining == null ? ""
    : `<circle class="ov-ring-value" cx="18" cy="18" r="15" pathLength="100" stroke-dasharray="${remaining.toFixed(2)} 100" transform="rotate(-90 18 18)"/>`;
  return `<svg class="ov-ring" viewBox="0 0 36 36" aria-hidden="true">${track}${value}</svg>`;
}

function overviewWindowHtml(w) {
  const remaining = window.OfficialQuota.remaining(w.quota);
  const tone = remaining == null ? "unknown" : toneClass(100 - remaining);
  const atRisk = remaining != null && w.insight?.forecast?.status === "exhaust";
  const title = [w.title, w.sub, w.insight && forecastText(w.insight)].filter(Boolean).join(" · ");
  return `<div class="ov-window ${tone}${atRisk ? " at-risk" : ""}" title="${escapeHtml(title)}">
    ${overviewRing(remaining)}
    <div class="ov-window-copy">
      <span>${escapeHtml(w.label)}</span>
      <b>${remaining == null ? "—" : formatRemainingPct(remaining)}${remaining == null ? "" : "<small>剩余</small>"}</b>
      ${w.amount ? `<small class="ov-token-amount">${escapeHtml(w.amount)}</small>` : ''}
      <small>${escapeHtml(w.sub || "")}</small>
      ${atRisk ? `<em>${escapeHtml(forecastText(w.insight))}</em>` : ""}
    </div>
  </div>`;
}

function overviewSourceHtml(item) {
  const open = overviewExpanded.has(item.source);
  const id = OVERVIEW_CARD_IDS[item.source];
  const action = windowState.fullscreen ? `查看 ${item.name} 供应商详情` : `展开或收起 ${item.name} 明细`;
  const expansion = windowState.fullscreen ? "" : ` aria-expanded="${open}" aria-controls="${id}Detail"`;
  return `<article class="ov-source ${item.source}${open ? " open" : ""}" id="${id}">
    <button type="button" class="ov-source-head" data-ov-toggle="${item.source}"${expansion} title="${escapeHtml(action)}">
      ${overviewLogo(item.source)}
      <span class="ov-source-title"><b><span class="ov-name">${escapeHtml(item.name)}</span><span class="ov-name-short">${escapeHtml(OVERVIEW_SHORT_NAMES[item.source])}</span>${(item.chips || []).join("")}</b><small>${escapeHtml(item.sub || "")}</small></span>
      <span class="ov-head-metric"><b>${item.metric}</b><small>${escapeHtml(item.metricLabel || "今日 Token")}</small></span>
      <svg class="ov-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
    </button>
    <div class="ov-windows">${item.body}</div>
    <div class="ov-detail" id="${id}Detail"><div class="ov-detail-inner">${item.detail}</div></div>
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
  const cycleEnd = shared ? null : d.billingCycleEnd;
  const entry = (quota, label, insight) => {
    const resetsAt = quota?.resetsAt ?? cycleEnd;
    return {
      label, quota: quota && { ...quota, resetsAt },
      sub: !quota ? "暂不可用" : quota.expired || (resetsAt != null && resetsAt <= Date.now())
        ? "已重置 · 等待同步" : formatQuotaReset(resetsAt) || "重置时间未知",
      insight: overviewInsight(d, insight, "cursor"),
    };
  };
  const windows = [entry(models, shared ? "共享周额度" : "Cursor 模型", "cursor-models")];
  if (!shared) windows.push(entry(other, "三方模型", "cursor-api"));
  const billed = d.usageStatus?.available && finiteOrNull(d.costs?.cycleCents) != null
    ? [overviewKv("本周期实际计费", formatUsd(d.costs.cycleCents))] : [];
  return {
    source: "cursor", name: "Cursor", sub: [d.planName, "服务端额度"].filter(Boolean).join(" · "),
    chips: overviewStatusChips(d.sourceStatus?.cursor, d.usageStatus?.error ? [overviewChip("账单滞后", "warning", d.usageStatus.error)] : []),
    metric: overviewTokens(d.tokens?.today?.total),
    body: windows.map(overviewWindowHtml).join(""),
    detail: overviewMetering(d, "cursor", d.tokens?.d30?.total, "Cursor 服务端", billed),
  };
}

function overviewCodex(d) {
  const codex = d.codex;
  if (!codex) return null;
  const insights = quotaInsightsForDisplay(d);
  const pending = insights.filter((item) => item.pending && String(item.id).startsWith("codex-"));
  const rows = codexQuotaWindows(codex).map((quota) => ({
    quota,
    label: quota.name || (quota.windowMinutes ? `${quota.windowMinutes} 分钟额度` : "额度窗口"),
    sub: quota.expired ? "已重置 · 等待同步" : formatQuotaReset(quota.resetsAt) || "重置时间未知",
    insight: insights.find((item) => item.id === `codex-${Number(quota.windowMinutes)}`),
  }));
  const cells = rows.concat(pending.map((insight) => ({ label: insight.label.replace(/^Codex\s*/, ""), sub: "等待 Agent 返回额度" })));
  return {
    source: "codex", name: "Codex", sub: `${codex.planName || "套餐未知"} · Agent 额度`,
    chips: overviewStatusChips(d.sourceStatus?.codex),
    metric: overviewTokens(codex.tokens?.today?.total),
    body: cells.length ? cells.map(overviewWindowHtml).join("") : `<p class="ov-empty">当前套餐额度窗口暂不可用</p>`,
    detail: overviewMetering(d, "codex", null, "Codex Agent"),
  };
}

function claudeQuotaTiming(quota) {
  if (quota.expired) return "已重置 · 等待新采样";
  if (!quota.resetsAt) return "重置时间未知";
  return `${quota.resetEstimated === false ? "" : "约 "}${formatQuotaReset(quota.resetsAt)}`;
}

function overviewClaude(d) {
  const claude = d.claude;
  if (!claude) return null;
  const quota = claude.quota;
  const windows = claudeQuotaWindows(claude);
  const origin = (window) => window.source === "statusline" ? "Claude Code 状态栏" : "Claude 桌面版";
  const rows = windows.map((window) => ({
    quota: window, label: window.name, sub: claudeQuotaTiming(window), title: origin(window),
    insight: overviewInsight(d, `claude-${Number(window.windowMinutes)}`),
  }));
  const chips = [];
  if (quota?.readError) chips.push(overviewChip("读取失败", "danger", quota.readError));
  else if (quota?.stale) chips.push(overviewChip("采样滞后", "warning", `最近采样 ${timeAgo(quota.sampledAt)}`));
  return {
    source: "claude", name: "Claude Code", sub: "本机会话 · 账号额度",
    chips: overviewStatusChips(d.sourceStatus?.claude, chips),
    metric: overviewTokens(claude.tokens?.today?.total),
    body: rows.length ? rows.map(overviewWindowHtml).join("") : `<p class="ov-empty">等待 Claude 状态栏或桌面版返回额度</p>`,
    detail: overviewMetering(d, "claude", claude.tokens?.d30?.total, [...new Set(windows.map(origin))].join(" / ") || "待采样"),
  };
}

function overviewDevin(d) {
  const devin = d.devin;
  if (!devin) return null;
  const subscription = devin.subscription || {};
  const windows = (devin.quota?.windows || []).map((w) => ({
    quota: w, label: w.name,
    sub: w.expired ? "已重置 · 等待新采样" : formatQuotaReset(w.resetsAt) || "重置时间未知",
    insight: overviewInsight(d, `devin-${w.windowMinutes}`),
  }));
  const error = subscription.error || devin.scanErrors?.[0];
  const chips = overviewStatusChips(d.sourceStatus?.devin?.ok === false ? d.sourceStatus.devin : { cached: subscription.cached },
    error ? [overviewChip("异常", "danger", error)] : []);
  return {
    source: "devin", name: "Devin", sub: `${devin.planName || "套餐未知"} · 账户订阅额度`, chips,
    metric: overviewTokens(devin.tokens?.today?.total),
    body: windows.length ? windows.map(overviewWindowHtml).join("") : `<p class="ov-empty">额度待同步</p>`,
    detail: overviewMetering(d, "devin", devin.tokens?.month?.total, "Devin 服务端"),
  };
}

function overviewKimi(d) {
  const kimi = d.kimi;
  if (!kimi) return null;
  const subscription = kimi.subscription || {};
  const windows = (kimi.quota?.windows || []).map((w) => ({
    quota: w, label: w.name,
    sub: w.expired ? "已重置 · 等待新采样" : formatQuotaReset(w.resetsAt) || "重置时间未知",
    insight: overviewInsight(d, w.id),
  }));
  const error = subscription.error || kimi.scanErrors?.[0];
  const chips = overviewStatusChips(d.sourceStatus?.kimi?.ok === false ? d.sourceStatus.kimi : { cached: subscription.cached },
    error ? [overviewChip("异常", "danger", error)] : []);
  return {
    source: "kimi", name: "Kimi Code", sub: `${kimi.planName || "套餐未知"} · 账户订阅额度`, chips,
    metric: overviewTokens(kimi.tokens?.today?.total),
    body: windows.length ? windows.map(overviewWindowHtml).join("") : `<p class="ov-empty">额度待同步</p>`,
    detail: overviewMetering(d, "kimi", kimi.tokens?.month?.total, "Kimi 服务端"),
  };
}
function zcodeQuotaAmount(w) {
  if (w.kind !== 'token-bucket') return '';
  if (w.notStarted) return '尚未生效';
  if (w.expired || w.inactive) return '已到期或暂不可用';
  const value = n => n == null ? '—' : formatInteger(n);
  return `${value(w.remainingTokens)} / ${value(w.totalTokens)} Token`
    + (w.availableTokens != null && w.availableTokens !== w.remainingTokens ? ` · 可用 ${value(w.availableTokens)}` : '')
    + (w.reservedTokens > 0 ? ` · 预占 ${value(w.reservedTokens)}` : '');
}
function zcodeQuotaTiming(w) {
  if (w.notStarted) return w.startsAt ? `${formatDateTime(w.startsAt)} 生效` : '生效时间待确认';
  if (w.expired) return '已到期 · 等待新采样';
  if (w.kind === 'token-bucket') return `${w.period === 'daily' ? '每日额度 · 下次刷新' : '到期'} ${w.resetsAt ? formatDateTime(w.resetsAt) : '时间未知'}`;
  return formatQuotaReset(w.resetsAt) || '重置时间未知';
}
const ANTIGRAVITY_USAGE_NOTE = "Antigravity 按官方 API 价格统计用量费用。输入不含缓存，输出含思考。型号或缓存写入费率未知的请求显示未计价。";
function overviewAntigravity(d) {
  const provider = d.antigravity;
  if (!provider) return null;
  const groups = new Map();
  for (const quota of provider.quota?.windows || []) {
    const group = quota.group || "官方订阅额度";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(overviewWindowHtml({
      quota, label: quota.windowName || quota.name,
      sub: quota.inactive ? "官方已停用" : quota.expired ? "已重置 · 等待采样" : formatQuotaReset(quota.resetsAt) || "重置时间未知",
    }));
  }
  const body = [...groups].map(([group, windows]) => `<section class="ov-quota-group"><h4>${escapeHtml(group)}</h4><div class="ov-quota-group-windows">${windows.join("")}</div></section>`).join("");
  return {
    source: "antigravity", name: "Antigravity", sub: `${provider.planName || "套餐未知"} · 共享订阅额度`,
    chips: overviewStatusChips(d.sourceStatus?.antigravity || { cached: provider.subscription?.cached }),
    metric: overviewTokens(provider.tokens?.today?.total),
    body: body || `<p class="ov-empty">官方共享额度待同步</p>`,
    detail: provider.tokenUsageSupported ? overviewMetering(d, "antigravity", provider.tokens?.month?.total, "Antigravity 官方客户端") : "",
  };
}

function overviewZCode(d) {
  const zcode = d.zcode;
  if (!zcode) return null;
  const subscription = zcode.subscription || {};
  const windows = (zcode.quota?.windows || []).map((w) => ({
    quota: w, label: w.name,
    amount: zcodeQuotaAmount(w),
    sub: `${zcodeQuotaTiming(w)}${w.cached ? " · 缓存" : ""}`,
    insight: overviewInsight(d, w.id),
  }));
  const error = subscription.error || zcode.scanErrors?.[0];
  const chips = overviewStatusChips(d.sourceStatus?.zcode?.ok === false ? d.sourceStatus.zcode : { cached: subscription.cached },
    error ? [overviewChip("异常", "danger", error)] : subscription.warnings?.length ? [overviewChip("部分额度待同步", "warning", subscription.warnings.join("；"))] : []);
  return {
    source: "zcode", name: "ZCode", sub: `${zcode.planName || "套餐未知"} · 账户权益`, chips,
    metric: overviewTokens(zcode.tokens?.today?.total),
    body: windows.length ? windows.map(overviewWindowHtml).join("") : `<p class="ov-empty">额度未知 · 等待官方采样</p>`,
    detail: overviewMetering(d, "zcode", zcode.tokens?.month?.total, "ZCode 服务端"),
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
  const costs = deepseek.historyImport?.costs || [];
  const detail = overviewMetering(d, "deepseek", deepseek.tokens?.month?.total, "DeepSeek 官方钱包", costs.length
    ? [overviewKv("已导入账单实付", costs.map((cost) => formatBalance(cost.amount, cost.currency)).join(" · "))] : []);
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
  const costKnown = series.some((bucket) => bucket.pricedEquivalentCostCents != null);
  const coverage = Number(all?.costCoveragePercent);
  const partial = costKnown && Number.isFinite(coverage) && coverage < 100;
  const now = Date.now();
  const peak = Math.max(0, ...series.map((item) => Number(item.total) || 0));
  const bars = series.map((item, index) => {
    const value = Number(item.total) || 0;
    const height = peak > 0 && value > 0 ? Math.max(2, (value / peak) * 34) : 1.2;
    const state = item.start > now ? "future" : item.end > now ? "current" : value > 0 ? "" : "idle";
    return `<rect class="${state}" x="${index * 10 + 1.5}" y="${(36 - height).toFixed(2)}" width="7" height="${height.toFixed(2)}" rx="0"><title>${escapeHtml(item.label || "")} · ${formatTokens(value)} Token</title></rect>`;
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
        <span>今日总 Token</span>
        <strong>${formatTokens(today.total)}</strong>
      </div>
      <div class="ov-hero-cost"${partial ? ` title="部分请求缺少单价，未计入；30 天计价覆盖 ${formatPct(coverage)}"` : ""}>
        <span>今日 API 费用</span>
        <b>${costKnown ? `${partial ? "≈" : ""}${formatUsd(trendSum(series, "pricedEquivalentCostCents"))}` : "—"}</b>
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

const ACTIVITY_WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function activityTooltipFields(day) {
  const date = new Date(day.start);
  const used = day.total > 0;
  return {
    date: `${date.getMonth() + 1}月${date.getDate()}日 ${ACTIVITY_WEEKDAYS[date.getDay()]}`,
    total: formatTokens(used ? day.total : 0),
    count: formatInteger(day.count),
    empty: used ? "0" : "1",
  };
}

function rememberActivity(activity) {
  activityByDay = new Map();
  for (const week of activity?.weeks || []) {
    for (const day of week.days || []) if (!day.future) activityByDay.set(String(day.start), day);
  }
}

function overviewActivityHtml(activity) {
  if (!activity?.weeks?.length) return "";
  rememberActivity(activity);
  const summary = `有用量 ${formatInteger(activity.activeDays)} 天 · 峰值 ${formatTokens(activity.peak)}`;
  const months = activity.weeks.map((week) => `<span>${escapeHtml(week.label || "")}</span>`).join("");
  const weekdayMarks = ["一", "", "三", "", "五", "", ""];
  const cells = activity.weeks.flatMap((week) => week.days).map((day) => {
    if (day.future) return `<i class="ov-heat-cell pad"></i>`;
    const tip = activityTooltipFields(day);
    return `<i class="ov-heat-cell lv${Number(day.level) || 0}${day.today ? " today" : ""}" data-heat-day="${day.start}" data-heat-date="${escapeHtml(tip.date)}" data-heat-total="${escapeHtml(tip.total)}" data-heat-count="${escapeHtml(tip.count)}" data-heat-empty="${tip.empty}"></i>`;
  }).join("");
  return `<section class="ov-heat" aria-label="近 53 周每日总 Token，合计 ${formatTokens(activity.total)}。${escapeHtml(summary)}">
    <div class="ov-heat-head">
      <span>每日 Token</span>
      <b>${formatTokens(activity.total)}</b>
    </div>
    <div class="ov-heat-plot" aria-hidden="true">
      <div class="ov-heat-months">${months}</div>
      <div class="ov-heat-wdays">${weekdayMarks.map((mark) => `<span>${mark}</span>`).join("")}</div>
      <div class="ov-heat-grid">${cells}</div>
    </div>
    <div class="ov-heat-foot">
      <p class="ov-heat-detail" data-summary="${escapeHtml(summary)}">${escapeHtml(summary)}</p>
      <span class="ov-heat-legend" aria-hidden="true"><span>少</span><i class="lv0"></i><i class="lv1"></i><i class="lv2"></i><i class="lv3"></i><i class="lv4"></i><span>多</span></span>
    </div>
    <div class="ov-heat-switches">
      <label title="按小票的模型顺序：供应商名称、版本从新到旧、同代档位从强到弱"><input type="checkbox" role="switch" data-heat-toggle="sort"${settings.heatModelSort ? " checked" : ""}>模型名排序</label>
      <label title="按官方 API 价格显示费用。没有可核验价格的请求显示未计价"><input type="checkbox" role="switch" data-heat-toggle="dollar"${settings.heatDollar ? " checked" : ""}>API 费用</label>
    </div>
  </section>`;
}

function overviewRecentHtml(last, empty = "本周期还没有可显示的用量事件") {
  if (!last) return `<p class="ov-recent ov-empty">${escapeHtml(empty)}</p>`;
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
  const allInput = parts[0][2] + parts[1][2] + parts[2][2];
  const hitRate = allInput > 0 ? formatPct((parts[2][2] / allInput) * 100) : "—";
  return `<section class="ov-recent" aria-label="最近一次调用">
    <div class="ov-recent-head">
      ${overviewLogo(last.source || "cursor")}
      <span class="ov-source-title"><b>${escapeHtml(window.ModelDisplay.format(last))}</b><small>${sourceName(last.source)} · ${escapeHtml(timeAgo(last.at))}</small></span>
      <span class="ov-head-metric"><b>${last.equivalentCostCents == null ? "—" : formatUsd(last.equivalentCostCents)}</b><small>${last.equivalentCostCents == null ? "价格不可用" : "API 费用"}</small></span>
    </div>
    <div class="ov-recent-kpis" aria-hidden="true">
      <div class="ov-recent-kpi"><span>本次总 Token</span><b>${formatTokens(total)}</b><em>有效 ${formatTokens(effective)}</em></div>
      <div class="ov-recent-kpi"><span>缓存命中率</span><b>${hitRate}</b><em>读缓存 ${formatTokens(parts[2][2])}</em></div>
    </div>
    <div>
      <svg class="ov-share ov-composition" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">${bar}</svg>
      <div class="ov-share-legend ov-composition-legend">
        <span class="total">总<b>${formatTokens(total)}</b></span>
        <span class="total">有效<b>${formatTokens(effective)}</b></span>
        ${parts.map(([key, label, value, cents]) => `<span class="${key}"><i></i>${label}<b>${formatTokens(value)}</b>${cents == null ? "" : `<em>${formatUsd(cents)}</em>`}</span>`).join("")}
      </div>
    </div>
  </section>`;
}

function renderOverview(d) {
  renderVerification(d?.verification);
  if (!d) return;
  const source = currentProvider();
  if (source) {
    updateOverview(providerOverviewHtml(d, source));
    return;
  }
  const items = OVERVIEW_SOURCES.map((source) => overviewProviders[source](d));
  const missing = OVERVIEW_SOURCES.filter((_source, index) => !items[index]);
  const html = `${overviewHeroHtml(d)}
    ${overviewActivityHtml(d.activity)}
    <h3 class="ov-label ov-label-quota">额度与余额</h3>
    <div class="ov-sources">
      ${items.filter(Boolean).map(overviewSourceHtml).join("")}
      ${missing.length ? `<section class="ov-missing" aria-label="未连接的来源">${missing.map((source) =>
        `<div>${overviewLogo(source)}<span><b>${escapeHtml(sourceName(source))}</b><small>${escapeHtml(OVERVIEW_MISSING_HINTS[source])}</small></span></div>`).join("")}</section>` : ""}
    </div>
    <h3 class="ov-label ov-label-recent">最近一次调用</h3>
    ${overviewRecentHtml(d.combined?.lastEvent || d.lastEvent)}`;
  updateOverview(html);
}

function updateOverview(html) {
  const animate = viewEntrance("overview", JSON.stringify([currentProvider() || "all", Boolean(windowState.fullscreen), Boolean(settings.compact)]));
  if (html !== overviewHtml) {
    overviewHtml = html;
    $("overviewRoot").classList.toggle("ov-animate", animate);
    $("overviewRoot").innerHTML = html;
  } else if (animate) {
    const root = $("overviewRoot");
    root.classList.remove("ov-animate");
    void root.offsetWidth;
    root.classList.add("ov-animate");
  }
}

function providerPanelHeader(title, tab, action) {
  return `<div class="provider-panel-head"><h3>${title}</h3><button type="button" data-provider-view="${tab}">${action}<span aria-hidden="true">›</span></button></div>`;
}

function providerOverviewHtml(d, source) {
  const item = overviewProviders[source](d);
  const usage = d.sources?.[source];
  const day = usage?.trends?.day || [];
  const week = usage?.trends?.week || [];
  const hasUsage = Boolean(item || usage?.eventCount);
  const costKnown = week.some((bucket) => bucket.pricedEquivalentCostCents != null);
  const chartPeak = Math.max(1, ...week.map((bucket) => Number(bucket.total) || 0));
  const metrics = [
    ["今日总 Token", item?.metric || (day.length && hasUsage ? formatTokens(trendSum(day, "total")) : "—")],
    ["近 7 天总 Token", week.length && hasUsage ? formatTokens(trendSum(week, "total")) : "—"],
    ["近 7 天 API 费用", costKnown ? formatUsd(trendSum(week, "pricedEquivalentCostCents")) : "—"],
  ];
  const chart = week.length && hasUsage ? `<ol class="provider-week" aria-label="最近 7 天每日总 Token">
    ${week.map((bucket) => {
      const amount = Number(bucket.total) || 0;
      const label = new Date(bucket.start).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
      const height = amount > 0 ? Math.max(2, amount / chartPeak * 100) : 0;
      return `<li title="${escapeHtml(label)} · ${formatTokens(amount)} Token"><span>${formatTokens(amount)}</span><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="0" width="100" height="100" class="provider-week-track"/><rect x="0" y="${100 - height}" width="100" height="${height}"/></svg><small>${escapeHtml(label)}</small></li>`;
    }).join("")}</ol>` : `<p class="ov-empty">暂无可显示的用量趋势</p>`;
  return `<div class="provider-overview ov-root" data-provider="${source}">
    <dl class="provider-metrics">${metrics.map(([label, value]) => `<div><dt>${label}</dt><dd><strong>${value}</strong></dd></div>`).join("")}</dl>
    <div class="provider-overview-grid">
      <section class="provider-panel provider-quota">
        ${providerPanelHeader(source === "deepseek" ? "账户余额" : "订阅额度", "levels", "水位历史")}
        ${item ? `<div class="ov-windows">${item.body}</div>` : `<p class="ov-empty">${escapeHtml(OVERVIEW_MISSING_HINTS[source])}</p>`}
      </section>
      <section class="provider-panel provider-usage">
        ${providerPanelHeader("近 7 天用量", "trends", "消耗趋势")}${chart}
      </section>
      <section class="provider-panel provider-recent">
        ${providerPanelHeader("最近一次调用", "events", "请求明细")}
        ${overviewRecentHtml(usage?.lastEvent, "近 30 天暂无本地用量记录")}
      </section>
      ${item?.detail ? `<section class="provider-panel provider-detail"><div class="provider-panel-head"><h3>计量摘要</h3></div><div class="ov-detail">${item.detail}</div></section>` : ""}
    </div>
  </div>`;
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

const precisionNotes = {
  provider: "按模型供应商汇总。无法识别归属的型号归入「未知供应商」。",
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
const MODEL_PALETTE = ["#10b981", "#3b82f6", "#f59e0b", "#8b5cf6", "#f97316", "#06b6d4", "#ec4899", "#84cc16", "#6366f1", "#eab308"];
const modelExpanded = new Set();
let modelViewKey = "";
let modelListHtml = "";
let modelProviderGroups = [];
let modelProviderAnchor = null;
let modelProviderHideTimer = null;

function modelPaletteColor(index) {
  return index < MODEL_PALETTE.length ? MODEL_PALETTE[index] : `hsl(${(index * 137.508) % 360} 62% 52%)`;
}

function modelLogoHtml(model, brand = window.ReceiptModel?.provider(model)) {
  const icon = brand && window.ReceiptBrandIcons?.[brand];
  return `<span class="md-logo ${brand || "unknown"}" aria-hidden="true">${icon ? `<img src="${icon}" alt="">` : escapeHtml(String(model || "?").slice(0, 1).toUpperCase())}</span>`;
}

function modelRowLogoHtml(row) {
  const brand = row.models ? row.brand ?? OVERVIEW_BRAND_ICONS[row.key] ?? null : undefined;
  return modelLogoHtml(row.name || row.label, brand);
}

function modelProviderTarget(row) {
  return row.models ? ` data-model-provider="${escapeHtml(row.key)}"` : "";
}

function formatModelProviderCost(cents) {
  if (cents == null) return "未计价";
  if (cents > 0 && cents < 1) return "<$0.01";
  return formatUsd(cents);
}

function hideModelProviderTooltip() {
  clearTimeout(modelProviderHideTimer);
  if (!modelProviderAnchor) return;
  modelProviderAnchor.removeAttribute("aria-describedby");
  modelProviderAnchor = null;
  $("modelProviderTooltip").hidden = true;
}

function showModelProviderTooltip(event) {
  const anchor = event.target.closest("[data-model-provider]");
  if (!anchor) return;
  clearTimeout(modelProviderHideTimer);
  if (modelProviderAnchor === anchor) return;
  const group = modelProviderGroups.find((row) => row.key === anchor.dataset.modelProvider);
  if (!group) return;
  hideModelProviderTooltip();
  modelProviderAnchor = anchor;
  anchor.setAttribute("aria-describedby", "modelProviderTooltip");
  const tooltip = $("modelProviderTooltip");
  $("modelProviderTooltipLabel").textContent = group.label;
  $("modelProviderTooltipTotal").textContent = formatModelProviderCost(group.costCents);
  const rows = $("modelProviderTooltipRows");
  rows.innerHTML = `<div class="md-provider-tooltip-row md-provider-tooltip-header"><span>基础模型</span><span>总 Token</span><span>API 等值费用</span></div>`
    + group.models.map((model) => `<div class="md-provider-tooltip-row"><b>${escapeHtml(model.label)}</b><span>${formatTokens(model.total)}</span><span>${escapeHtml(formatModelProviderCost(model.costCents))}</span></div>`).join("");
  tooltip.hidden = false;
  rows.scrollTop = 0;

  const { left, right, top, bottom } = anchor.getBoundingClientRect();
  const edge = 10, gap = 6;
  const maxX = window.innerWidth - tooltip.offsetWidth - edge;
  const maxY = window.innerHeight - tooltip.offsetHeight - edge;
  const beside = right + gap <= maxX || left - gap - tooltip.offsetWidth >= edge;
  const x = right + gap <= maxX ? right + gap : beside ? left - gap - tooltip.offsetWidth : left;
  const y = beside ? top : bottom + gap <= maxY ? bottom + gap : top - gap - tooltip.offsetHeight;
  tooltip.style.translate = `${Math.max(edge, Math.min(x, maxX))}px ${Math.max(edge, Math.min(y, maxY))}px`;
}

function deferModelProviderTooltipHide(event) {
  if (!modelProviderAnchor || modelProviderAnchor.contains(event.relatedTarget) || $("modelProviderTooltip").contains(event.relatedTarget)) return;
  clearTimeout(modelProviderHideTimer);
  modelProviderHideTimer = setTimeout(hideModelProviderTooltip, 160);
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
  const label = precision === "provider" ? row.label : window.ModelDisplay.format(row, { precision });
  const open = modelExpanded.has(key);
  const share = sum > 0 ? (Math.max(0, Number(row.total) || 0) / sum) * 100 : 0;
  const priced = costAvailable && row.costCents != null;
  const cost = priced ? formatUsd(row.costCents) : "未计价";
  const inputs = (Number(row.input) || 0) + (Number(row.cacheRead) || 0) + (Number(row.cacheWrite) || 0);
  const cells = MODEL_PARTS.map((part) => `<span class="${part.className}"><small><i></i>${part.label}</small><b>${formatTokens(row[part.field])}</b><em>${formatUsd(row[part.cost])}</em></span>`).join("")
    + `<span><small>推理 Token</small><b>${formatTokens(row.reasoning)}</b></span>`
    + `<span><small>缓存命中率</small><b>${inputs > 0 ? formatPct(((Number(row.cacheRead) || 0) / inputs) * 100) : "—"}</b></span>`
    + `<span><small>API 费用合计</small><b>${cost}</b><em>${formatInteger(row.count)} 次请求</em></span>`
    + (row.unallocatedCostCents ? `<span><small>未拆分费用</small><b>${formatUsd(row.unallocatedCostCents)}</b></span>` : "");
  return `<article class="md-row${open ? " open" : ""}">
    <button type="button" class="md-row-head" data-md-toggle="${escapeHtml(key)}" aria-expanded="${open}"${row.models ? modelProviderTarget(row) : ` title="${escapeHtml(label)} · 展开或收起明细"`}>
      ${modelRowLogoHtml(row)}
      <span class="md-name"><b>${escapeHtml(label)}</b><small>${formatInteger(row.count)} 次 · 有效 ${formatTokens(row.effective)} · 占 ${share < 0.1 && share > 0 ? "&lt;0.1" : share.toFixed(1)}%</small></span>
      <span class="md-value"><b>${formatTokens(row.total)}</b><small class="${priced ? "" : "unpriced"}">${cost}</small></span>
    </button>
    ${modelBarHtml(row, max)}
    <div class="md-detail"><div class="md-detail-inner">${cells}</div></div>
  </article>`;
}

function renderModels(d) {
  hideModelProviderTooltip();
  modelProviderGroups = [];
  const precision = settings.modelPrecision || "coarse";
  const byProvider = precision === "provider";
  const providerDimension = settings.modelProviderDimension === "agent" ? "agent" : "model";
  const provider = currentProvider();
  const source = providerScope() || settings.dataSource || "all";
  const donut = settings.modelView === "donut";
  $("modelList").hidden = donut;
  $("modelDonutPanel").hidden = !donut;
  $("modelProviderSwitch").hidden = !byProvider;
  document.querySelectorAll("[data-provider-dimension]").forEach((button) => {
    const selected = button.dataset.providerDimension === providerDimension;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll("[data-model-view]").forEach((button) => {
    const selected = (button.dataset.modelView === "donut") === donut;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll("[data-precision]").forEach((button) => {
    const selected = button.dataset.precision === precision;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  document.querySelectorAll("[data-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.source === source);
  });
  const activeUsage = modelUsage?.key === settings.modelRange ? modelUsage : null;
  const view = activeUsage?.sources?.[source] || (provider ? null : activeUsage?.sources?.all);
  if (!view) {
    const option = $("modelRangeSelect").selectedOptions[0];
    const unavailable = Boolean(provider && activeUsage);
    $("modelCount").textContent = unavailable ? "—" : "读取中";
    $("modelSubtitle").textContent = `${option?.textContent || "所选范围"} · ${unavailable ? "该来源暂无统计" : "正在聚合持久化历史"}`;
    const placeholder = `<div class="empty-state md-loading">${unavailable ? "所选范围暂无模型明细" : "正在计算模型用量…"}</div>`;
    modelListHtml = "";
    modelViewKey = "";
    $("precisionNote").textContent = "";
    $("modelList").innerHTML = placeholder;
    $("modelDonutContent").innerHTML = placeholder;
    $("modelDonutNote").textContent = "";
    return;
  }
  const viewKey = [source, precision, byProvider ? providerDimension : "", settings.modelRange, donut ? `donut:${settings.modelMetric}` : "list"].join("|");
  const animate = viewKey !== modelViewKey && !reducedMotion() && !document.hidden;
  modelViewKey = viewKey;
  $("modelCount").textContent = `${formatInteger(view.eventCount)} 次`;
  $("modelSubtitle").textContent = `${view.label || "全部"} · ${view.periodLabel || "当前周期"} · 按总 Token（含缓存）排序`;
  const unknownSpeed = !byProvider && ["all", "codex"].includes(source) ? donut ? " 环状图中 Codex 速度未知的请求并入非 Fast；原始记录不变。" : " Codex 优先持久化服务端响应 service_tier；抓不到响应时回退到本地请求记录，旧记录可能显示速度未知。" : "";
  const note = byProvider && providerDimension === "agent" ? "按发起请求的 Agent 或客户端汇总。" : precisionNotes[precision] + unknownSpeed;
  $("precisionNote").textContent = source !== "antigravity" ? note : byProvider ? `${note} ${ANTIGRAVITY_USAGE_NOTE}` : ANTIGRAVITY_USAGE_NOTE;
  const sourceKey = activeUsage.sources[source] ? source : "all";
  if (donut) { renderModelDonut(activeUsage, view, { source: sourceKey, precision, providerDimension, animate }); return; }
  const rows = (byProvider ? window.UsageCharts.providerRows(activeUsage.sources, { source: sourceKey, providerDimension }) : (view.modelBreakdowns?.[precision] || []).slice())
    .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
  if (byProvider) modelProviderGroups = rows;
  const max = Math.max(1, ...rows.map((row) => Number(row.total) || 0));
  const sum = rows.reduce((acc, row) => acc + Math.max(0, Number(row.total) || 0), 0);
  const legend = `<div class="md-legend" aria-hidden="true">${MODEL_PARTS.map((part) => `<span class="${part.className}"><i></i>${part.label}</span>`).join("")}</div>`;
  const html = rows.length
    ? legend + rows.map((row) => modelRowHtml(row, {
      key: byProvider ? `${providerDimension === "agent" ? "agent" : "provider"}:${row.key}` : `${precision}:${JSON.stringify([row.name || row.label, row.fastKnown === false ? null : Boolean(row.fast), row.effort || ""])}`,
      max, sum, precision, costAvailable: view.costAvailable,
    })).join("")
    : `<div class="empty-state">所选范围暂无模型明细</div>`;
  if (!animate && html === modelListHtml) return;
  modelListHtml = html;
  $("modelList").classList.toggle("animate", animate);
  $("modelList").innerHTML = html;
  scheduleGliderSync();
}

let modelDonutState = null;
function modelColor(key) {
  let hash = 0;
  for (const char of key) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 62% 52%)`;
}
function renderModelDonut(usage, view, { source, precision, providerDimension, animate }) {
  const metric = ["total", "effective", "costCents"].includes(settings.modelMetric) ? settings.modelMetric : "total";
  const label = metric === "costCents" ? "API 费用" : metric === "effective" ? "有效 Token" : "总 Token";
  const groupLabel = precision === "provider" ? providerDimension === "agent" ? "Agent 供应商" : "模型供应商" : "模型";
  const format = metric === "costCents" ? (cents) => cents == null ? "未计价" : formatUsd(cents) : formatTokens;
  const result = window.UsageCharts.modelSlices(usage.sources, { source, precision, metric, providerDimension });
  if (precision === "provider") modelProviderGroups = result.rows;
  modelDonutState = { ...result, metric, label };
  document.querySelectorAll("[data-model-metric]").forEach((button) => button.classList.toggle("active", button.dataset.modelMetric === metric));
  $("modelSubtitle").textContent = `${view.label || "全部"} · ${view.periodLabel || "当前周期"} · ${label}占比`;
  const coverage = Number(view.costCoveragePercent);
  $("modelDonutNote").textContent = `占比按${label}计算，所有${groupLabel}均保留；悬停或聚焦图例查看详情。${metric === "costCents" ? ` 仅统计已知价格，计价覆盖 ${Number.isFinite(coverage) ? formatPct(coverage) : "未知"}。DeepSeek 本机会话按官方费率和消费日汇率计价。` : ""}`;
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
    const title = row.models ? "" : `<title>${escapeHtml(row.label)} · ${escapeHtml(format(row.value))} · ${row.percent.toFixed(2)}%</title>`;
    return `<circle class="md-donut-slice" data-donut-index="${index}"${modelProviderTarget(row)} cx="100" cy="100" r="74" pathLength="100" fill="none" stroke="${modelPaletteColor(index)}" stroke-width="22" stroke-dasharray="${length.toFixed(3)} ${(100 - length).toFixed(3)}" stroke-dashoffset="${(-row.offset).toFixed(3)}" transform="rotate(-90 100 100)">${title}</circle>`;
  }).join("");
  const legend = result.rows.map((row, index) => `<button type="button" class="md-donut-row" data-donut-index="${index}"${modelProviderTarget(row)}>
      <svg class="md-dot" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="0" fill="${modelPaletteColor(index)}"/></svg>
      ${modelRowLogoHtml(row)}
      <span class="md-name"><b>${escapeHtml(row.label)}</b><small>${formatInteger(row.count)} 次 · ${format(row.value)}</small></span>
      <strong>${row.percent.toFixed(row.percent >= 10 ? 1 : 2)}%</strong>
    </button>`).join("");
  content.innerHTML = `<div class="md-donut-visual"><svg class="md-donut-svg" viewBox="0 0 200 200" role="img" aria-label="${label}按${groupLabel}分布"><circle class="md-donut-track" cx="100" cy="100" r="74" fill="none" stroke-width="22"/>${circles}</svg><div class="md-donut-center"><span id="modelDonutLabel">${label}合计</span><strong id="modelDonutValue">${format(result.total)}</strong><small id="modelDonutShare">${result.total > 0 ? `${result.rows.length} 个分组` : "暂无可计算占比的用量"}</small></div></div><div class="md-donut-legend">${legend}</div>`;
  scheduleGliderSync();
}
function highlightModelDonut(index = -1) {
  if (!modelDonutState || !$("modelDonutValue")) return;
  const row = modelDonutState.rows[index];
  const format = modelDonutState.metric === "costCents" ? (cents) => cents == null ? "未计价" : formatUsd(cents) : formatTokens;
  $("modelDonutContent").querySelectorAll("[data-donut-index]").forEach((element) => {
    element.classList.toggle("muted", Boolean(row) && Number(element.dataset.donutIndex) !== index);
    element.classList.toggle("selected", Boolean(row) && Number(element.dataset.donutIndex) === index);
  });
  $("modelDonutLabel").textContent = row?.label || `${modelDonutState.label}合计`;
  $("modelDonutValue").textContent = format(row ? row.value : modelDonutState.total);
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
      const rail = `<rect class="chart-hover-rail" x="${(hitX + 1).toFixed(2)}" y="${top}" width="${Math.max(2, slot - 2).toFixed(2)}" height="${plotHeight}" rx="0" />`;
      if (!stacked) {
        const y = baseY - barHeight;
        return `<g class="chart-column" data-chart-index="${index}">${rail}${hitbox}<rect class="chart-bar" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${barHeight.toFixed(2)}" rx="0"></rect>${label}</g>`;
      }
      let y = baseY;
      const rects = segmentDefs.map((def) => {
        const segment = Math.max(0, segmentValue(item, def));
        const heightValue = segment ? Math.max(1, segment / maxValue * plotHeight) : 0;
        y -= heightValue;
        return `<rect class="chart-segment ${def.className}"${def.color ? ` fill="${def.color}"` : ""} x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${heightValue.toFixed(2)}" rx="0"></rect>`;
      }).join("");
      return `<g class="chart-column" data-chart-index="${index}">${rail}${hitbox}${rects}${label}</g>`;
    })
    .join("");
  const defs = `<defs><linearGradient id="chartMintGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#34d399"/><stop offset="1" stop-color="#10b981"/></linearGradient></defs>`;
  return `<svg class="bar-chart${custom ? " custom-range" : ""}${animate ? " animate" : ""}"${custom ? ` width="${width}"` : ""} viewBox="0 0 ${width} ${height}" role="img" aria-label="消耗柱状图">${defs}${grid}${bars}</svg>`;
}

function customTrendPayload() {
  return { count: settings.trendCustomCount || 1, unit: settings.trendCustomUnit || "day", source: providerScope() || settings.dataSource || "all" };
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
  const provider = currentProvider();
  const source = providerScope() || settings.dataSource || "all";
  const range = settings.trendRange || "day";
  const custom = range === "custom";
  const chart = $("trendChart");
  const scrollKey = `${source}:${custom ? JSON.stringify(customTrendPayload()) : range}`;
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
  const emptyView = { label: source === "all" ? "全部" : sourceName(source), trends: {}, costAvailable: false };
  const view = custom ? customTrendUsage?.sources?.[source] || emptyView
    : d.sources?.[source] || (provider ? emptyView : d.sources?.all || { trends: d.trends, costAvailable: true, label: "Cursor" });
  let metric = settings.trendMetric || "total";
  if (metric === "costCents") metric = "equivalentCostCents";
  const modelBreakdown = Boolean(settings.trendModelBreakdown);
  const breakdown = !modelBreakdown && Boolean(settings.trendBreakdown);
  const speedBreakdown = !modelBreakdown && Boolean(settings.trendSpeedBreakdown);
  if (metric === "equivalentCostCents" && !view.costAvailable) metric = "total";
  if (breakdown && metric === "effective") metric = "total";
  const series = view.trends?.[range] || [];
  const known = metric !== "equivalentCostCents" || series.some((bucket) => bucket.pricedEquivalentCostCents != null);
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
  $("trendTotalLabel").textContent = `${metric === "equivalentCostCents" ? "API 费用" : metric === "effective" ? "有效 Token" : "总 Token"}合计`;
  $("trendTotal").textContent = pending || !known ? "—" : formatMetric(total, metric);
  $("trendPeakLabel").textContent = hasPeak ? `峰值 · ${peak.label || peak.shortLabel}` : "峰值";
  $("trendPeakLabel").title = $("trendPeakLabel").textContent;
  $("chartPeak").textContent = hasPeak ? formatMetric(peak[metric], metric) : "—";
  $("trendAvgLabel").textContent = `平均 / ${bucket}`;
  $("trendAvg").textContent = !pending && known && elapsed.length ? formatMetric(total / elapsed.length, metric) : "—";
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
  const costNotes = [
    (!provider || provider === "codex") && "Codex 按 OpenAI 官方 API 费率，速度未知时采用 Standard。",
    (!provider || provider === "cursor") && "Cursor 使用官方价。",
    (!provider || provider === "deepseek") && "DeepSeek 本机会话按官方费率和消费日汇率计价。",
  ].filter(Boolean).join("");
  $("trendFootnote").textContent = source === "antigravity" ? ANTIGRAVITY_USAGE_NOTE : `覆盖 ${Number.isFinite(coverage) ? formatPct(coverage) : "—"} · 价表 ${priceDate}${costNotes ? ` · ${costNotes}` : ""}`;
  scheduleGliderSync();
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

let chartTooltipLastTime = 0;
function animateChartTooltip(now) {
  chartTooltipFrame = null;
  if (!chartTooltipVisible) { chartTooltipLastTime = 0; return; }
  const dt = chartTooltipLastTime ? Math.min(0.05, Math.max(0.004, (now - chartTooltipLastTime) / 1000)) : 1 / 60;
  chartTooltipLastTime = now;
  const factor = 1 - Math.exp(-22 * dt);
  const position = chartTooltipPosition;
  position.x += (position.targetX - position.x) * factor;
  position.y += (position.targetY - position.y) * factor;
  if (Math.abs(position.targetX - position.x) < 0.12) position.x = position.targetX;
  if (Math.abs(position.targetY - position.y) < 0.12) position.y = position.targetY;
  $("chartTooltip").style.translate = `${position.x.toFixed(2)}px ${position.y.toFixed(2)}px`;
  if (position.x !== position.targetX || position.y !== position.targetY) {
    chartTooltipFrame = requestAnimationFrame(animateChartTooltip);
  } else {
    chartTooltipLastTime = 0;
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
  return `<i></i><b id="legendText">${metric === "effective" ? "有效 Token 新增" : metric === "total" ? "总 Token 新增（含缓存）" : "官方 API 费用"}</b>`;
}

function fillChartTooltip(index) {
  const item = chartTooltipContext.series[index];
  if (!item) return false;
  const metric = chartTooltipContext.metric;
  const breakdown = Boolean(chartTooltipContext.breakdown);
  const speedBreakdown = Boolean(chartTooltipContext.speedBreakdown);
  const modelBreakdown = Boolean(chartTooltipContext.modelBreakdown);
  const unpriced = metric === "equivalentCostCents" && item.count > 0 && item.pricedEquivalentCostCents == null;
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
  $("chartTooltipTotal").textContent = unpriced ? "未计价" : formatMetric(item[metric], metric);
  $("chartTooltipRows").innerHTML = unpriced ? "" : parts.map((part) => {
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
  activityHoveredCell?.classList.remove("is-hovered");
  activityHoveredCell = null;
  $("chartTooltip").classList.remove("visible", "wide", "models");
  $("chartTooltip").setAttribute("aria-hidden", "true");
  $("trendChart")?.querySelector(".bar-chart")?.classList.remove("has-hover");
  $("trendChart")?.querySelectorAll(".chart-column.is-hovered").forEach((column) => column.classList.remove("is-hovered"));
  $("levelChart")?.querySelector(".level-crosshair")?.classList.remove("visible");
  $("levelChart")?.querySelectorAll(".level-dot.is-hovered").forEach((dot) => {
    dot.classList.remove("is-hovered");
    dot.setAttribute("r", "2.4");
  });
  chartTooltipLastTime = 0;
  if (chartTooltipFrame !== null) {
    cancelAnimationFrame(chartTooltipFrame);
    chartTooltipFrame = null;
  }
}

function chartModelGroups(models) {
  const groups = new Map();
  for (const row of models || []) {
    const name = window.ModelDisplay?.descriptor(row.model).name || row.model;
    const key = `${row.source}\0${String(name).toLowerCase()}`;
    const group = groups.get(key) || {
      source: row.source, model: row.model, label: name, total: 0, count: 0,
      costCents: null, unpriced: 0,
    };
    group.total += Number(row.total) || 0;
    group.count += Number(row.count) || 0;
    group.unpriced += Number(row.unpriced) || 0;
    if (row.costCents != null && Number.isFinite(Number(row.costCents))) group.costCents = (group.costCents || 0) + Number(row.costCents);
    groups.set(key, group);
  }
  const names = new Map();
  for (const group of groups.values()) names.set(group.label, (names.get(group.label) || 0) + 1);
  for (const group of groups.values()) if (names.get(group.label) > 1) group.label = `${sourceName(group.source)} · ${group.label}`;
  return [...groups.values()];
}

function activityDollar(group) {
  return { cents: group.costCents, partial: group.unpriced > 0 && group.costCents != null, missing: group.costCents == null };
}

function activityDollarText(amount) {
  if (!amount || amount.missing) return "未计价";
  return `${amount.partial ? "≈" : ""}${formatUsd(amount.cents)}`;
}

function fillActivityTooltip(cell) {
  const day = activityByDay.get(String(cell.dataset.heatDay)) || null;
  const dollar = Boolean(settings.heatDollar);
  const groups = chartModelGroups(day?.models);
  const ordered = settings.heatModelSort && window.ReceiptModel?.compareModels
    ? groups.sort((a, b) => window.ReceiptModel.compareModels(
      { source: a.source, model: a.model, label: a.label },
      { source: b.source, model: b.model, label: b.label },
    ))
    : groups.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, "zh-CN"));
  const shown = ordered.slice(0, 8);
  const metricValue = (group) => {
    if (!dollar) return group.total;
    const amount = activityDollar(group);
    return amount.missing ? null : amount.cents;
  };
  const basis = ordered.reduce((sum, group) => sum + (metricValue(group) || 0), 0);
  const incomplete = dollar && ordered.some((group) => {
    const amount = activityDollar(group);
    return amount.missing || amount.partial;
  });
  $("chartTooltip").classList.toggle("wide", false);
  $("chartTooltip").classList.toggle("models", shown.length > 0);
  $("chartTooltipLabel").textContent = cell.dataset.heatDate || "";
  $("chartTooltipTotal").textContent = dollar
    ? (!ordered.length ? (cell.dataset.heatEmpty === "1" ? formatUsd(0) : "未计价") : (basis === 0 && incomplete ? "未计价" : `${incomplete ? "≈" : ""}${formatUsd(basis)}`))
    : (cell.dataset.heatTotal || "0");
  $("chartTooltipRows").innerHTML = shown.map((group) => {
    const amount = activityDollar(group);
    const value = dollar ? (amount.missing ? null : amount.cents) : group.total;
    const share = basis > 0 && value != null ? value / basis * 100 : 0;
    return `<div class="chart-tooltip-row"><span>${escapeHtml(group.label)}</span><b>${dollar ? activityDollarText(amount) : formatTokens(group.total)}</b><em>${value == null ? "—" : `${share.toFixed(share >= 10 ? 0 : 1)}%`}</em></div>`;
  }).join("");
  const extra = ordered.length > shown.length ? `<span>另有 ${formatInteger(ordered.length - shown.length)} 个模型</span>` : "";
  const note = cell.dataset.heatEmpty === "1" ? "当天无记录" : dollar ? "按官方 API 价格，仅汇总已计价记录" : "包含缓存命中";
  $("chartTooltipMeta").innerHTML = `<span>${escapeHtml(cell.dataset.heatCount || "0")} 次调用</span>${extra}<span>${note}</span>`;
}

function activityCellFromPoint(grid, clientX, clientY) {
  const rect = grid.getBoundingClientRect?.();
  const cells = grid.children;
  if (!rect?.width || !rect?.height || !cells?.length) return null;
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
  const rows = 7;
  const columns = Math.floor(cells.length / rows);
  if (!columns) return null;
  const styles = typeof getComputedStyle === "function" ? getComputedStyle(grid) : {};
  const columnGap = Number.parseFloat(styles.columnGap) || 0;
  const rowGap = Number.parseFloat(styles.rowGap) || 0;
  const column = Math.min(columns - 1, Math.max(0, Math.floor((clientX - rect.left) / ((rect.width - columnGap * (columns - 1)) / columns + columnGap))));
  const row = Math.min(rows - 1, Math.max(0, Math.floor((clientY - rect.top) / ((rect.height - rowGap * (rows - 1)) / rows + rowGap))));
  return cells[column * rows + row] || null;
}

function handleActivityPointerMove(event) {
  const grid = event.target?.closest?.(".ov-heat-grid");
  const cell = (grid && activityCellFromPoint(grid, event.clientX, event.clientY))
    || event.target?.closest?.(".ov-heat-cell")
    || null;
  if (!cell?.dataset?.heatDate || cell.classList.contains("pad")) {
    if (activityHoveredCell) hideChartTooltip();
    return;
  }
  const firstShow = !chartTooltipVisible;
  if (cell !== activityHoveredCell) {
    fillActivityTooltip(cell);
    activityHoveredCell?.classList.remove("is-hovered");
    cell.classList.add("is-hovered");
    activityHoveredCell = cell;
  }
  chartTooltipVisible = true;
  $("chartTooltip").classList.add("visible");
  $("chartTooltip").setAttribute("aria-hidden", "false");
  moveChartTooltip(event.clientX, event.clientY, firstShow);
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
  const observed = (quota) => {
    const remaining = window.OfficialQuota.remaining(quota, at);
    return remaining == null ? null : 100 - remaining;
  };
  return [
    d.cursorModels && { source: "cursor", pool: d.cursorModels.samplePool || d.cursorModels.quotaPool || "cursor-models", timestamp: d.cursorModels.sampledAt ?? at,
      windowMinutes: d.cursorModels.windowMinutes, usedPercent: observed(d.cursorModels),
      resetsAt: d.cursorModels.resetsAt ?? (d.subscriptionKind === "x-subscription" ? null : d.billingCycleEnd),
      startsAt: d.cursorModels.startsEstimated ? null : d.cursorModels.startsAt ?? (d.subscriptionKind === "x-subscription" ? null : d.billingCycleStart) },
    d.otherModels && { source: "cursor", pool: d.otherModels.samplePool || "other-models", timestamp: d.otherModels.sampledAt ?? at,
      usedPercent: observed(d.otherModels), resetsAt: d.otherModels.resetsAt ?? d.billingCycleEnd, startsAt: d.otherModels.startsAt ?? d.billingCycleStart },
    ...codexQuotaWindows(d.codex).map((window) => ({
      source: "codex",
      pool: `${window.slot || "window"}-${window.windowMinutes}`,
      timestamp: window.sampledAt ?? at,
      usedPercent: observed(window),
      windowMinutes: window.windowMinutes,
      resetsAt: window.resetsAt,
    })),
    ...claudeQuotaWindows(d.claude).filter((window) => !window.expired).map((window) => ({
      source: "claude",
      pool: window.pool,
      timestamp: window.sampledAt ?? at,
      usedPercent: observed(window),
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
    ...(d.antigravity?.subscription?.cached ? [] : d.antigravity?.quota?.windows || []).filter(w => !w.expired && !w.inactive).map(w => ({
      source: 'antigravity', pool: w.pool, timestamp: w.sampledAt, usedPercent: w.usedPercent,
      windowMinutes: w.windowMinutes, resetsAt: w.resetsAt, startsAt: w.startsAt,
    })),
    ...(d.zcode?.subscription?.cached ? [] : d.zcode?.quota?.windows || []).filter(w => !w.expired && !w.notStarted && !w.inactive && !w.cached).map(w => ({
      source: "zcode", pool: w.pool, timestamp: w.sampledAt, usedPercent: w.usedPercent,
      windowMinutes: w.windowMinutes, resetsAt: w.resetsAt, startsAt: w.startsAt,
    })),
  ].filter((point) => point && point.usedPercent != null);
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

const LEVEL_PROVIDER_ORDER = ["cursor", "codex", "claude", "deepseek", "devin", "kimi", "zcode", "antigravity"];
const LEVEL_PROVIDER_NAMES = {
  cursor: "Cursor", codex: "Codex", claude: "Claude Code", deepseek: "DeepSeek",
  devin: "Devin", kimi: "Kimi Code", antigravity: "Antigravity", zcode: "ZCode",
};

function levelPoolSource(pool) {
  if (pool?.source) return pool.source;
  const id = String(pool?.id || "");
  if (id.startsWith("other-") || id.startsWith("cursor")) return "cursor";
  return id.split("-")[0] || "cursor";
}

function levelPeriodLabel(pool) {
  return String(pool?.label || "").replace(/^(?:Cursor|Codex|Claude|Devin|DeepSeek|Kimi Code|ZCode|Antigravity)(?:\s+·)?\s+/, "") || pool?.label || "";
}

function levelProviderGroups(pools) {
  const groups = new Map();
  for (const pool of pools || []) {
    const source = levelPoolSource(pool);
    if (!groups.has(source)) groups.set(source, []);
    groups.get(source).push(pool);
  }
  const ordered = [
    ...LEVEL_PROVIDER_ORDER.filter((source) => groups.has(source)),
    ...[...groups.keys()].filter((source) => !LEVEL_PROVIDER_ORDER.includes(source)),
  ];
  return ordered.map((source) => ({
    source,
    name: LEVEL_PROVIDER_NAMES[source] || sourceName(source),
    pools: groups.get(source),
  }));
}

function levelPools() {
  return snapshot.data?.quotaTimeline?.pools || quotaTimeline?.pools || [];
}

function activeLevelPool() {
  const source = currentProvider();
  if (!source) return settings.quotaLevelPool;
  const available = levelPools().filter((pool) => levelPoolSource(pool) === source && pool.hasData);
  return (available.find((pool) => pool.id === providerLevelPools[source]) || available[0])?.id;
}

function currentLevelTimeline() {
  const initial = snapshot.data?.quotaTimeline;
  if (!currentProvider()) return quotaTimeline || initial;
  const pool = activeLevelPool();
  if (!pool) return null;
  return quotaTimeline?.pool === pool ? quotaTimeline : initial?.pool === pool ? initial : null;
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
  const opening = cycle?.openingFullSample;
  const minAt = balanceMode ? cycle.startAt : (opening ?? series[0]).at;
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
  const labels = [opening ?? series[0], series[Math.floor(series.length / 2)], series[series.length - 1]]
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
  const openingDot = opening ? `<circle class="level-opening" cx="${xOf(opening.at).toFixed(1)}" cy="${yOf(opening.remainingPercent).toFixed(1)}" r="4"><title>${escapeHtml(`${formatDateTime(opening.at)} · 官方满额采样 ${formatCursorPct(opening.remainingPercent)}`)}</title></circle>` : "";
  // Clip the reference to the existing data domain; never add its end to series.
  const reference = window.UsageCharts.uniformSegment(cycle, minAt, maxAt);
  const uniform = reference.length ? `<polyline class="uniform-line" points="${reference.map((point) => `${xOf(point.at).toFixed(1)},${yOf(point.remainingPercent).toFixed(1)}`).join(" ")}"><title>匀速使用：周期初 100%，周期末 0%</title></polyline>` : "";
  const defs = `<defs><linearGradient id="levelAreaGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#10b981" stop-opacity="0.24"/><stop offset="1" stop-color="#10b981" stop-opacity="0.01"/></linearGradient></defs>`;
  const crosshair = `<line class="level-crosshair" x1="0" y1="${top}" x2="0" y2="${baseY}"></line>`;
  return `<svg class="bar-chart level-chart${animate ? " animate" : ""}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${balanceMode ? "DeepSeek 余额变化趋势" : "额度水位与匀速使用参考线"}">${defs}${ticks}<polygon class="level-area" points="${area}"></polygon>${uniform}${crosshair}<polyline class="level-line" pathLength="100" points="${points.join(" ")}"></polyline>${dots}${hits}${openingDot}${labels}</svg>`;
}

function playPeriodEntrance() {
  if (reducedMotion() || document.hidden) return;
  const row = $("levelPeriodSwitch");
  row.classList.remove("pop");
  void row.offsetWidth;
  row.classList.add("pop");
}

function renderLevelControls({ animatePeriods = false } = {}) {
  const source = currentProvider();
  const timeline = currentLevelTimeline();
  const pools = source ? levelPools().filter((pool) => levelPoolSource(pool) === source) : timeline?.pools || [];
  const selectedPool = activeLevelPool();
  const activePool = (source || pools.some((pool) => pool.id === selectedPool)) ? selectedPool : timeline?.pool || selectedPool;
  const groups = levelProviderGroups(pools);
  const activeSource = levelPoolSource(pools.find((pool) => pool.id === activePool) || { id: activePool });
  const activeGroup = groups.find((group) => group.source === activeSource) || groups[0];
  if (!source && activeGroup && activePool) levelProviderPool[activeGroup.source] = activePool;
  const providerHost = $("levelProviderSwitch");
  const providerKey = groups.map((group) => `${group.source}:${group.pools.some((pool) => pool.hasData) ? 1 : 0}:${group.name}`).join("|");
  if (levelProviderKey !== providerKey) {
    levelProviderKey = providerKey;
    providerHost.innerHTML = groups.map((group) => {
      const active = group.source === activeGroup?.source;
      const enabled = group.pools.some((pool) => pool.hasData);
      return `<button type="button"${active ? ` class="active"` : ""} data-level-provider="${escapeHtml(group.source)}" aria-pressed="${active}" title="${escapeHtml(group.name)}${enabled ? "" : " · 暂无采样"}"${enabled ? "" : " disabled"}>${sourceLogoHtml(group.source, "ls-logo")}<span class="ls-name">${escapeHtml(group.name)}</span></button>`;
    }).join("");
  }
  providerHost.querySelectorAll("[data-level-provider]").forEach((button) => {
    const active = button.dataset.levelProvider === activeGroup?.source;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  const periods = activeGroup?.pools || [];
  const periodHost = $("levelPeriodSwitch");
  const periodKey = `${activeGroup?.source || ""}:${periods.map((pool) => `${pool.id}:${pool.hasData ? 1 : 0}:${levelPeriodLabel(pool)}`).join("|")}`;
  periodHost.hidden = periods.length === 0;
  if (levelPeriodKey !== periodKey) {
    levelPeriodKey = periodKey;
    periodHost.innerHTML = periods.map((pool) => {
      const active = pool.id === activePool;
      return `<button type="button" class="lv-period${active ? " active" : ""}" data-level-pool="${escapeHtml(pool.id)}" aria-pressed="${active}" title="${escapeHtml(pool.label)}${pool.hasData ? "" : " · 暂无采样"}"${pool.hasData ? "" : " disabled"}>${escapeHtml(levelPeriodLabel(pool))}</button>`;
    }).join("");
    if (animatePeriods) playPeriodEntrance();
  } else {
    periodHost.querySelectorAll("[data-level-pool]").forEach((button) => {
      const active = button.dataset.levelPool === activePool;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }
  const balanceSelected = String(activePool).startsWith("deepseek-balance-");
  $("balanceRangeSwitch").hidden = !balanceSelected;
  $("balanceRangeSwitch").querySelectorAll("[data-balance-range]").forEach((button) => {
    button.classList.toggle("active", button.dataset.balanceRange === (settings.balanceRange || "day"));
  });
  scheduleGliderSync();
}

let levelModelMarkup = "";

function renderLevelApiUsage(timeline) {
  const usage = timeline?.cycleApiUsage;
  const panel = $("levelApiUsage");
  panel.hidden = timeline?.kind === "balance" || !timeline?.cycle;
  const consumed = $("levelApiConsumption");
  const capacity = $("levelApiCapacity");
  const local = usage?.scope === "local";
  $("levelApiConsumptionLabel").textContent = local ? "同期本机 API 消耗" : "周期 API 等效消耗";
  const partial = usage?.pricedRecords < usage?.totalRecords;
  const estimatedStart = usage?.estimatedStart ?? Boolean(timeline?.cycle?.reference?.estimated);
  const scopeNote = usage?.modelGroup ? "按所选模型组汇总同期本机记录，账号归属未知。"
    : local ? "按所选周期的时间范围汇总本机记录，账号或共享池归属未知。" : "累计所选周期的官方 API 费用。";
  consumed.textContent = usage?.cents == null ? "—" : `${partial || estimatedStart ? "≈" : ""}${formatUsd(usage.cents)}`;
  consumed.title = usage?.cents == null ? "该周期暂无可归属的官方 API 费用"
    : `${scopeNote}${timeline.pool === "cursor-weekly" ? "仅含 Cursor 模型的订阅内用量。" : ""}${partial ? "仅计入已有费率的记录。" : ""}${estimatedStart ? "周期起点为推算值。" : ""}`;
  capacity.textContent = usage?.theoreticalCents == null ? "—" : `≈${formatUsd(usage.theoreticalCents)}`;
  capacity.title = usage?.theoreticalCents != null
    ? `${local ? "该模型组同期本机 API 等效消耗" : "周期 API 等效消耗"} ÷ 官方已用 ${formatCursorPct(usage.usedPercent)}。比例采样于 ${formatDateTime(usage.sampledAt)}。${usage.modelGroup ? "估算受本机用量覆盖和账号归属影响。" : ""}${usage.hasLaterUsage ? "总消耗包含采样后发生的用量。" : ""}${partial ? "部分请求未计价。" : ""}`
    : local && !usage.modelGroup ? "理论总额度需要可归属到该订阅额度池的请求记录"
    : "需要大于 0 的 API 消耗和官方已用比例";

  const groups = chartModelGroups(usage?.models).filter((row) => row.costCents > 0)
    .sort((a, b) => b.costCents - a.costCents || a.label.localeCompare(b.label, "zh-CN"));
  const progress = usage?.theoreticalCents > 0 ? usage.usedPercent : 100;
  let offset = 0;
  const markup = groups.length ? `<svg viewBox="0 0 100 10" preserveAspectRatio="none" role="group" aria-label="${progress < 100 ? "各模型消耗与周期已用进度" : "各模型占周期已计价消耗的比例"}">
    ${groups.map((row, index) => {
      const share = row.costCents / usage.cents * 100;
      const width = share * progress / 100;
      const dollars = row.costCents / 100;
      const amount = dollars < .000001 ? "<$0.000001" : `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
      const detail = `占周期已计价消耗 ${formatPct(share)}${row.unpriced ? " · 另有未计价记录" : ""}`;
      const rect = `<rect x="${offset}" width="${width}" y="0" height="10" fill="${modelPaletteColor(index)}"
        tabindex="0" role="img" data-level-model="${escapeHtml(row.label)}" data-amount="${escapeHtml(amount)}"
        data-detail="${escapeHtml(detail)}" aria-label="${escapeHtml(`${row.label}，${amount}，${detail}`)}"></rect>`;
      offset += width;
      return rect;
    }).join("")}</svg>` : usage?.cents === 0 ? "已计价费用为 $0.00" : "暂无已计价用量";
  if (markup !== levelModelMarkup) {
    levelModelMarkup = markup;
    $("levelModelBar").innerHTML = markup;
    if (chartTooltipVisible) hideChartTooltip();
  }
}

function renderLevelChart() {
  const timeline = currentLevelTimeline();
  const pools = timeline?.pools || [];
  const balanceMode = timeline?.kind === "balance";
  $("balanceRangeSwitch").hidden = !balanceMode;
  $("balanceRangeSwitch").querySelectorAll("[data-balance-range]").forEach((button) => {
    button.classList.toggle("active", button.dataset.balanceRange === (settings.balanceRange || "day"));
  });
  $("levelLegendText").textContent = balanceMode ? `${timeline.currency} 余额` : "剩余额度";
  $("levelFootnote").textContent = balanceMode ? (timeline.reconstructedCount
    ? "历史每日余额按官方充值、赠送与扣款账单回算，并与当前钱包核对；日内曲线不代表实际扣款时间。后续数据来自实时查询，余额包含整个账户的消费。"
    : "余额从首次成功查询开始记录，未采集的时间没有历史数据。余额变化含充值、赠送及其他设备消费，不等同于本机消费。")
    : "曲线来自每次刷新写入的额度采样；当前点会叠加上一次同步结果。";
  const cycles = timeline?.cycles || [];
  $("levelCycleSelect").innerHTML = cycles.length
    ? cycles.map((cycle) => `<option value="${escapeHtml(cycle.key)}"${cycle.key === timeline.cycle?.key ? " selected" : ""}>${escapeHtml(cycle.label)}</option>`).join("")
    : `<option value="">暂无周期</option>`;
  $("levelSubtitle").textContent = timeline?.cycle
    ? `${pools.find((pool) => pool.id === timeline.pool)?.label || "额度池"} · ${timeline.cycle.label}`
    : currentProvider() && !activeLevelPool() ? "该供应商暂无额度或余额历史" : "各账期内剩余额度变化";
  const antigravity = timeline?.pool?.startsWith("antigravity-");
  const opening = timeline?.cycle?.openingFullSample;
  const start = opening?.remainingPercent ?? timeline?.cycle?.startRemaining;
  const end = timeline?.cycle?.endRemaining;
  const formatLevel = (value) => value == null ? "—" : balanceMode ? formatBalance(value, timeline.currency) : formatCursorPct(value);
  $("levelStartLabel").textContent = antigravity ? (opening ? "首次用量前" : "首个采样") : "周期起点";
  $("levelStart").textContent = formatLevel(start);
  $("levelStart").title = opening ? `${formatDateTime(opening.at)} 的官方满额采样`
    : antigravity && timeline?.series?.length ? `${formatDateTime(timeline.series[0].at)} 的官方采样` : "";
  $("levelTotal").textContent = formatLevel(end);
  $("levelEndLabel").textContent = timeline?.cycle?.current || Number(timeline?.cycle?.endAt) > Date.now() ? "最新" : "周期末";
  renderLevelApiUsage(timeline);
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
    paceNode.title = pace == null ? "周期起止时间未能确认，无法给出匀速参考"
      : `最新采样 ${formatDateTime(lastSample.at)} 时按匀速使用应剩 ${formatCursorPct(pace)}；${Number(end) >= pace ? "实际剩余高于参考" : "实际剩余低于参考"}`;
  }
  $("uniformLegend").hidden = !reference;
  const startNote = reference?.basis === "previous-reset" ? " 周期起点采用同额度池的上一次重置时间。"
    : reference?.basis === "subscription-month" ? " 周期起点由下次重置时间按订阅月倒推。"
    : reference?.estimated ? " 周期起点按常规周期长度推算。" : "";
  $("uniformNote").textContent = reference
    ? `${timeline.cycle.interrupted ? `本周期于 ${formatDateTime(timeline.cycle.endAt)} 提前重置，原定结束时间为 ${formatDateTime(timeline.cycle.scheduledEndAt)}。` : ""}虚线为匀速使用参考：${formatDateTime(reference.startAt)} 的 100% → ${formatDateTime(reference.endAt)} 的 0%。仅显示已有采样的时间范围。${startNote}`
    : balanceMode ? `${timeline.change == null ? "至少两个采样点后显示变化额。" : `已采样期间净变化 ${timeline.change >= 0 ? "+" : ""}${formatBalance(timeline.change, timeline.currency)}。`} 日、周、月、年按本机自然周期统计，周一为每周起点。`
    : opening ? "空心点是首次用量前的官方满额采样，实线从首次用量后的采样开始。"
    : antigravity && timeline?.cycle?.scheduledEndAt ? "本周期首次用量前缺少满额采样，曲线从已取得的首个采样开始。"
    : "周期起止时间未能确认，暂不显示匀速参考线。";
}

function renderLevels() {
  renderLevelControls();
  renderLevelChart();
}

function scheduleLevelChart(request) {
  const frame = ++levelChartFrame;
  // Let the provider and period transitions paint before the chart is built.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (frame !== levelChartFrame || request !== quotaTimelineRequest || visibleTab() !== "levels") return;
      renderLevelChart();
    });
  });
}

function eventCostCents(event) {
  return event?.equivalentCostCents;
}

function renderEvents() {
  const page = eventPage;
  const source = providerScope() || settings.eventSource || "all";
  $("eventSourceSwitch").querySelectorAll("[data-event-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.eventSource === source);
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
  const animate = viewEntrance("events", JSON.stringify([source, eventQueryDraft, page.offset, page.total > 0, Boolean(windowState.fullscreen)]));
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
      const model = window.ModelDisplay.format(event, { preserveVariant: true });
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
            <div class="ev-meta"><span>${time}</span><span>${sourceName(event.source)}${event.usageOrigin ? " · " + escapeHtml(event.usageOrigin) : ""}</span>${daily ? `<span>官方日汇总 · ${formatInteger(event.count)} 次请求</span>` : ""}<span class="speed-pill ${speed.className}" title="${escapeHtml(speedEvidence)}">${speed.text}</span></div>
          </div>
          <div class="ev-cost"><b>${escapeHtml(cost)}</b><small>${event.pricingStatus === "official-api-standard" && event.fastKnown === false ? "API · Standard" : "API 费用"}</small></div>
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
  const source = providerScope() || settings.pricingSource || "all";
  if (!catalog) {
    $("pricingCount").textContent = "读取中";
    $("pricingSubtitle").textContent = "正在读取价目表";
    $("pricingNote").textContent = "";
    $("pricingList").innerHTML = `<div class="empty-state">正在读取价目表…</div>`;
    return;
  }
  $("pricingSourceSwitch").querySelectorAll("[data-pricing-source]").forEach((button) => {
    button.classList.toggle("active", button.dataset.pricingSource === source);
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
  $("pricingNote").textContent = "官方 API 价格（USD / 百万 Token）· 费率未知显示未计价";
  // Consecutive tiers of the same source + model share one card; catalog order is preserved.
  const groups = [];
  for (const row of catalog.rows || []) {
    const last = groups.at(-1);
    if (last && last.source === row.source && last.model === row.model) last.rows.push(row);
    else groups.push({ source: row.source, model: row.model, rows: [row] });
  }
  $("pricingSubtitle").textContent = catalog.snapshot
    ? `${catalog.snapshot.status === "remote" || catalog.snapshot.status === "official" ? "官方" : "内置"}价目 · ${source === "all" ? catalog.snapshot.modelCount : groups.length} 个模型`
    : "按模型与 Fast / 非 Fast 分档";
  const rate = (value) => `<b class="${value != null && Number(value) === 0 ? "zero" : ""}">${escapeHtml(formatRate(value))}</b>`;
  const animate = viewEntrance("pricing", JSON.stringify([source, catalog.selectedId, Boolean(windowState.fullscreen)]));
  $("pricingList").classList.toggle("animate", animate);
  $("pricingList").innerHTML = groups.length
    ? `<div class="pr-head pr-cols" aria-hidden="true"><span>$ / 百万 Token</span><span>输入</span><span>输出</span><span>写缓存</span><span>读缓存</span></div>
      ${groups.map((group) => `<article class="pr-group">
        <header>${modelLogoHtml(group.model)}<b>${escapeHtml(window.ModelDisplay.format(group.model, { precision: "coarse" }))}</b><small>${sourceName(group.source)}</small></header>
        ${group.rows.map((row) => `<div class="pr-tier pr-cols" role="group" aria-label="${escapeHtml(`${row.speedLabel} · ${row.contextLabel}：输入 ${formatRate(row.input)}，输出 ${formatRate(row.output)}，写缓存 ${formatRate(row.cacheWrite)}，读缓存 ${formatRate(row.cacheRead)}`)}">
          <span class="pr-tier-name"><span class="speed-pill ${row.speed === "fast" ? "fast" : "normal"}">${escapeHtml(row.speedLabel)}</span><small>${escapeHtml(row.contextLabel)}</small></span>
          ${rate(row.input)}${rate(row.output)}<span class="pr-cache-rate">${rate(row.cacheWrite)}${row.cacheWrite1h != null ? `<small>1h ${formatRate(row.cacheWrite1h)}</small>` : ""}${row.cacheWrite12h != null ? `<small>12h ${formatRate(row.cacheWrite12h)}</small>` : ""}</span>${rate(row.cacheRead)}
        </div>`).join("")}
      </article>`).join("")}`
    : `<div class="empty-state">这份价目表里没有可展示的档位</div>`;
}

function renderActiveView(d) {
  if (!d) return;
  switch (visibleTab()) {
    case "models": renderModels(d); break;
    case "trends": renderTrends(d); break;
    case "levels": renderLevels(); break;
    case "events": renderEvents(); break;
    case "pricing": renderPricing(); break;
    default: renderOverview(d);
  }
}

const tabButtons = [...document.querySelectorAll(".tab")];
const tabs = ["overview", "models", "trends", "levels", "events", "pricing", "receipt"];
let providerTab = "overview";
let renderedNavigation = {};

function providerScope() {
  if (!windowState.fullscreen || settings.fullscreenLayout !== "providers") return null;
  return OVERVIEW_SOURCES.includes(settings.fullscreenProvider) ? settings.fullscreenProvider : "all";
}

function currentProvider() {
  const scope = providerScope();
  return scope === "all" ? null : scope;
}

function providerLogo(source) {
  if (source !== "all") return overviewLogo(source);
  const overviewIcon = tabButtons.find((button) => button.dataset.tab === "overview")?.querySelector("svg");
  return `<span class="provider-all-icon" aria-hidden="true">${overviewIcon?.outerHTML || ""}</span>`;
}

function visibleTab() {
  if (!windowState.fullscreen && (settings.compact || settings.orbMode)) return "overview";
  if (providerScope()) return providerTab;
  return tabs.includes(settings.activeTab) ? settings.activeTab : "overview";
}

function providerHealth(source) {
  const d = snapshot.data;
  const state = d?.sourceStatus?.[source];
  if (state?.cached || (d && snapshot.cached)) return ["cached", "使用缓存"];
  if (snapshot.loading || state?.pending) return ["pending", "等待同步"];
  if (state?.ok) return ["ready", "已同步"];
  if (d?.sources?.[source]?.eventCount || d?.[source === "cursor" ? "cursorModels" : source]) return ["history", "有本地数据"];
  return ["offline", "暂未连接"];
}

function renderProviderNavigation(scope) {
  $("dashboardLayoutSwitch").hidden = !windowState.fullscreen;
  document.body.classList.toggle("provider-layout", Boolean(scope));
  $("providerSidebar").hidden = !scope;
  $("providerHeading").hidden = !scope;
  $("dashboardLayoutSwitch").querySelectorAll("button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.dashboardLayout === (scope ? "providers" : "features")));
  });
  if (!scope) return;
  $("providerNav").querySelectorAll("button").forEach((button) => {
    const source = button.dataset.providerSource;
    button.setAttribute("aria-current", source === scope ? "page" : "false");
    if (source === "all") return;
    const [tone, label] = providerHealth(source);
    const status = button.querySelector(".provider-status-dot");
    status.dataset.tone = tone;
    button.title = `${sourceName(source)} · ${label}`;
    button.setAttribute("aria-label", button.title);
  });
  if (scope !== renderedNavigation.scope) {
    $("providerNav").querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const heading = $("providerHeading");
  const source = currentProvider();
  const d = snapshot.data;
  const item = source && d ? overviewProviders[source](d) : null;
  const name = source ? sourceName(source) : "全部供应商";
  const subtitle = item?.sub ? `<p>${escapeHtml(item.sub)}</p>` : "";
  const [tone, label] = source ? providerHealth(source) : [];
  const status = source ? `<span class="provider-heading-status"><i class="provider-status-dot" data-tone="${tone}"></i>${label}</span>` : "";
  const icon = providerLogo(scope);
  const html = `${icon}<div class="provider-heading-copy"><h2>${escapeHtml(name)}</h2>${subtitle}</div>${status}`;
  heading.dataset.provider = scope;
  if (heading.innerHTML !== html) heading.innerHTML = html;
}

function renderNavigation() {
  const scope = providerScope();
  const visible = visibleTab();
  const scopeChanged = scope !== renderedNavigation.scope;
  renderProviderNavigation(scope);
  if (!scopeChanged && visible === renderedNavigation.tab) return;
  if (scopeChanged) {
    const receipt = $("receiptView");
    if (scope) receipt.dataset.providerSource = scope;
    else delete receipt.dataset.providerSource;
    clearTimeout(eventSearchTimer);
    eventQueries.set(renderedNavigation.scope, eventQueryDraft);
    eventQueryDraft = eventQueries.get(scope) || "";
    $("eventSearch").value = eventQueryDraft;
    eventPage = null;
    eventPageRequest += 1;
    pricingCatalog = null;
    pricingCatalogRequest += 1;
    quotaTimelineRequest += 1;
    quotaTimeline = snapshot.data?.quotaTimeline || null;
    selectedCycleKey = null;
  }
  renderedNavigation = { scope, tab: visible };
  window.widget.viewChanged?.({ tab: visible, source: scope });
  hideChartTooltip();
  hideModelProviderTooltip();
  for (const button of tabButtons) {
    button.classList.toggle("active", button.dataset.tab === visible);
    button.setAttribute("aria-current", button.dataset.tab === visible ? "page" : "false");
  }
  document.querySelectorAll(".view").forEach((view) => {
    const active = view.id === `${visible}View`;
    view.classList.toggle("active", active);
    if (active && !reducedMotion() && !document.hidden) {
      view.classList.remove("view-enter");
      void view.offsetWidth;
      view.classList.add("view-enter");
    } else {
      view.classList.remove("view-enter");
    }
  });
  scheduleGliderSync();
  if (scope) $(`${visible}View`).scrollTop = 0;
  if (visible === "models") modelViewKey = "";
  viewMotion = {};
  if (visible === "levels") loadQuotaTimeline();
  if (visible === "events") loadEventPage(0);
  if (visible === "pricing") loadPricingCatalog();
}

function setActiveTab(tab, persist = false) {
  if (!tabs.includes(tab)) return;
  if (providerScope()) providerTab = tab;
  else {
    settings.activeTab = tab;
    if (persist) window.widget.saveSettings({ activeTab: tab });
  }
  renderNavigation();
  renderActiveView(snapshot.data);
}

function selectFullscreenProvider(source) {
  if (source === providerScope()) return;
  providerTab = "overview";
  settings.fullscreenProvider = source;
  settings.fullscreenLayout = "providers";
  window.widget.saveSettings({ fullscreenProvider: source, fullscreenLayout: "providers" });
  renderNavigation();
  renderActiveView(snapshot.data);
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
    $("planLine").title = "";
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
  if (cursorState?.ok === false || codexState?.ok === false || d?.sourceStatus?.devin?.ok === false || d?.sourceStatus?.kimi?.ok === false || d?.sourceStatus?.zcode?.ok === false || d?.sourceStatus?.antigravity?.ok === false) dot.className = "live-dot warning";
  const cursorText = cursorState?.ok ? "Cursor 云端" : cursorState?.cached ? "Cursor 本地缓存" : null;
  const localText = [codexState?.ok && "Codex", claudeState?.ok && "Claude Code", d?.deepseek && "DeepSeek Harness"].filter(Boolean).join(" / ");
  const sourceText = [d?.antigravity && `Antigravity${d.antigravity.subscription?.cached ? " 缓存" : ""}`, d?.zcode && `ZCode${d.zcode.subscription?.cached ? " 缓存" : ""}`, cursorText, localText && `${localText} 本机`, d?.kimi && `Kimi Code${d.kimi.subscription?.cached ? " 缓存" : ""}`, d?.devin && `Devin${d.devin.subscription?.cached ? " 缓存" : ""}`].filter(Boolean).join(" + ") || "本地缓存";
  $("statusText").textContent = `${sourceText} · ${timeAgo(d?.fetchedAt)}`;
  const seconds = Math.max(0, Math.ceil(((d?.fetchedAt || Date.now()) + Number(settings.intervalMs || 30_000) - Date.now()) / 1000));
  $("syncCountdown").textContent = seconds > 0 ? `${seconds}s 后刷新` : "等待同步";
}

function renderSourceHealth() {
  const status = snapshot.data?.sourceStatus || {};
  $("sourceHealth").innerHTML = `<b>数据来源</b>${["cursor", "codex", "claude", "deepseek", "devin", "kimi", "zcode", "antigravity"].map((source) => {
    const state = status[source];
    const label = source === "antigravity" ? "Antigravity 本机订阅" : source === "zcode" ? "ZCode 订阅 / 本机" : source === "kimi" ? "Kimi Code 订阅 / 本机" : source === "devin" ? "Devin 订阅 / 本机" : source === "cursor" ? "Cursor 云端" : `${sourceName(source)} 本机`;
    const healthy = snapshot.ok && state?.ok;
    const text = snapshot.loading ? "同步中" : state?.cached ? "使用缓存" : healthy ? "已同步" : "暂不可用";
    return `<div><span>${label}</span><strong class="${healthy ? "healthy" : "warning"}">${text}</strong>${["deepseek", "devin", "kimi", "zcode", "antigravity"].includes(source) && state?.error ? `<small>${escapeHtml(state.error)}</small>` : ""}</div>`;
  }).join("")}<small>${snapshot.data?.fetchedAt ? `最近采集 ${escapeHtml(formatDateTime(snapshot.data.fetchedAt))}` : "等待首次采集"} · 历史 ${formatInteger(snapshot.data?.persistence?.count || 0)} 条</small>`;
}

function renderPlanHeader(d) {
  const sourceCount = [d.cursorModels, d.codex, d.claude, d.deepseek, d.devin, d.kimi, d.zcode, d.antigravity].filter(Boolean).length;
  $("planBadge").textContent = sourceCount > 1 ? `${sourceCount} 源` : d.codex ? "Codex" : d.claude ? "Claude Code" : d.deepseek ? "DeepSeek" : d.antigravity ? "Antigravity" : d.zcode ? "ZCode" : d.kimi ? "Kimi Code" : d.devin ? "Devin" : d.planName || "Cursor";
  const accountParts = [];
  const withPlan = (name, planName) => {
    const plan = typeof planName === "string" ? planName.trim() : "";
    return plan.startsWith(name) ? plan : `${name} ${plan || "（套餐未知）"}`;
  };
  if (d.email) accountParts.push(displayEmail(d.email));
  if (d.cursorModels) accountParts.push(`Cursor ${d.planName || ""}`.trim());
  if (d.codex) accountParts.push(`Codex ${d.codex.planName || ""}`.trim());
  if (d.claude) accountParts.push("Claude Code");
  if (d.deepseek) accountParts.push("DeepSeek Harness");
  if (d.devin) accountParts.push(withPlan("Devin", d.devin.planName));
  if (d.antigravity) accountParts.push(withPlan("Antigravity", d.antigravity.planName));
  if (d.zcode) accountParts.push(withPlan("ZCode", d.zcode.planName));
  if (d.kimi) accountParts.push(withPlan("Kimi Code", d.kimi.planName));
  const text = accountParts.join(" · ") || "本机用量历史";
  $("planLine").textContent = text;
  $("planLine").title = text;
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
  renderNavigation();
  renderStatus();
  if (smartPanelOpen) renderSourceHealth();
  const d = snapshot.data;
  renderOrb(d);
  if (!d) return;
  if (d.modelUsage?.key === settings.modelRange && modelUsage?.key !== settings.modelRange) modelUsage = d.modelUsage;
  renderPlanHeader(d);
  $("priceBtn").title = d.pricing?.fetchedAt
    ? `手动更新官方价目表 · 当前 ${new Date(d.pricing.fetchedAt).toLocaleString("zh-CN")}`
    : "手动更新官方价目表";
  if (!orbMode) renderActiveView(d);
  scheduleGliderSync();
}

let gliderFrame = null;
function syncGlider(container, activeSelector, instant = false) {
  if (!container?.classList || !container.style || typeof container.querySelector !== "function") return;
  const active = container.querySelector(activeSelector);
  if (!active || !(active.offsetWidth > 0)) {
    container.style.setProperty("--glider-o", "0");
    return;
  }
  const isTabs = container.classList.contains("tabs");
  const isFullscreen = document.body.classList.contains("fullscreen");
  const isProvider = document.body.classList.contains("provider-layout");
  const mode = !isTabs ? "pill" : !isFullscreen ? "dock" : isProvider ? "underline" : "rail";
  const firstInit = !container.classList.contains("has-glider");
  const modeChanged = container.dataset && container.dataset.gliderMode !== mode;
  if (firstInit) container.classList.add("has-glider");
  if (container.dataset) container.dataset.gliderMode = mode;
  const snap = firstInit || instant || modeChanged;
  if (snap) container.classList.add("glider-instant");
  container.style.setProperty("--glider-x", `${active.offsetLeft}px`);
  container.style.setProperty("--glider-w", `${active.offsetWidth}px`);
  if (mode !== "underline") {
    container.style.setProperty("--glider-y", `${active.offsetTop}px`);
    container.style.setProperty("--glider-h", `${active.offsetHeight}px`);
  }
  container.style.setProperty("--glider-o", "1");
  if (snap) {
    void container.offsetWidth;
    container.classList.remove("glider-instant");
  }
}

function syncAllGliders(instant = false) {
  if (typeof document.querySelectorAll !== "function") return;
  document.querySelectorAll(".tabs, .segmented, .orb-mode-switch").forEach((container) => {
    syncGlider(container, "button.active", instant);
  });
  syncGlider($("dashboardLayoutSwitch"), 'button[aria-pressed="true"]', instant);
}

function scheduleGliderSync(instant = false) {
  if (gliderFrame !== null) cancelAnimationFrame(gliderFrame);
  gliderFrame = requestAnimationFrame(() => {
    gliderFrame = null;
    syncAllGliders(instant);
  });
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
  if (!window.widget.toggleFullscreen || fullscreenRequestInFlight || windowState.fullscreenTransition) return;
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

let smartPanelCloseTimer = null;
function setSmartPanel(open) {
  clearTimeout(smartPanelCloseTimer);
  smartPanelCloseTimer = null;
  smartPanelOpen = Boolean(open);
  const panel = $("smartPanel");
  const shouldShow = smartPanelOpen && !settings.orbMode;
  $("smartBtn").classList.toggle("active", smartPanelOpen || settings.privacyMode);
  $("smartBtn").setAttribute("aria-expanded", String(smartPanelOpen));
  document.querySelectorAll(".shell > header, .sync-strip, .tabs, main.content, footer").forEach((element) => { element.inert = smartPanelOpen; });
  if (shouldShow) {
    panel.classList.remove("closing");
    panel.hidden = false;
    previousPanelFocus = document.activeElement;
    renderSourceHealth();
    $("smartCloseBtn").focus();
  } else {
    if (!panel.hidden && !reducedMotion() && !settings.orbMode && typeof setTimeout === "function") {
      panel.classList.add("closing");
      smartPanelCloseTimer = setTimeout(() => {
        smartPanelCloseTimer = null;
        if (!smartPanelOpen) {
          panel.classList.remove("closing");
          panel.hidden = true;
        }
      }, 175);
    } else {
      panel.classList.remove("closing");
      panel.hidden = true;
    }
    if (previousPanelFocus?.isConnected) previousPanelFocus.focus();
  }
}

function isCurrentLevelCycle(cycle, timeline, now = Date.now()) {
  if (typeof cycle?.current === "boolean") return cycle.current;
  return timeline?.kind === "balance" && cycle?.startAt <= now && cycle?.endAt > now;
}

async function loadQuotaTimeline({ deferChart = false } = {}) {
  const pool = activeLevelPool();
  const request = ++quotaTimelineRequest;
  if (!window.widget.getQuotaTimeline || (currentProvider() && !pool)) {
    if (visibleTab() === "levels") renderLevels();
    return;
  }
  try {
    const next = await window.widget.getQuotaTimeline({
      pool,
      cycleKey: selectedCycleKey,
      range: settings.balanceRange || "day",
      now: Date.now(),
      live: liveQuotaPoints(snapshot.data),
    });
    if (request !== quotaTimelineRequest) return;
    quotaTimeline = next;
    // Only an explicit historical selection is pinned across refreshes.
    if (selectedCycleKey) selectedCycleKey = isCurrentLevelCycle(next?.cycle, next) ? null : next?.cycle?.key || null;
    if (visibleTab() === "levels") {
      renderLevelControls();
      if (deferChart) scheduleLevelChart(request);
      else renderLevelChart();
    }
  } catch (error) {
    if (request !== quotaTimelineRequest) return;
    showToast("额度水位读取失败，可刷新重试", true);
    console.error("读取额度水位失败", error);
  }
}

async function loadEventPage(offset = 0) {
  if (!window.widget.queryUsageEvents) {
    eventPage = eventPage || { total: 0, offset: 0, limit: 40, events: [] };
    if (visibleTab() === "events") renderEvents();
    return;
  }
  const request = ++eventPageRequest;
  try {
    const next = await window.widget.queryUsageEvents({
      source: providerScope() || settings.eventSource || "all",
      query: eventQueryDraft,
      offset,
      limit: 40,
    });
    if (request !== eventPageRequest) return;
    eventPage = next;
    if (visibleTab() === "events") renderEvents();
  } catch (error) {
    if (request !== eventPageRequest) return;
    showToast("请求明细读取失败，可刷新重试", true);
    console.error("读取请求明细失败", error);
  }
}

async function loadPricingCatalog() {
  if (!window.widget.getPricingCatalog) {
    if (visibleTab() === "pricing") renderPricing();
    return;
  }
  const request = ++pricingCatalogRequest;
  try {
    const next = await window.widget.getPricingCatalog({
      snapshotId: selectedPricingId,
      source: providerScope() || settings.pricingSource || "all",
    });
    if (request !== pricingCatalogRequest) return;
    pricingCatalog = next;
    selectedPricingId = next?.selectedId ?? selectedPricingId;
    if (visibleTab() === "pricing") renderPricing();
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
  const filter = { kind, source: providerScope() || settings.eventSource || "all", query: eventQueryDraft };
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
  const timeline = currentLevelTimeline();
  const point = timeline?.series?.[index];
  if (!point) return;
  const levelSvg = $("levelChart")?.querySelector(".level-chart");
  if (levelSvg) {
    levelSvg.querySelectorAll(".level-dot.is-hovered").forEach((dot) => {
      if (Number(dot.dataset.levelIndex) !== index) {
        dot.classList.remove("is-hovered");
        dot.setAttribute("r", "2.4");
      }
    });
    const activeDot = levelSvg.querySelector(`.level-dot[data-level-index="${index}"]`);
    const crosshair = levelSvg.querySelector(".level-crosshair");
    if (activeDot) {
      activeDot.classList.add("is-hovered");
      activeDot.setAttribute("r", "4.4");
      const cx = activeDot.getAttribute("cx");
      if (crosshair && cx) {
        crosshair.setAttribute("x1", cx);
        crosshair.setAttribute("x2", cx);
        crosshair.classList.add("visible");
      }
    }
  }
  $("chartTooltipLabel").textContent = formatDateTime(point.at);
  $("chartTooltipTotal").textContent = `剩余 ${formatCursorPct(point.remainingPercent)}`;
  $("chartTooltipRows").innerHTML = `<div>已用 ${formatCursorPct(point.usedPercent)}</div>`;
  if (timeline.kind === "balance") {
    $("chartTooltipTotal").textContent = `余额 ${formatBalance(point.balance, timeline.currency)}`;
    $("chartTooltipRows").innerHTML = `<div>充值余额 ${formatBalance(point.toppedUp, timeline.currency)}</div><div>赠送余额 ${formatBalance(point.granted, timeline.currency)}</div>`;
    if (point.origin === "platform-ledger-daily") $("chartTooltipRows").innerHTML += "<div>官方日账单回算</div>";
  }
  const uniform = window.UsageCharts.uniformRemaining(timeline.cycle, point.at);
  if (uniform != null) $("chartTooltipRows").innerHTML += `<div>匀速参考剩余 ${formatCursorPct(uniform)}</div><div>实际水位${point.remainingPercent >= uniform ? "高于" : "低于"}参考 ${Math.abs(point.remainingPercent - uniform).toFixed(2)} 个百分点</div>`;
  $("chartTooltipMeta").textContent = timeline.cycle?.label || "";
  const firstShow = !chartTooltipVisible;
  chartTooltipVisible = true;
  $("chartTooltip").classList.add("visible");
  $("chartTooltip").setAttribute("aria-hidden", "false");
  moveChartTooltip(event.clientX, event.clientY, firstShow);
}

function showLevelModelTooltip(event) {
  const segment = event.target.closest("[data-level-model]");
  if (!segment) return;
  $("chartTooltipLabel").textContent = segment.dataset.levelModel;
  $("chartTooltipTotal").textContent = segment.dataset.amount;
  $("chartTooltipRows").textContent = "";
  $("chartTooltipMeta").textContent = segment.dataset.detail;
  const tooltip = $("chartTooltip");
  tooltip.classList.remove("wide", "models");
  tooltip.classList.add("visible");
  tooltip.setAttribute("aria-hidden", "false");
  const firstShow = !chartTooltipVisible;
  chartTooltipVisible = true;
  if (event.type === "focusin") {
    const rect = segment.getBoundingClientRect();
    moveChartTooltip(rect.left + rect.width / 2, rect.bottom, true);
  } else {
    moveChartTooltip(event.clientX, event.clientY, firstShow);
  }
}

tabButtons.forEach((button) => {
  button.addEventListener("click", () => setActiveTab(button.dataset.tab, true));
});
$("dashboardLayoutSwitch").addEventListener("click", (event) => {
  const layout = event.target.closest("[data-dashboard-layout]")?.dataset.dashboardLayout;
  if (!layout || !windowState.fullscreen || layout === settings.fullscreenLayout) return;
  settings.fullscreenLayout = layout;
  window.widget.saveSettings({ fullscreenLayout: layout });
  renderNavigation();
  renderActiveView(snapshot.data);
});
$("providerNav").innerHTML = ["all", ...OVERVIEW_SOURCES].map((source) => {
  const icon = providerLogo(source);
  const label = source === "all" ? "全部供应商" : OVERVIEW_SHORT_NAMES[source];
  return `<button type="button" data-provider-source="${source}" data-provider="${source}">${icon}<span class="provider-nav-label">${label}</span>${source === "all" ? "" : '<i class="provider-status-dot" aria-hidden="true"></i>'}</button>`;
}).join("");
$("providerNav").addEventListener("click", (event) => {
  const source = event.target.closest("[data-provider-source]")?.dataset.providerSource;
  if (source) selectFullscreenProvider(source);
});
$("trendChart").addEventListener("pointermove", handleChartPointerMove, { passive: true });
$("trendChart").addEventListener("pointerleave", hideChartTooltip);
$("levelChart").addEventListener("pointermove", handleLevelPointerMove, { passive: true });
$("levelChart").addEventListener("pointerleave", hideChartTooltip);
$("levelModelBar").addEventListener("pointermove", showLevelModelTooltip, { passive: true });
$("levelModelBar").addEventListener("pointerleave", hideChartTooltip);
$("levelModelBar").addEventListener("focusin", showLevelModelTooltip);
$("levelModelBar").addEventListener("focusout", hideChartTooltip);
function selectLevelPool(poolId, { animatePeriods = false, navigate = false } = {}) {
  if (!poolId || (!navigate && poolId === activeLevelPool())) return;
  const source = currentProvider();
  if (source) {
    const pool = levelPools().find((item) => item.id === poolId && levelPoolSource(item) === source && item.hasData);
    if (pool) providerLevelPools[source] = poolId;
  } else {
    settings.quotaLevelPool = poolId;
    const pool = levelPools().find((item) => item.id === poolId);
    levelProviderPool[levelPoolSource(pool || { id: poolId })] = poolId;
    window.widget.saveSettings({ quotaLevelPool: poolId });
  }
  selectedCycleKey = null;
  if (navigate) { setActiveTab("levels", true); return; }
  renderLevelControls({ animatePeriods });
  loadQuotaTimeline({ deferChart: true });
}
$("levelProviderSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-level-provider]");
  if (!button || button.disabled) return;
  const source = button.dataset.levelProvider;
  const available = (quotaTimeline?.pools || []).filter((pool) => levelPoolSource(pool) === source && pool.hasData);
  const next = available.find((pool) => pool.id === levelProviderPool[source]) || available[0];
  if (!next) return;
  selectLevelPool(next.id, { animatePeriods: true });
});
$("levelPeriodSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-level-pool]");
  if (!button || button.disabled) return;
  selectLevelPool(button.dataset.levelPool);
});
$("levelCycleSelect").addEventListener("change", (event) => {
  const timeline = currentLevelTimeline();
  const selected = (timeline?.cycles || []).find((cycle) => cycle.key === event.target.value);
  selectedCycleKey = isCurrentLevelCycle(selected, timeline) ? null : event.target.value || null;
  loadQuotaTimeline({ deferChart: true });
});
$("balanceRangeSwitch").addEventListener("click", (event) => {
  const button = event.target.closest("[data-balance-range]");
  if (!button) return;
  settings.balanceRange = button.dataset.balanceRange;
  selectedCycleKey = null;
  window.widget.saveSettings({ balanceRange: settings.balanceRange });
  renderLevelControls();
  loadQuotaTimeline({ deferChart: true });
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
document.querySelectorAll("[data-provider-dimension]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.modelProviderDimension = button.dataset.providerDimension;
    window.widget.saveSettings({ modelProviderDimension: settings.modelProviderDimension });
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
$("overviewRoot").addEventListener("change", (event) => {
  const input = event.target?.closest?.("[data-heat-toggle]");
  if (!input) return;
  if (input.dataset.heatToggle === "sort") settings.heatModelSort = input.checked;
  if (input.dataset.heatToggle === "dollar") settings.heatDollar = input.checked;
  window.widget?.saveSettings?.({ heatModelSort: Boolean(settings.heatModelSort), heatDollar: Boolean(settings.heatDollar) });
  if (activityHoveredCell?.dataset?.heatDate) fillActivityTooltip(activityHoveredCell);
});
$("overviewRoot").addEventListener("pointermove", handleActivityPointerMove, { passive: true });
$("overviewRoot").addEventListener("pointerleave", () => { if (activityHoveredCell) hideChartTooltip(); });
$("overviewRoot").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-provider-view]")?.dataset.providerView;
  if (tab) {
    setActiveTab(tab, true);
    tabButtons.find((button) => button.dataset.tab === tab)?.focus();
    return;
  }
  const currency = event.target.closest("[data-ov-balance]")?.dataset.ovBalance;
  if (currency) {
    selectLevelPool(`deepseek-balance-${currency}`, { navigate: true });
    return;
  }
  const toggle = event.target.closest("[data-ov-toggle]");
  if (!toggle || document.body.classList.contains("compact")) return;
  const source = toggle.dataset.ovToggle;
  if (windowState.fullscreen) {
    selectFullscreenProvider(source);
    $("providerNav").querySelector('[aria-current="page"]')?.focus();
    return;
  }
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
    : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="7" height="7" rx="0"/><rect x="13" y="4" width="7" height="7" rx="0"/><rect x="4" y="13" width="7" height="7" rx="0"/><rect x="13" y="13" width="7" height="7" rx="0"/></svg>';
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
for (const type of ["pointerover", "focusin"]) $("modelsView").addEventListener(type, showModelProviderTooltip);
for (const type of ["pointerout", "focusout"]) $("modelsView").addEventListener(type, deferModelProviderTooltipHide);
$("modelProviderTooltip").addEventListener("pointerenter", () => clearTimeout(modelProviderHideTimer));
$("modelProviderTooltip").addEventListener("pointerleave", deferModelProviderTooltipHide);
document.addEventListener("scroll", (event) => {
  if (modelProviderAnchor && !$("modelProviderTooltip").contains(event.target)) hideModelProviderTooltip();
}, true);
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
  if (visibleTab() === "levels") loadQuotaTimeline();
  if (visibleTab() === "events") loadEventPage(eventPage?.offset || 0);
  if (visibleTab() === "pricing") loadPricingCatalog();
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
  } else if (event.key === "Escape" && modelProviderAnchor) {
    event.preventDefault();
    hideModelProviderTooltip();
  } else if (window.widget.toggleFullscreen && (event.key === "F11" || (event.key === "Escape" && windowState.fullscreen))) {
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
  if (document.hidden) { stopLiquidAnimation(); hideChartTooltip(); hideModelProviderTooltip(); }
  else scheduleRender();
});
new ResizeObserver(() => {
  if (!document.hidden && settings.orbMode && settings.orbDisplayMode === "pool" && reducedMotion()) drawLiquid(0);
}).observe($("orbPoolGallery"));
window.addEventListener("resize", () => { hideModelProviderTooltip(); scheduleGliderSync(true); });
$("orbPoolGallery")?.addEventListener("wheel", (event) => {
  const gallery = $("orbPoolGallery");
  if (!gallery || gallery.scrollWidth <= gallery.clientWidth) return;
  if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
    gallery.scrollLeft += event.deltaY;
    event.preventDefault();
  }
}, { passive: false });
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
});

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { getHistory } = require("./history.cjs");
const { scanCodexUsage, commitCodexScan, codexPlanName } = require("./codex.cjs");
const { scanClaudeUsage, commitClaudeScan } = require("./claude-code.cjs");
const { scanDeepSeekUsage, commitDeepSeekScan, fetchBalance } = require("./deepseek.cjs");
const { scanIncrementalDevinUsage, commitDevinScan, fetchSubscription } = require("./devin.cjs");
const kimiUsage = require('./kimi.cjs');
const { historyCacheKey, uncoveredHarnessEvents } = require("./deepseek-history.cjs");
const { buildBalanceTimeline } = require("./balance-timeline.cjs");
const claudeQuota = require("./claude-quota.cjs");
const { readStatusline } = require("./claude-statusline.cjs");
const { refreshPricing, priceEvent, mergeFallbackCatalog } = require("./pricing.cjs");
const { cursorEventKey } = require("./identity.cjs");
const { buildQuotaInsights } = require("./quota-insights.cjs");
const { estimateQuota } = require("./quota-estimate.cjs");
const codexAccounting = require("./codex-accounting.cjs");
const { getVerification } = require("./codex-verification.cjs");
const { buildQuotaTimeline, isRetiredGeminiDesktopPool, livePointsFromSnapshot } = require("./quota-timeline.cjs");
const { buildCodexMonthly, monthBounds, WEEK_MS } = require("./renderer/codex-monthly.js");
const { flattenPricingSnapshot, summarizePricingSnapshot } = require("./pricing-table.cjs");
const TrendRange = require("./renderer/trend-range.js");
const ModelDisplay = require("./renderer/model-display.js");
const cursorSubscription = require("./cursor-subscription.cjs");
const cursorParameters = require('./cursor-local-parameters.cjs');
const modelBreakdownCache = new (require("./immutable-aggregate-cache.cjs").ImmutableAggregateCache)();

const APP_DIR = path.join(os.homedir(), "AppData", "Roaming", "cursor-usage-widget");
const SETTINGS_PATH = path.join(APP_DIR, "settings.json");
const SESSION_PATH = path.join(APP_DIR, "session.json");
const OAUTH_CLIENT_ID = "KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const DAY_MS = 86_400_000;
const MODEL_RANGE_SPECS = {
  all: { label: "全部历史", durationMs: null },
  months6: { label: "近 6 个月", durationMs: 180 * DAY_MS },
  months3: { label: "近 3 个月", durationMs: 90 * DAY_MS },
  month1: { label: "近 1 个月", durationMs: 30 * DAY_MS },
  days14: { label: "近 14 天", durationMs: 14 * DAY_MS },
  days7: { label: "近 7 天", durationMs: 7 * DAY_MS },
  day1: { label: "近 1 天", durationMs: DAY_MS },
  hours12: { label: "近 12 小时", durationMs: 12 * 3_600_000 },
  hours6: { label: "近 6 小时", durationMs: 6 * 3_600_000 },
  hour1: { label: "近 1 小时", durationMs: 3_600_000 },
};
const EFFORT_LEVELS = new Set(["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);

const DEFAULT_SETTINGS = {
  opacity: 0.96,
  alwaysOnTop: true,
  compact: false,
  orbMode: false,
  orbPool: "cursor-models",
  orbDisplayMode: "quota",
  orbPoolShape: "sphere",
  orbPoolCombined: false,
  intervalMs: 30_000,
  x: null,
  y: null,
  openAtLogin: false,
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
  tokenDisplayVersion: 2,
  smartDock: false, // WIP: 智能贴边有严重 bug，入口已关闭。
  privacyMode: false,
  motionPreference: "system",
  quotaAlerts: false, // WIP: 额度提醒有严重 bug，入口已关闭。
  alertThreshold: 20, // WIP: 提醒阈值有严重 bug，入口已关闭。
  taskbarMeters: true,
  taskbarMetersSecondary: true,
};

let usageEventCache = [];
let usageCacheScope = null;
let usageCachePrimed = false;

function ensureAppDir() {
  fs.mkdirSync(APP_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  ensureAppDir();
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function loadSettings() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(SETTINGS_PATH, "utf8"));
  } catch {
    // First launch uses defaults.
  }
  const next = { ...DEFAULT_SETTINGS, ...raw };
  for (const key of ["orbPool", "quotaLevelPool"]) {
    if (isRetiredGeminiDesktopPool(next[key])) next[key] = DEFAULT_SETTINGS[key];
  }
  // WIP: 智能贴边、额度提醒有严重 bug，入口已关闭，忽略本地已保存的开启状态。
  next.smartDock = false;
  next.quotaAlerts = false;
  if (raw.tokenDisplayVersion !== 2) {
    if (!raw.trendMetric || raw.trendMetric === "effective") next.trendMetric = "total";
    next.tokenDisplayVersion = 2;
    if (fs.existsSync(SETTINGS_PATH)) writeJson(SETTINGS_PATH, next);
  }
  return next;
}

function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  writeJson(SETTINGS_PATH, next);
  return next;
}

function stateDbPath() {
  return path.join(
    process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
    "Cursor",
    "User",
    "globalStorage",
    "state.vscdb"
  );
}

function decodeJwt(token) {
  const payload = token.split(".")[1];
  const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
  return JSON.parse(Buffer.from(padded, "base64url").toString("utf8"));
}

function readCursorAuth() {
  const dbPath = stateDbPath();
  if (!fs.existsSync(dbPath)) throw new Error("未找到 Cursor 登录数据。请先在 Cursor 里登录账号。");
  let accessToken;
  let refreshToken;
  let email;
  let membership;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const get = (key) => {
      const row = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get(key);
      return row ? String(row.value) : null;
    };
    accessToken = get("cursorAuth/accessToken");
    refreshToken = get("cursorAuth/refreshToken");
    email = get("cursorAuth/cachedEmail");
    membership = get("cursorAuth/stripeMembershipType");
  } finally {
    db?.close();
  }
  if (!accessToken) throw new Error("Cursor 本地状态里没有 accessToken，请重新登录 Cursor。");
  return { accessToken, refreshToken, email, membership };
}

async function refreshAccessToken(refreshToken, expectedAccount) {
  const resp = await fetch("https://api2.cursor.sh/oauth/token", {
    method: "POST",
    redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json", "User-Agent": BROWSER_UA },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ grant_type: "refresh_token", client_id: OAUTH_CLIENT_ID, refresh_token: refreshToken }),
  });
  const data = await resp.json();
  if (!data?.access_token) throw new Error("会话已过期，请重新登录 Cursor。");
  if (cursorSubscription.accountKey(decodeJwt(data.access_token).sub) !== expectedAccount) throw new Error("Cursor 刷新登录身份不一致");
  writeJson(SESSION_PATH, { accessToken: data.access_token, accountKey: expectedAccount, refreshedAt: Date.now() });
  return data.access_token;
}

async function resolveAuth() {
  const local = readCursorAuth();
  let expectedAccount;
  try { expectedAccount = cursorSubscription.accountKey(decodeJwt(local.accessToken).sub); }
  catch { throw new Error("Cursor 本地登录身份不可用，请重新登录"); }
  let accessToken = local.accessToken;
  try {
    const claims = decodeJwt(accessToken);
    const expMs = (claims.exp || 0) * 1000;
    if (expMs && expMs < Date.now() + 60_000 && local.refreshToken) accessToken = await refreshAccessToken(local.refreshToken, expectedAccount);
  } catch (err) {
    const cached = readJson(SESSION_PATH, null);
    try {
      const cachedClaims = decodeJwt(cached?.accessToken || "");
      if (cursorSubscription.accountKey(cachedClaims.sub) !== expectedAccount || cachedClaims.exp * 1000 <= Date.now()) throw new Error();
      accessToken = cached.accessToken;
    } catch { throw new Error("Cursor 登录刷新失败，请重新登录"); }
  }
  const claims = decodeJwt(accessToken);
  const sub = String(claims.sub || "");
  const userKey = sub.includes("|") ? sub.split("|").pop() : sub;
  return {
    accessToken,
    cookie: `${userKey}%3A%3A${accessToken}`,
    email: local.email,
    membership: local.membership,
    accountKey: expectedAccount,
  };
}

function currentCursorAccountKey() {
  try { return cursorSubscription.accountKey(decodeJwt(readCursorAuth().accessToken).sub); }
  catch { return null; }
}

async function cursorFetch(auth, method, url, body, bearer = false) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !["cursor.com", "api2.cursor.sh"].includes(target.hostname)
    || target.username || target.password || target.port) throw new Error("Cursor 请求地址不受信任");
  const headers = { "User-Agent": BROWSER_UA, Origin: "https://cursor.com", Referer: "https://cursor.com/dashboard" };
  if (bearer) {
    headers.Authorization = `Bearer ${auth.accessToken}`;
    headers["Connect-Protocol-Version"] = "1";
    headers["Content-Type"] = "application/json";
  } else {
    headers.Cookie = `WorkosCursorSessionToken=${auth.cookie}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
  }
  let resp;
  try {
    resp = await fetch(url, { method, headers, redirect: "error", signal: AbortSignal.timeout(20_000),
      body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new Error("Cursor 网络查询失败或超时"); }
  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (resp.ok) throw new Error("Cursor 返回格式无效");
  }
  if (!resp.ok) {
    const err = new Error(`Cursor API ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return data;
}

function num(value) {
  if (value == null || value === "" || value === "-") return 0;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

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
  if (!scored.length) return 0;
  scored.sort((left, right) => right.precision - left.precision);
  return scored[0].value;
}

function parseIsoOrMs(value) {
  if (value == null) return null;
  if (typeof value === "number") return value > 1e12 ? value : value * 1000;
  const s = String(value);
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n > 1e12 ? n : n * 1000;
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

function isCursorModel(name, autoBucketModels) {
  const id = String(name || "").toLowerCase();
  if ((autoBucketModels || []).some((m) => String(m).toLowerCase() === id)) return true;
  return /^(composer|cursor-grok|grok-4|vega|default)/i.test(id);
}

function sumTokens(row) {
  return {
    input: num(row.inputTokens ?? row.totalInputTokens),
    output: num(row.outputTokens ?? row.totalOutputTokens),
    cacheRead: num(row.cacheReadTokens ?? row.totalCacheReadTokens),
    cacheWrite: num(row.cacheWriteTokens ?? row.totalCacheWriteTokens),
  };
}

function addTokens(a, b) {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  };
}

function emptyTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
}

function decorateTokens(t) {
  return { ...t, effective: t.input + t.output, total: t.input + t.output + t.cacheRead + t.cacheWrite };
}

function eventTokens(event) {
  if (event && ("input" in event || "output" in event || "cacheRead" in event || "cacheWrite" in event)) {
    return {
      input: num(event.input),
      output: num(event.output),
      cacheRead: num(event.cacheRead),
      cacheWrite: num(event.cacheWrite),
    };
  }
  const tu = event.tokenUsage || {};
  return {
    input: num(tu.inputTokens),
    output: num(tu.outputTokens),
    cacheRead: num(tu.cacheReadTokens),
    cacheWrite: num(tu.cacheWriteTokens),
  };
}

function eventCostCents(event) {
  return num(event.costCents ?? event.chargedCents ?? event.tokenUsage?.totalCents ?? event.usageBasedCosts);
}

function eventEquivalentCostCents(event) {
  const value = event.equivalentCostCents ?? event.tokenUsage?.totalCents ?? event.costCents ?? event.chargedCents;
  return value == null ? 0 : num(value);
}

function unallocatedEventCostCents(event) {
  if (String(event.eventKey).startsWith("codex:review-turn:")) return 0;
  const allocated = num(event.inputCostCents) + num(event.cacheReadCostCents)
    + num(event.cacheWriteCostCents) + num(event.outputCostCents);
  const remainder = eventEquivalentCostCents(event) - allocated;
  return remainder > 1e-6 ? remainder : 0;
}

function costSummary(events) {
  const summary = {
    equivalentCostCents: 0,
    equivalentCostLowCents: 0,
    equivalentCostHighCents: 0,
    inputCostCents: 0,
    cacheReadCostCents: 0,
    cacheWriteCostCents: 0,
    cacheCostCents: 0,
    outputCostCents: 0,
    unallocatedCostCents: 0,
    reviewCostCents: 0,
    pricedEvents: 0,
    totalEvents: events.length,
  };
  for (const event of events) {
    if (event.equivalentCostCents == null) continue;
    summary.pricedEvents += 1;
    summary.equivalentCostCents += num(event.equivalentCostCents);
    summary.equivalentCostLowCents += num(event.equivalentCostLowCents ?? event.equivalentCostCents);
    summary.equivalentCostHighCents += num(event.equivalentCostHighCents ?? event.equivalentCostCents);
    summary.inputCostCents += num(event.inputCostCents);
    summary.cacheReadCostCents += num(event.cacheReadCostCents);
    summary.cacheWriteCostCents += num(event.cacheWriteCostCents);
    summary.cacheCostCents += num(event.cacheCostCents);
    summary.outputCostCents += num(event.outputCostCents);
    summary.unallocatedCostCents += unallocatedEventCostCents(event);
    if (String(event.eventKey).startsWith("codex:review-turn:")) summary.reviewCostCents += num(event.equivalentCostCents);
  }
  summary.coveragePercent = summary.totalEvents ? summary.pricedEvents / summary.totalEvents * 100 : 100;
  return summary;
}

function quotaCostSummary(events) {
  events = events.filter((event) => event.source !== "codex" || !/spark/i.test(event.model || ""));
  const summary = {
    equivalentCostCents: 0,
    equivalentCostLowCents: 0,
    equivalentCostHighCents: 0,
    pricedEvents: 0,
    totalEvents: events.length,
  };
  for (const event of events) {
    if (event.quotaEquivalentCostCents == null) continue;
    summary.pricedEvents += 1;
    summary.equivalentCostCents += num(event.quotaEquivalentCostCents);
    summary.equivalentCostLowCents += num(event.quotaEquivalentCostLowCents ?? event.quotaEquivalentCostCents);
    summary.equivalentCostHighCents += num(event.quotaEquivalentCostHighCents ?? event.quotaEquivalentCostCents);
  }
  summary.coveragePercent = summary.totalEvents ? summary.pricedEvents / summary.totalEvents * 100 : 100;
  return summary;
}

function speedUsageSummary(events, { quota = false } = {}) {
  const rows = Array.isArray(events) ? events : [];
  const costKey = quota ? "quotaEquivalentCostCents" : "equivalentCostCents";
  const allPriced = rows.length > 0 && rows.every((event) => event[costKey] != null);
  const result = { normal: 0, fast: 0, unknown: 0, basis: allPriced ? "equivalent-cost" : "tokens" };
  for (const event of rows) {
    const tokens = eventTokens(event);
    const weight = allPriced
      ? Math.max(0, num(event[costKey]))
      : Math.max(0, tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite);
    const bucket = event.fastKnown === false ? "unknown" : event.fast ? "fast" : "normal";
    result[bucket] += weight;
  }
  result.total = result.normal + result.fast + result.unknown;
  return result;
}

function inferPoolQuota(costs, percentUsed, officialLimitCents = null) {
  const ratio = Number(percentUsed) > 0 ? Number(percentUsed) / 100 : null;
  const usedCents = num(costs?.equivalentCostCents);
  const inferredTotalCents = ratio ? usedCents / ratio : null;
  const official = Number(officialLimitCents) > 0 ? Number(officialLimitCents) : null;
  return {
    usedCents,
    inferredTotalCents,
    inferredRemainingCents: inferredTotalCents == null ? null : Math.max(0, inferredTotalCents - usedCents),
    packageTotalCents: official ?? inferredTotalCents,
    packageTotalSource: official == null ? "usage-percent" : "cursor-api",
  };
}

function cursorModelQuota(capacityCents, officialPercentUsed, events, equivalentCosts) {
  const chargedCents = events.reduce((sum, event) => sum + eventCostCents(event), 0);
  const officialPercent = finitePercent(officialPercentUsed);
  if (capacityCents) {
    const usedCents = officialPercent == null
      ? chargedCents : capacityCents * officialPercent / 100;
    return {
      ...codexAccounting.dollarQuota(capacityCents, usedCents),
      chargedCents,
      estimateStatus: officialPercent == null ? "local-dollar-usage" : "cursor-api-percent",
    };
  }
  const inferred = inferPoolQuota(equivalentCosts, officialPercent);
  return {
    ...inferred,
    chargedCents,
    percentUsed: officialPercent,
    percentRemaining: officialPercent == null ? null : Math.max(0, 100 - officialPercent),
  };
}

function startOfLocalDay(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function daysLeft(endMs) {
  if (!endMs) return null;
  return Math.max(0, Math.ceil((endMs - Date.now()) / DAY_MS));
}

function normalizeModelDescriptor(rawName) {
  const original = String(rawName || "unknown");
  let clean = original.replace(/^cursor-/i, "");
  const parts = clean.split("-").filter(Boolean);
  let fast = false;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (parts[i].toLowerCase() === "fast") {
      fast = true;
      parts.splice(i, 1);
    }
  }
  let effort = null;
  if (parts.length && EFFORT_LEVELS.has(parts[parts.length - 1].toLowerCase())) effort = parts.pop().toLowerCase();
  const base = parts.join("-") || clean || "unknown";
  clean = base + (effort ? `-${effort}` : "") + (fast ? "-fast" : "");
  return { original, clean, base, fast, effort };
}

function modelLabel(descriptor, precision) {
  return ModelDisplay.format(descriptor, { precision });
}

function computeModelBreakdowns(events, autoBucketModels = []) {
  const grouped = { coarse: new Map(), speed: new Map(), exact: new Map() };
  const precisions = Object.entries(grouped);
  for (const event of events) {
    const descriptor = normalizeModelDescriptor(event.model);
    if (event.effort != null) descriptor.effort = String(event.effort);
    if ("fast" in event) descriptor.fast = Boolean(event.fast);
    descriptor.fastKnown = event.fastKnown !== false;
    const tokens = eventTokens(event);
    const count = eventCount([event]);
    const reasoning = Math.max(0, num(event.reasoning));
    const costCents = eventEquivalentCostCents(event);
    const unallocatedCostCents = unallocatedEventCostCents(event);
    for (const [precision, groups] of precisions) {
      const key = precision === "coarse"
        ? descriptor.base
        : precision === "speed"
          ? `${descriptor.base}|${descriptor.fastKnown ? (descriptor.fast ? "fast" : "standard") : "unknown"}`
          : `${descriptor.base}|${descriptor.effort || "default"}|${descriptor.fastKnown ? (descriptor.fast ? "fast" : "standard") : "unknown"}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          name: descriptor.base,
          label: modelLabel(descriptor, precision),
          fast: descriptor.fast,
          fastKnown: descriptor.fastKnown,
          effort: descriptor.effort,
          count: 0,
          reasoning: 0,
          costCents: 0,
          inputCostCents: 0,
          cacheReadCostCents: 0,
          cacheWriteCostCents: 0,
          outputCostCents: 0,
          unallocatedCostCents: 0,
          tokens: emptyTokens(),
          cursor: isCursorModel(event.model, autoBucketModels),
        });
      }
      const group = groups.get(key);
      group.count += count;
      group.reasoning += reasoning;
      group.costCents += costCents;
      group.inputCostCents += num(event.inputCostCents);
      group.cacheReadCostCents += num(event.cacheReadCostCents);
      group.cacheWriteCostCents += num(event.cacheWriteCostCents);
      group.outputCostCents += num(event.outputCostCents);
      group.unallocatedCostCents += unallocatedCostCents;
      group.tokens = addTokens(group.tokens, tokens);
    }
  }
  return Object.fromEntries(Object.entries(grouped).map(([precision, groups]) => [precision, [...groups.values()]
    .map((group) => ({ ...group, ...decorateTokens(group.tokens), tokens: undefined }))
    .sort((a, b) => b.total - a.total || b.effective - a.effective || b.costCents - a.costCents)]));
}

function buildModelBreakdowns(events, autoBucketModels = []) {
  return modelBreakdownCache.get(JSON.stringify(autoBucketModels), events,
    () => computeModelBreakdowns(events, autoBucketModels));
}

function addLocalDays(timestamp, days) {
  const d = new Date(timestamp);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

function makeTrendBoundaries(range, now) {
  const dayStart = startOfLocalDay(now);
  if (range === "day") {
    const boundaries = [];
    for (let i = 0; i <= 24; i += 1) {
      const d = new Date(dayStart);
      d.setHours(i, 0, 0, 0);
      boundaries.push(d.getTime());
    }
    return boundaries;
  }
  const count = range === "week" ? 7 : 30;
  const first = addLocalDays(dayStart, -(count - 1));
  return Array.from({ length: count + 1 }, (_unused, i) => addLocalDays(first, i));
}

function emptyTrendSlice() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    effective: 0,
    total: 0,
    equivalentCostCents: 0,
    inputCostCents: 0,
    cacheReadCostCents: 0,
    cacheWriteCostCents: 0,
    cacheCostCents: 0,
    outputCostCents: 0,
    unallocatedCostCents: 0,
  };
}

function eventSpeedKey(event) {
  return event?.fast && event?.fastKnown !== false ? "fast" : "normal";
}

function addTrendSlice(target, tokens, event) {
  const cost = eventEquivalentCostCents(event);
  target.input += tokens.input;
  target.output += tokens.output;
  target.cacheRead += tokens.cacheRead;
  target.cacheWrite += tokens.cacheWrite;
  target.effective += tokens.effective;
  target.total += tokens.total;
  target.equivalentCostCents += cost;
  target.inputCostCents += num(event.inputCostCents);
  target.cacheReadCostCents += num(event.cacheReadCostCents);
  target.cacheWriteCostCents += num(event.cacheWriteCostCents);
  target.cacheCostCents += num(event.cacheCostCents);
  target.outputCostCents += num(event.outputCostCents);
  target.unallocatedCostCents += unallocatedEventCostCents(event);
  if ("costCents" in target) target.costCents += cost;
}

function buildTrendSeries(events, range, now = Date.now()) {
  const custom = typeof range === "object" ? TrendRange.spec(range, now) : null;
  const boundaries = custom ? custom.boundaries : makeTrendBoundaries(range, now);
  const buckets = boundaries.slice(0, -1).map((start, index) => {
    const d = new Date(start);
    const isDay = range === "day";
    return {
      start,
      end: boundaries[index + 1],
      label: isDay
        ? `${String(d.getHours()).padStart(2, "0")}:00–${String((d.getHours() + 1) % 24).padStart(2, "0")}:00`
        : `${d.getMonth() + 1}月${d.getDate()}日`,
      shortLabel: isDay ? String(d.getHours()).padStart(2, "0") : `${d.getMonth() + 1}/${d.getDate()}`,
      ...(custom ? TrendRange.labels(start, boundaries[index + 1], custom.bucket) : {}),
      ...emptyTrendSlice(),
      costCents: 0,
      count: 0,
      speed: {
        normal: emptyTrendSlice(),
        fast: emptyTrendSlice(),
      },
      models: Object.create(null),
    };
  });
  for (const event of events) {
    const ts = parseIsoOrMs(event.timestamp);
    if (!ts || ts < boundaries[0] || ts >= boundaries[boundaries.length - 1]) continue;
    let low = 0;
    let high = boundaries.length - 1;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (boundaries[middle] <= ts) low = middle;
      else high = middle;
    }
    const index = low;
    if (index < 0) continue;
    const t = decorateTokens(eventTokens(event));
    const bucket = buckets[index];
    addTrendSlice(bucket, t, event);
    addTrendSlice(bucket.speed[eventSpeedKey(event)], t, event);
    const model = normalizeModelDescriptor(event.model).base;
    bucket.models[model] ||= emptyTrendSlice();
    addTrendSlice(bucket.models[model], t, event);
    bucket.count += 1;
  }
  return buckets;
}

function eventCacheKey(event) {
  return cursorEventKey(event);
}

function cursorSnapshotProgress(event) {
  const tokens = eventTokens(event);
  return {
    tokens: tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite,
    cost: num(event.tokenUsage?.totalCents ?? event.chargedCents ?? event.costCents),
  };
}

function preferCursorSnapshot(current, candidate) {
  if (!current) return candidate;
  const a = cursorSnapshotProgress(current);
  const b = cursorSnapshotProgress(candidate);
  if (b.tokens !== a.tokens) return b.tokens > a.tokens ? candidate : current;
  return b.cost > a.cost ? candidate : current;
}

function collapseCursorSnapshots(events) {
  const merged = new Map();
  for (const event of events || []) {
    const key = eventCacheKey(event);
    merged.set(key, preferCursorSnapshot(merged.get(key), event));
  }
  return [...merged.values()];
}

async function fetchAllUsageEventPages(auth, userId, startDate, endDate) {
  const pageSize = 100;
  const requestPage = (page) => cursorFetch(auth, "POST", "https://cursor.com/api/dashboard/get-filtered-usage-events", {
    startDate: String(startDate), endDate: String(endDate), page, pageSize, userId,
  });
  const first = await requestPage(1);
  const total = num(first?.totalUsageEventsCount);
  const pageCount = Math.min(50, Math.ceil(total / pageSize));
  const events = [...(first?.usageEventsDisplay || [])];
  for (let firstPage = 2; firstPage <= pageCount; firstPage += 4) {
    const pages = [];
    for (let page = firstPage; page < Math.min(firstPage + 4, pageCount + 1); page += 1) pages.push(requestPage(page));
    const results = await Promise.all(pages);
    for (const result of results) events.push(...(result?.usageEventsDisplay || []));
  }
  return { events, total, truncated: pageCount * pageSize < total };
}

async function fetchCachedUsageEvents(auth, userId, fullStart, endDate) {
  const scope = `${userId}:${fullStart}`;
  const isPrimed = usageCachePrimed && usageCacheScope === scope;
  const latestTimestamp = isPrimed && usageEventCache.length
    ? Math.max(...usageEventCache.map((event) => parseIsoOrMs(event.timestamp) || 0))
    : 0;
  const queryStart = isPrimed ? Math.max(fullStart, (latestTimestamp || endDate) - 10 * 60_000) : fullStart;
  const result = await fetchAllUsageEventPages(auth, userId, queryStart, endDate);
  const merged = new Map();
  if (isPrimed) for (const event of usageEventCache) merged.set(eventCacheKey(event), event);
  for (const event of result.events) {
    const key = eventCacheKey(event);
    merged.set(key, preferCursorSnapshot(merged.get(key), event));
  }
  usageEventCache = [...merged.values()]
    .filter((event) => {
      const ts = parseIsoOrMs(event.timestamp);
      return ts && ts >= fullStart && ts <= endDate + 60_000;
    })
    .sort((a, b) => num(b.timestamp) - num(a.timestamp));
  usageCacheScope = scope;
  usageCachePrimed = true;
  return { events: usageEventCache, total: isPrimed ? usageEventCache.length : result.total, truncated: result.truncated };
}

function cursorEventToHistory(event, pricingSnapshot, autoBucketModels = [], history = null, accountKey = null) {
  const descriptor = normalizeModelDescriptor(event.model);
  const tokens = eventTokens(event);
  const normalized = {
    source: "cursor",
    accountKey,
    eventKey: eventCacheKey(event),
    timestamp: parseIsoOrMs(event.timestamp),
    model: event.model || "unknown",
    effort: descriptor.effort,
    fast: descriptor.fast,
    fastKnown: String(event.model || "").toLowerCase() !== "default",
    pool: isCursorModel(event.model, autoBucketModels) ? "cursor-models" : "other-models",
    ...tokens,
    reasoning: 0,
    costCents: eventCostCents(event),
    count: 1,
  };
  const existing = history?.getEvent("cursor", normalized.eventKey);
  const lockedPricing = history?.pricingSnapshot(existing?.pricingSnapshotId) || pricingSnapshot;
  const modelTotal = event.tokenUsage?.totalCents;
  const exactTotal = modelTotal ?? event.chargedCents ?? null;
  return { ...normalized, ...priceEvent(normalized, lockedPricing, {
    authoritativeTotalCents: exactTotal,
    authoritativeSource: modelTotal == null ? "charged-total" : "model-total",
  }) };
}

function sumEventTokens(events) {
  let total = emptyTokens();
  for (const event of events) total = addTokens(total, eventTokens(event));
  return decorateTokens(total);
}

function eventCount(events) {
  return events.reduce((sum, event) => sum + (String(event.eventKey).startsWith("codex:review-turn:") ? 0 : Math.max(1, num(event.count) || 1)), 0);
}

function lastEventFromHistory(events) {
  const event = events.at(-1);
  if (!event) return null;
  return {
    source: event.source,
    model: normalizeModelDescriptor(event.model).clean,
    effort: event.effort || null,
    fast: event.fast,
    fastKnown: event.fastKnown,
    at: parseIsoOrMs(event.timestamp),
    tokens: eventTokens(event),
    reasoning: num(event.reasoning),
    costCents: event.costCents,
    equivalentCostCents: event.equivalentCostCents,
    inputCostCents: event.inputCostCents,
    cacheReadCostCents: event.cacheReadCostCents,
    cacheWriteCostCents: event.cacheWriteCostCents,
    outputCostCents: event.outputCostCents,
  };
}

function trendBundle(events, now) {
  return {
    day: buildTrendSeries(events, "day", now),
    week: buildTrendSeries(events, "week", now),
    month: buildTrendSeries(events, "month", now),
  };
}

function withCursorHistoryTotals(snapshot, events, now = Date.now()) {
  if (!snapshot) return null;
  const windows = { m5: [], h1: [], today: [] };
  for (const event of events) {
    if (event.timestamp >= now - 5 * 60_000) windows.m5.push(event);
    if (event.timestamp >= now - 60 * 60_000) windows.h1.push(event);
    if (event.timestamp >= startOfLocalDay(now)) windows.today.push(event);
  }
  // Replaying quota caches must not hide another account's newer history.
  // Preserve the account ledger, dates and its original sampling time.
  return { ...snapshot,
    tokens: { ...snapshot.tokens, ...Object.fromEntries(Object.entries(windows).map(([key, rows])=>[key, sumEventTokens(rows)])), d30: sumEventTokens(events) },
    costs: { ...snapshot.costs, all30Equivalent: costSummary(events), todayEquivalent: costSummary(windows.today),
      todayCents: windows.today.reduce((sum,event)=>sum+eventCostCents(event),0) },
    modelBreakdowns: buildModelBreakdowns(events), trends: trendBundle(events, now),
    lastEvent: lastEventFromHistory(events), eventCount: eventCount(events) };
}

async function fetchCursorSnapshot(pricingSnapshot) {
  const auth = await resolveAuth();
  const initial = await Promise.allSettled([
    cursorFetch(auth, "GET", "https://cursor.com/api/auth/me"),
    cursorFetch(auth, "GET", "https://cursor.com/api/usage-summary"),
    cursorFetch(auth, "POST", "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", {}, true),
    cursorFetch(auth, "POST", "https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo", {}, true),
  ]);
  if (initial[0].status !== "fulfilled" || initial[3].status !== "fulfilled") throw new Error("Cursor 账号或套餐查询失败");
  const me = initial[0].value;
  const summary = initial[1].status === "fulfilled" ? initial[1].value : null;
  const period = initial[2].status === "fulfilled" ? initial[2].value : null;
  const plan = initial[3].value;
  if (!me?.id || !plan?.planInfo) throw new Error("Cursor 账号或套餐返回格式无效");
  const merged = cursorSubscription.isMergedPlan(plan);
  if (!merged && !summary && !period) throw new Error("Cursor 额度查询失败");
  const history = getHistory();
  const now = Date.now();
  let status = null;
  if (merged) {
    try { status = await cursorFetch(auth, "GET", "https://cursor.com/api/dashboard/v2/usage-status?scope=user"); }
    catch { /* Precise percent and weekly reset can still come from the IDE API. */ }
    if (!cursorSubscription.quotaFromStatus(status) && period?.planUsage?.autoPercentUsed == null) {
      throw new Error("Cursor 共享周额度暂不可用");
    }
  }
  const subscription = cursorSubscription.subscriptionWindow(plan, summary, period, status);
  const planUsage = period?.planUsage || {};
  const individual = summary?.individualUsage?.plan || {};
  const onDemand = summary?.individualUsage?.onDemand || period?.spendLimitUsage || {};
  const cycleStart = subscription.startsAt;
  const cycleEnd = subscription.resetsAt;
  const autoBucketModels = period?.autoBucketModels || [];
  const fullStart = Math.min(cycleStart || now, startOfLocalDay(now - (merged ? 29 : 31) * DAY_MS));
  let agg = null;
  let usageResult;
  let usageError = null;
  if (merged) {
    try {
      const previousUsage = history.loadCache(`cursor-usage-status:${auth.accountKey}`)?.value;
      const prior = previousUsage ? history.getEvents({ copy: false, sources: "cursor", start: fullStart, end: now + 60_000 })
        .filter(event => event.accountKey === auth.accountKey && event.eventKey.startsWith("cursor:v3:")) : [];
      const latest = prior.at(-1)?.timestamp;
      const incremental = previousUsage?.quotaResetsAt === cycleEnd && previousUsage?.quotaStartsAt === cycleStart
        && typeof previousUsage?.hasOtherIncludedUsage === 'boolean';
      const queryStart = incremental ? Math.max(fullStart, (latest || previousUsage.sampledAt) - 10 * 60_000) : fullStart;
      usageResult = await cursorSubscription.fetchBillingItems(auth, cursorFetch, { start: queryStart, end: now,
        accountKey: auth.accountKey, quotaStart: cycleStart || now });
      if (incremental && previousUsage.hasOtherIncludedUsage) usageResult.hasOtherIncludedUsage = true;
      if (currentCursorAccountKey() !== auth.accountKey) throw new Error('Cursor 登录账号已切换');
      history.applyCursorTierEvidence(auth.accountKey, usageResult.events.map(event => ({
        eventKey: event.eventKey, evidence: cursorParameters.evidenceForEvent(history, event),
      })));
      usageResult.events = usageResult.events.map(event => cursorParameters.enrichEvent(history, event)).map(event => ({ ...event,
        pool: isCursorModel(event.model, autoBucketModels) ? "cursor-models" : "other-models",
        ...priceEvent(event, history.pricingSnapshot(history.getEvent("cursor", event.eventKey)?.pricingSnapshotId) || pricingSnapshot),
      }));
    } catch { usageError = "新账单查询失败，保留上次成功记录"; }
  } else {
    const results = await Promise.allSettled([
      cursorFetch(auth, "POST", "https://cursor.com/api/dashboard/get-aggregated-usage-events", {
        teamId: 0, startDate: String(cycleStart || now - 30 * DAY_MS), endDate: String(now), userId: me?.id,
      }),
      fetchCachedUsageEvents(auth, me?.id, fullStart, now),
    ]);
    agg = results[0].status === "fulfilled" ? results[0].value : null;
    if (results[1].status === "fulfilled") usageResult = { ...results[1].value,
      events: results[1].value.events.map(event => cursorEventToHistory(event, pricingSnapshot, autoBucketModels, history, auth.accountKey)) };
    else usageError = "账单查询失败，保留上次成功记录";
  }
  if (currentCursorAccountKey() !== auth.accountKey) throw new Error("Cursor 登录账号已切换，等待重新采集");
  if (usageResult) {
    history.upsertEvents(usageResult.events);
    history.saveCache(`cursor-usage-status:${auth.accountKey}`, { sampledAt: now, truncated: usageResult.truncated,
      ...(merged ? { quotaStartsAt: cycleStart, quotaResetsAt: cycleEnd, hasOtherIncludedUsage: usageResult.hasOtherIncludedUsage } : {}) });
  }
  const lastUsage = history.loadCache(`cursor-usage-status:${auth.accountKey}`)?.value;
  history.saveCache("cursor-active-account", { accountKey: auth.accountKey });

  const autoPct = merged ? subscription.officialQuota?.usedPercent ?? cursorSubscription.number(planUsage.autoPercentUsed)
    : pickUsagePercent(individual.autoPercentUsed, planUsage.autoPercentUsed);
  const officialAutoPct = [individual.autoPercentUsed, planUsage.autoPercentUsed]
    .some((value) => finitePercent(value) != null) || subscription.officialQuota ? autoPct : null;
  const apiPct = pickUsagePercent(individual.apiPercentUsed, planUsage.apiPercentUsed);
  const totalPct = pickUsagePercent(individual.totalPercentUsed, planUsage.totalPercentUsed);
  const includedLimit = num(individual.limit ?? planUsage.limit);
  const includedUsed = num(individual.used ?? planUsage.includedSpend);
  const includedRemaining = individual.remaining != null ? num(individual.remaining) : Math.max(0, includedLimit - includedUsed);
  const bonusUsed = num(individual.breakdown?.bonus ?? planUsage.bonusSpend);
  const samplePool = `${subscription.pool}:${auth.accountKey}`;
  if (cycleEnd == null || cycleEnd > now) history.saveQuotaSample({ source: "cursor", pool: samplePool, timestamp: now, usedPercent: autoPct,
    windowMinutes: subscription.windowMinutes, resetsAt: cycleEnd, startsAt: subscription.startsEstimated ? null : cycleStart });
  if (!merged) history.saveQuotaSample({ source: "cursor", pool: `other-models:${auth.accountKey}`, timestamp: now, usedPercent: apiPct, resetsAt: cycleEnd, startsAt: cycleStart });

  let cursorTokens = emptyTokens();
  let otherTokens = emptyTokens();
  for (const row of agg?.aggregations || []) {
    const t = sumTokens(row);
    if (isCursorModel(row.modelIntent, autoBucketModels) || row.tier === 2) cursorTokens = addTokens(cursorTokens, t);
    else otherTokens = addTokens(otherTokens, t);
  }
  const cycleTokens = {
    input: num(agg?.totalInputTokens), output: num(agg?.totalOutputTokens),
    cacheRead: num(agg?.totalCacheReadTokens), cacheWrite: num(agg?.totalCacheWriteTokens),
  };

  const cycleEvents = history.getEvents({ copy: false, sources: "cursor", start: cycleStart || now - 31 * DAY_MS, end: now + 60_000 })
    .filter(event => event.accountKey === auth.accountKey);
  // Request statistics include every collected account; quota cycles stay
  // scoped to the currently authenticated account's ledger.
  const trendEvents = history.getEvents({ copy: false, sources: "cursor", start: startOfLocalDay(now - 29 * DAY_MS), end: now + 60_000 });
  if (merged || !agg) {
    cursorTokens = sumEventTokens(cycleEvents.filter(event => event.pool === "cursor-models"));
    otherTokens = sumEventTokens(cycleEvents.filter(event => event.pool === "other-models"));
    Object.assign(cycleTokens, sumEventTokens(cycleEvents));
  }
  const windows = { m5: emptyTokens(), h1: emptyTokens(), today: emptyTokens() };
  for (const event of trendEvents) {
    const ts = parseIsoOrMs(event.timestamp);
    const t = eventTokens(event);
    if (ts >= now - 5 * 60_000) windows.m5 = addTokens(windows.m5, t);
    if (ts >= now - 60 * 60_000) windows.h1 = addTokens(windows.h1, t);
    if (ts >= startOfLocalDay(now)) windows.today = addTokens(windows.today, t);
  }

  const lastEvent = lastEventFromHistory(trendEvents);
  const todayEvents = trendEvents.filter((event) => parseIsoOrMs(event.timestamp) >= startOfLocalDay(now));
  const todayCostCents = todayEvents.reduce((sum, event) => sum + eventCostCents(event), 0);
  const cycleCostCents = cycleEvents.reduce((sum, event) => sum + eventCostCents(event), 0);
  const cycleEquivalent = costSummary(cycleEvents);
  const cursorPoolEvents = cycleEvents.filter((event) => event.pool === "cursor-models" || (!event.pool && isCursorModel(event.model, autoBucketModels)));
  const otherPoolEvents = cycleEvents.filter((event) => event.pool === "other-models" || (!event.pool && !isCursorModel(event.model, autoBucketModels)));
  const cursorPoolEquivalent = costSummary(cursorPoolEvents);
  const otherPoolEquivalent = costSummary(otherPoolEvents);
  const cursorPlanName = plan?.planInfo?.planName || summary?.membershipType || auth.membership || "Cursor";
  const cursorCapacity = merged ? null : codexAccounting.cursorCapacity(summary?.membershipType) || codexAccounting.cursorCapacity(auth.membership) || codexAccounting.cursorCapacity(cursorPlanName);
  const cursorPoolQuota = merged ? { ...cursorSubscription.unknownQuota(autoPct), ...subscription.officialQuota?.quotaEstimate }
    : cursorModelQuota(cursorCapacity, officialAutoPct, cursorPoolEvents, cursorPoolEquivalent);
  let equivalentQuota = merged ? cursorSubscription.equivalentQuota(cursorPoolEvents, autoPct,
    { startsAt: cycleStart, resetsAt: cycleEnd, sampledAt: now, hasOtherIncludedUsage: lastUsage?.hasOtherIncludedUsage }) : null;
  if (merged && usageError) {
    const previous = cursorSubscription.cachedSnapshot(history, auth.accountKey)?.value?.cursorModels?.equivalentQuota;
    equivalentQuota = previous?.resetsAt === cycleEnd && previous?.startsAt === cycleStart
      ? { ...previous, stale: true }
      : { ...equivalentQuota, inferredTotalCents: null, packageTotalCents: null, inferredRemainingCents: null,
        estimateStatus: 'usage-unavailable', stale: true, sampledAt: lastUsage?.sampledAt ?? null };
  }
  const otherPoolQuota = inferPoolQuota(otherPoolEquivalent, apiPct, includedLimit);
  const todayEquivalent = costSummary(todayEvents);

  return {
    fetchedAt: now,
    accountKey: auth.accountKey,
    subscriptionKind: subscription.kind,
    quotaCycleStart: cycleStart,
    quotaCycleEnd: cycleEnd,
    usageStatus: { ok: !usageError, error: usageError, sampledAt: lastUsage?.sampledAt ?? null, available: Boolean(lastUsage) },
    email: me?.email || auth.email,
    planName: cursorPlanName,
    planPrice: plan?.planInfo?.price || null,
    unlimited: Boolean(summary?.isUnlimited),
    billingCycleStart: subscription.billingCycleStart,
    billingCycleEnd: subscription.billingCycleEnd,
    daysLeft: daysLeft(cycleEnd),
    displayMessage: period?.displayMessage || null,
    totalPercentUsed: merged ? autoPct : totalPct,
    cursorModels: {
      name: merged ? "X 共享周额度" : "Cursor 模型", hint: merged ? "Grok / Cursor · 共享周额度" : "Grok / Composer",
      quotaPool: subscription.pool, samplePool, resetsAt: cycleEnd, startsAt: cycleStart,
      sampledAt: now,
      startsEstimated: subscription.startsEstimated, windowMinutes: subscription.windowMinutes,
      expired: cycleEnd != null && cycleEnd <= now,
      percentUsed: cursorPoolQuota.percentUsed ?? autoPct,
      percentRemaining: cursorPoolQuota.percentRemaining ?? (autoPct == null ? null : Math.max(0, 100 - autoPct)),
      officialPercentUsed: officialAutoPct,
      message: period?.autoModelSelectedDisplayMessage || summary?.autoModelSelectedDisplayMessage || null,
      tokens: lastUsage ? decorateTokens(cursorTokens) : { total: null, effective: null },
      apiEquivalent: cursorPoolEquivalent,
      quotaEstimate: cursorPoolQuota,
      ...(merged ? { equivalentQuota } : {}),
      speedUsage: speedUsageSummary(cursorPoolEvents),
    },
    otherModels: merged ? null : {
      samplePool: `other-models:${auth.accountKey}`, resetsAt: cycleEnd, startsAt: cycleStart,
      sampledAt: now,
      name: "其他模型", hint: "Claude / GPT 等", percentUsed: apiPct,
      percentRemaining: Math.max(0, 100 - apiPct),
      message: period?.namedModelSelectedDisplayMessage || summary?.namedModelSelectedDisplayMessage || null,
      includedCents: { used: includedUsed, limit: includedLimit, remaining: includedRemaining },
      bonusCents: bonusUsed,
      tokens: decorateTokens(otherTokens),
      apiEquivalent: otherPoolEquivalent,
      quotaEstimate: otherPoolQuota,
      speedUsage: speedUsageSummary(otherPoolEvents),
    },
    onDemand: merged ? {
      enabled: null, usedCents: cursorSubscription.number(status?.monthlyUsage?.usedCents),
      limitCents: cursorSubscription.number(status?.monthlyUsage?.limitCents), remainingCents: null,
      creditsUsedCents: cursorSubscription.number(status?.monthlyUsage?.creditsUsedCents),
    } : {
      enabled: Boolean(onDemand.enabled ?? (period?.spendLimitUsage && period.spendLimitUsage.individualLimit != null)),
      usedCents: num(onDemand.used ?? period?.spendLimitUsage?.individualUsed ?? period?.spendLimitUsage?.totalSpend),
      limitCents: onDemand.limit ?? period?.spendLimitUsage?.individualLimit ?? null,
      remainingCents: onDemand.remaining ?? period?.spendLimitUsage?.individualRemaining ?? null,
    },
    tokens: {
      cycle: lastUsage ? decorateTokens(cycleTokens) : { total: null, effective: null },
      m5: trendEvents.length || lastUsage ? decorateTokens(windows.m5) : { total: null, effective: null },
      h1: trendEvents.length || lastUsage ? decorateTokens(windows.h1) : { total: null, effective: null },
      today: trendEvents.length || lastUsage ? decorateTokens(windows.today) : { total: null, effective: null },
      d30: sumEventTokens(trendEvents),
    },
    costs: {
      cycleCents: cycleCostCents,
      todayCents: todayCostCents,
      cycleEquivalent,
      todayEquivalent,
      cursorModelsEquivalent: cursorPoolEquivalent,
      otherModelsEquivalent: otherPoolEquivalent,
      all30Equivalent: costSummary(trendEvents),
    },
    modelBreakdowns: buildModelBreakdowns(trendEvents, autoBucketModels),
    trends: {
      ...trendBundle(trendEvents, now),
    },
    lastEvent,
    eventCount: eventCount(trendEvents),
    cycleEventCount: eventCount(cycleEvents),
    eventsTruncated: usageResult?.truncated ?? lastUsage?.truncated ?? false,
  };
}

function codexPeriodStart(rateLimit, now) {
  const primary = rateLimit?.primary;
  if (primary?.resetsAt && primary?.windowMinutes) {
    const start = primary.resetsAt - primary.windowMinutes * 60_000;
    if (start < now && start > now - 90 * DAY_MS) return start;
  }
  return now - 30 * DAY_MS;
}

function codexRateWindows(rate) {
  const listed = Array.isArray(rate?.windows) && rate.windows.length
    ? rate.windows
    : [
        rate?.primary ? { slot: "primary", ...rate.primary } : null,
        rate?.secondary ? { slot: "secondary", ...rate.secondary } : null,
      ].filter(Boolean);
  const seen = new Set();
  return listed.filter((window) => {
    if (!window || !Number.isFinite(Number(window.windowMinutes))) return false;
    const key = `${window.slot || "window"}:${Number(window.windowMinutes)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function currentCodexRateWindow(window, now = Date.now()) {
  if (!window) return null;
  const resetsAt = Number(window.resetsAt);
  if (!Number.isFinite(resetsAt) || resetsAt > now) return { ...window, expired: false };
  return {
    ...window,
    sampledUsedPercent: window.usedPercent,
    usedPercent: 0,
    percentRemaining: 100,
    expired: true,
    expiredAt: resetsAt,
    resetsAt: null,
  };
}

function quotaWindowLabel(windowMinutes) {
  if (!windowMinutes) return "额度窗口";
  if (windowMinutes === 300) return "5 小时额度";
  if (windowMinutes === 10_080) return "7 天额度";
  if (windowMinutes % 1440 === 0) return `${windowMinutes / 1440} 天额度`;
  if (windowMinutes % 60 === 0) return `${windowMinutes / 60} 小时额度`;
  return `${windowMinutes} 分钟额度`;
}

function buildCodexSnapshot(now = Date.now(), pricingSnapshot = null) {
  const history = getHistory();
  const scan = scanCodexUsage(history);
  const codexDedupe = history.migrateCodexCumulativeEvents(scan.events);
  history.db.exec("BEGIN");
  try {
    history.quarantineCodexQuotaSamples(scan.excludedQuotaSamples);
    for (const sample of scan.quotaSamples || []) history.saveQuotaSample(sample);
    if (!scan.scanErrors?.length && scan.files > 0 && !history.loadCache("codex-provenance-samples-v1")) {
      history.saveCache("codex-provenance-samples-v1", { at: now });
    }
    history.db.exec("COMMIT");
  } catch (error) { history.db.exec("ROLLBACK"); throw error; }
  history.upsertEvents(scan.events.map((event) => {
    const existing = history.getEvent(event.source, event.eventKey);
    const originalPricing = history.pricingSnapshot(existing?.pricingSnapshotId) || pricingSnapshot;
    const priced = priceEvent(event, originalPricing);
    if (
      event.timestamp < (pricingSnapshot?.fetchedAt || now) - 5 * 60_000
      && priced.pricingStatus?.startsWith("official")
    ) priced.pricingStatus = `first-import-${priced.pricingStatus}`;
    return { ...event, ...priced };
  }));
  if (!scan.scanErrors?.length) {
    history.applyCodexAccounting(pricingSnapshot);
    history.applyCodexAccounting(pricingSnapshot, {
      version: codexAccounting.GPT61_VERSION, model: "gpt-6.1-sol",
    });
  }
  history.unifyCodexDollarEquivalent();
  const rate = getVerification().displayRate(now) || scan.rateLimit;
  const sampledRateWindows = codexRateWindows(rate);
  const rateWindows = sampledRateWindows.map((window) => currentCodexRateWindow(window, now));
  const usageWindow = rateWindows
    .slice()
    .sort((a, b) => Number(a.windowMinutes) - Number(b.windowMinutes))[0] || null;
  // Persist only source observations above. A merged display snapshot can carry
  // older windows and must never be written back with its newest timestamp.
  const periodStart = usageWindow?.expired
    ? usageWindow.expiredAt
    : codexPeriodStart({ primary: usageWindow }, now);
  const periodEvents = history.getEvents({ copy: false, sources: "codex", start: periodStart, end: now + 60_000 });
  const quotaSamples = history.getQuotaSamples({ copy: false, source: "codex", end: (rate?.timestamp || now) + 1 });
  const quotaWindows = rateWindows.map((window) => {
    const start = window.expired ? window.expiredAt : codexPeriodStart({ primary: window }, now);
    const sampledAt = window.sampledAt ?? rate?.timestamp ?? now;
    const events = history.getEvents({ copy: false, sources: "codex", start, end: now + 1 });
    const quotaEquivalent = quotaCostSummary(events);
    const estimate = estimateQuota({ samples: quotaSamples, events, window,
      sampledAt: Math.min(now, sampledAt), planType: window.planType || rate?.planType || scan.planType });
    const dollarQuota = codexAccounting.quota(window, window.planType || rate?.planType || scan.planType, quotaEquivalent.equivalentCostCents);
    return {
      ...window,
      officialUsedPercent: window.usedPercent,
      ...(dollarQuota ? {usedPercent:dollarQuota.percentUsed,percentRemaining:dollarQuota.percentRemaining} : {}),
      planType: rate.planType || scan.planType,
      name: quotaWindowLabel(window.windowMinutes),
      speedUsage: speedUsageSummary(events, { quota: true }),
      quotaEstimate: {
        usedCents: quotaEquivalent.equivalentCostCents,
        ...estimate,
        inferredRemainingCents: estimate.inferredTotalCents == null ? null
          : Math.max(0, estimate.inferredTotalCents - quotaEquivalent.equivalentCostCents),
        ...dollarQuota,
      },
    };
  });
  const primaryQuota = quotaWindows.find((window) => window.slot === "primary") || null;
  const secondaryQuota = quotaWindows.find((window) => window.slot === "secondary") || null;
  const activeQuota = quotaWindows.find((window) => window.slot === usageWindow?.slot && window.windowMinutes === usageWindow?.windowMinutes) || null;
  const trendEvents = history.getEvents({ copy: false, sources: "codex", start: startOfLocalDay(now - 29 * DAY_MS), end: now + 60_000 });
  const todayStart = startOfLocalDay(now);
  const todayEvents = trendEvents.filter((event) => event.timestamp >= todayStart);
  const hourEvents = trendEvents.filter((event) => event.timestamp >= now - 60 * 60_000);
  const minuteEvents = trendEvents.filter((event) => event.timestamp >= now - 5 * 60_000);
  const periodEquivalent = costSummary(periodEvents);
  const periodQuotaEquivalent = quotaCostSummary(periodEvents);
  const totalEquivalent = activeQuota?.quotaEstimate?.inferredTotalCents ?? null;
  const totalLow = activeQuota?.quotaEstimate?.inferredTotalLowCents ?? null;
  const totalHigh = activeQuota?.quotaEstimate?.inferredTotalHighCents ?? null;
  const quotaTotal = totalEquivalent;
  const quotaTotalLow = totalLow;
  const quotaTotalHigh = totalHigh;
  const tierEvidence = periodEvents.reduce((counts, event) => {
    const key = event.tierSource === "response" ? "response" : event.tierSource ? "local" : "unknown";
    counts[key] += eventCount([event]);
    return counts;
  }, { response: 0, local: 0, unknown: 0 });
  return {
    available: scan.available,
    fetchedAt: now,
    planName: codexPlanName(scan.planType),
    origins: scan.origins || [],
    files: scan.files || 0,
    scanErrors: scan.scanErrors || [],
    periodStart,
    periodEnd: usageWindow?.resetsAt || null,
    periodLabel: quotaWindowLabel(usageWindow?.windowMinutes),
    quota: {
      active: activeQuota,
      primary: primaryQuota,
      secondary: secondaryQuota,
      windows: quotaWindows,
      shortLimit: rate?.shortLimit || (quotaWindows.some((window) => window.windowMinutes === 300) ? "present" : "unknown"),
      credits: rate?.credits || null,
      sampledAt: rate?.timestamp || null,
    },
    tokens: {
      period: sumEventTokens(periodEvents),
      today: sumEventTokens(todayEvents),
      h1: sumEventTokens(hourEvents),
      m5: sumEventTokens(minuteEvents),
    },
    modelBreakdowns: buildModelBreakdowns(periodEvents),
    trends: trendBundle(trendEvents, now),
    lastEvent: lastEventFromHistory(trendEvents),
    eventCount: eventCount(periodEvents),
    apiEquivalent: {
      ...periodEquivalent,
      inferredTotalCents: totalEquivalent,
      inferredTotalLowCents: totalLow,
      inferredTotalHighCents: totalHigh,
      inferredRemainingCents: activeQuota?.quotaEstimate?.inferredRemainingCents ?? null,
    },
    quotaEquivalent: {
      ...periodQuotaEquivalent,
      inferredTotalCents: quotaTotal,
      inferredTotalLowCents: quotaTotalLow,
      inferredTotalHighCents: quotaTotalHigh,
      inferredRemainingCents: activeQuota?.quotaEstimate?.inferredRemainingCents ?? null,
    },
    tierEvidence,
    accounting: { version: codexAccounting.VERSION, note: codexAccounting.NOTE },
    quotaOrigin: rate?.origin || "session-log",
    costAvailable: periodEquivalent.pricedEvents > 0,
    dedupe: codexDedupe,
  };
}

// Plan usage comes from the desktop app's local samples; it is account-wide
// and so also includes Cowork, claude.ai and other devices.
function claudeQuotaSnapshot(history, now) {
  const plan = claudeQuota.readPlanUsage();
  const statusline = readStatusline(undefined, now);
  const observations = [...plan.samples, ...statusline.samples].sort((a, b) => a.timestamp - b.timestamp);
  if (observations.length) {
    history.db.exec("BEGIN");
    try {
      for (const sample of claudeQuota.toQuotaSamples(observations)) history.saveQuotaSample(sample);
      history.db.exec("COMMIT");
    } catch (error) { history.db.exec("ROLLBACK"); throw error; }
  }
  const since = now - 35 * DAY_MS;
  const samples = claudeQuota.fromQuotaSamples(history.getQuotaSamples({ copy: false, source: "claude", start: since, end: now + 1 }));
  const events = history.getEvents({ copy: false, sources: "claude", start: since, end: now + 60_000 });
  const quota = claudeQuota.buildClaudeQuota({ samples, events, now,
    speedUsage: (start, end) => speedUsageSummary(events.filter((event) => event.timestamp >= start && event.timestamp <= end), { quota: true }) });
  return quota ? { ...quota, file: plan.file, statuslineFile: statusline.file, readError: plan.error || statusline.error }
    : { windows: [], file: plan.file, statuslineFile: statusline.file, readError: plan.error || statusline.error };
}

// Usage and list-price cost come from local transcripts, as in ccusage.
function buildClaudeSnapshot(now = Date.now(), pricingSnapshot = null) {
  const history = getHistory();
  const scan = scanClaudeUsage(history);
  history.upsertEvents(scan.events.map((event) => {
    const existing = history.getEvent(event.source, event.eventKey);
    const priced = priceEvent(event, history.pricingSnapshot(existing?.pricingSnapshotId) || pricingSnapshot);
    if (event.timestamp < (pricingSnapshot?.fetchedAt || now) - 5 * 60_000
      && priced.pricingStatus?.startsWith("official")) priced.pricingStatus = `first-import-${priced.pricingStatus}`;
    return { ...event, ...priced };
  }));
  const trendEvents = history.getEvents({ copy: false, sources: "claude", start: startOfLocalDay(now - 29 * DAY_MS), end: now + 60_000 });
  const since = (start) => trendEvents.filter((event) => event.timestamp >= start);
  const windows = {
    today: since(startOfLocalDay(now)),
    h5: since(now - 5 * 3_600_000),
    d7: since(now - 7 * DAY_MS),
    d30: trendEvents,
  };
  return {
    available: scan.available,
    fetchedAt: now,
    planName: "Claude Code",
    roots: scan.roots,
    files: scan.files,
    scanErrors: scan.scanErrors,
    periodLabel: "最近 30 天",
    tokens: Object.fromEntries(Object.entries(windows).map(([key, events]) => [key, sumEventTokens(events)])),
    costs: Object.fromEntries(Object.entries(windows).map(([key, events]) => [key, costSummary(events)])),
    requests: Object.fromEntries(Object.entries(windows).map(([key, events]) => [key, eventCount(events)])),
    speedUsage: speedUsageSummary(trendEvents),
    modelBreakdowns: buildModelBreakdowns(trendEvents),
    trends: trendBundle(trendEvents, now),
    lastEvent: lastEventFromHistory(trendEvents),
    eventCount: eventCount(trendEvents),
    costAvailable: costSummary(trendEvents).pricedEvents > 0,
    quota: claudeQuotaSnapshot(history, now),
  };
}

async function buildDeepSeekSnapshot(now = Date.now(), { network = true } = {}) {
  const history = getHistory();
  const scan = scanDeepSeekUsage(history);
  let balance;
  try { balance = await fetchBalance(history, { now, cachedOnly: !network }); }
  catch {
    history.saveCache("deepseek-active-account", { accountKey: null });
    balance = { ok: false, cached: false, balances: [], error: "Harness 凭据无法读取，请检查本机配置" };
  }
  const historyImport = balance.accountKey ? history.loadCache(historyCacheKey(balance.accountKey))?.value : null;
  const {addHistoricalUsdPricing} = require('./deepseek-usd.cjs');
  const {updateNativeEstimate} = require('./deepseek-estimate.cjs');
  const existing = history.getEvents({copy:false,sources:'deepseek',end:now+1});
  const previous = new Map(existing.map(event=>[event.eventKey,event]));
  // Retry pending FX even if the unchanged session file is skipped by the scanner.
  const pending = existing.filter(event=>event.pool!=='deepseek-platform-daily'&&event.equivalentCostCents==null);
  const incoming = new Map([...pending,...uncoveredHarnessEvents(scan.events,historyImport)].map(event=>[event.eventKey,event]));
  const localEvents = [...incoming.values()].map(event=>updateNativeEstimate(event,previous.get(event.eventKey)));
  const priced = await addHistoricalUsdPricing(history,localEvents,{now,cachedOnly:!network});
  history.upsertEvents(priced.events);
  const events = history.getEvents({ copy: false, sources: "deepseek", start: startOfLocalDay(now - 29 * DAY_MS), end: now + 1 });
  const today = events.filter((event) => event.timestamp >= startOfLocalDay(now));
  return { ...scan, events: undefined, balance, historyImport, pricingErrors:priced.errors, planName: "DeepSeek Harness", fetchedAt: now,
    available: scan.files > 0 || balance.balances.length > 0 || history.stats().sources.deepseek?.count > 0,
    tokens: { today: sumEventTokens(today), month: sumEventTokens(events) },
    requests: { today: eventCount(today), month: eventCount(events) } };
}

async function buildDevinSnapshot(now = Date.now(), pricingSnapshot, history = getHistory(), { network = true } = {}) {
  const scan = scanIncrementalDevinUsage(history);
  const previous = new Map(scan.events.length ? history.getEvents({ copy: false, sources: "devin", end: now + 60000 }).map(e => [e.eventKey, e]) : []);
  history.upsertEvents(scan.events.map(event => {
    const existing = previous.get(event.eventKey);
    return { ...event, ...priceEvent(event, history.pricingSnapshot(existing?.pricingSnapshotId) || pricingSnapshot) };
  }));
  const subscription = await fetchSubscription(history, { now, cachedOnly: !network });
  const events = history.getEvents({ copy: false, sources: "devin", start: startOfLocalDay(now - 29 * DAY_MS), end: now + 60000 });
  const today = events.filter(e => e.timestamp >= startOfLocalDay(now));
  return { ...scan, events: undefined, subscription, quota: subscription.quota, planName: subscription.planName || "Devin",
    fetchedAt: now, available: scan.files > 0 || subscription.sampledAt != null || events.length > 0,
    tokens: { today: sumEventTokens(today), month: sumEventTokens(events) },
    costs: { today: costSummary(today), month: costSummary(events) },
    requests: { today: eventCount(today), month: eventCount(events) } };
}

async function buildKimiSnapshot(now = Date.now(), pricingSnapshot, history = getHistory(), { network = true } = {}) {
  const scan = await kimiUsage.scanIncrementalKimiUsage(history);
  const previous = new Map(scan.events.length ? history.getEvents({ copy: false, sources: "kimi", end: now + 60000 }).map(e => [e.eventKey, e]) : []);
  history.upsertEvents(scan.events.filter(event => !previous.has(event.eventKey) || previous.get(event.eventKey).timestamp <= event.timestamp).map(event => {
    const existing = previous.get(event.eventKey);
    return { ...event, ...priceEvent(event, history.pricingSnapshot(existing?.pricingSnapshotId) || pricingSnapshot) };
  }));
  const subscription = await kimiUsage.fetchSubscription(history, { now, cachedOnly: !network });
  const events = history.getEvents({ copy: false, sources: "kimi", start: startOfLocalDay(now - 29 * DAY_MS), end: now + 60000 });
  const today = events.filter(e => e.timestamp >= startOfLocalDay(now));
  return { ...scan, events: undefined, subscription, quota: subscription.quota, planName: subscription.planName || "Kimi Code",
    fetchedAt: now, available: scan.files > 0 || subscription.accountKey != null || events.length > 0,
    tokens: { today: sumEventTokens(today), month: sumEventTokens(events) },
    costs: { today: costSummary(today), month: costSummary(events) },
    requests: { today: eventCount(today), month: eventCount(events) } };
}

function sourceView(label, periodLabel, events, now, costAvailable = null) {
  const costs = costSummary(events);
  return {
    label,
    periodLabel,
    eventCount: eventCount(events),
    costAvailable: costAvailable == null ? costs.pricedEvents > 0 : costAvailable,
    costCoveragePercent: costs.coveragePercent,
    costs,
    modelBreakdowns: buildModelBreakdowns(events),
    trends: trendBundle(events, now),
  };
}

function buildModelUsage(events, rangeKey = "month1", now = Date.now()) {
  const key = Object.hasOwn(MODEL_RANGE_SPECS, rangeKey) ? rangeKey : "month1";
  const spec = MODEL_RANGE_SPECS[key];
  const start = spec.durationMs == null ? 0 : Math.max(0, now - spec.durationMs);
  const rowsInRange = (Array.isArray(events) ? events : []).filter((event) => {
    const timestamp = parseIsoOrMs(event.timestamp);
    return timestamp >= start && timestamp < now + 60_000;
  });
  const sourceUsage = (label, rows) => {
    const costs = costSummary(rows);
    return {
      label,
      periodLabel: spec.label,
      eventCount: eventCount(rows),
      costAvailable: costs.pricedEvents > 0,
      costCoveragePercent: costs.coveragePercent,
      modelBreakdowns: buildModelBreakdowns(rows),
    };
  };
  const cursorEvents = rowsInRange.filter((event) => event.source === "cursor");
  const codexEvents = rowsInRange.filter((event) => event.source === "codex");
  const claudeEvents = rowsInRange.filter((event) => event.source === "claude");
  return {
    key,
    label: spec.label,
    start,
    end: now,
    sources: {
      all: sourceUsage("全部", rowsInRange),
      cursor: sourceUsage("Cursor", cursorEvents),
      codex: sourceUsage("Codex", codexEvents),
      claude: sourceUsage("Claude Code", claudeEvents),
      deepseek: sourceUsage("DeepSeek Harness", rowsInRange.filter((event) => event.source === "deepseek")),
      devin: sourceUsage("Devin", rowsInRange.filter((event) => event.source === "devin")),
      kimi: sourceUsage("Kimi Code", rowsInRange.filter((event) => event.source === "kimi")),
    },
  };
}

function getModelUsage(rangeKey = "month1", now = Date.now()) {
  const key = Object.hasOwn(MODEL_RANGE_SPECS, rangeKey) ? rangeKey : "month1";
  const spec = MODEL_RANGE_SPECS[key];
  const start = spec.durationMs == null ? 0 : Math.max(0, now - spec.durationMs);
  const events = getHistory().getEvents({ copy: false, start, end: now + 60_000 });
  return buildModelUsage(events, key, now);
}

function getTrendUsage(payload, now = Date.now(), history = getHistory()) {
  const range = TrendRange.spec(payload, now);
  const events = history.getEvents({ copy: false, start: range.start, end: range.end });
  const sourceUsage = (label, rows) => {
    const costs = costSummary(rows);
    return { label, costAvailable: costs.pricedEvents > 0, costCoveragePercent: costs.coveragePercent,
      trends: { custom: buildTrendSeries(rows, payload, now) } };
  };
  return { range, sources: {
    all: sourceUsage("全部", events),
    cursor: sourceUsage("Cursor", events.filter((event) => event.source === "cursor")),
    codex: sourceUsage("Codex", events.filter((event) => event.source === "codex")),
    claude: sourceUsage("Claude Code", events.filter((event) => event.source === "claude")),
    deepseek: sourceUsage("DeepSeek Harness", events.filter((event) => event.source === "deepseek")),
    devin: sourceUsage("Devin", events.filter((event) => event.source === "devin")),
    kimi: sourceUsage("Kimi Code", events.filter((event) => event.source === "kimi")),
  } };
}

const sourceSnapshots = new (require("./source-snapshot-cache.cjs").SourceSnapshotCache)();
let sourceCursorAccount = null;
let sourceAccountContext;

async function fetchSnapshot({ forcePricing = false, sources = null, network = true } = {}) {
  if (network) await getVerification().tick();
  const now = Date.now();
  const history = getHistory();
  const cursorAccount = currentCursorAccountKey();
  const accountContext = require('./snapshot-cache.cjs').accountContext(cursorAccount);
  if (accountContext !== sourceAccountContext || accountContext == null) {
    // Partial file-watcher refreshes must not reuse a different account's
    // wallet/subscription result from another source's in-memory cache.
    sourceSnapshots.results.clear();
    sourceAccountContext = accountContext;
  }
  if (cursorAccount !== sourceCursorAccount) {
    sourceSnapshots.results.delete("cursor");
    sourceCursorAccount = cursorAccount;
  }
  history.saveCache("cursor-active-account", { accountKey: cursorAccount });
  const pricingResult = await refreshPricing(history, { force: forcePricing, now, cachedOnly: !network });
  const pricingSnapshot = pricingResult.snapshot;
  const [cursorResult, codexResult, claudeResult, deepseekResult, devinResult, kimiResult] = await sourceSnapshots.collect({
    cursor: () => {
      if (!network) throw new Error('等待后台联网同步');
      return fetchCursorSnapshot(pricingSnapshot);
    },
    codex: () => buildCodexSnapshot(now, pricingSnapshot),
    claude: () => buildClaudeSnapshot(now, pricingSnapshot),
    // Finish the synchronous local scans before starting the timed balance request.
    // Otherwise a large transcript import can consume its entire network timeout.
    deepseek: () => buildDeepSeekSnapshot(now, { network }),
    devin: () => buildDevinSnapshot(now, pricingSnapshot, history, { network }),
    kimi: () => buildKimiSnapshot(now, pricingSnapshot, history, { network }),
  }, { sources: forcePricing ? null : sources, pricingKey: JSON.stringify([pricingSnapshot?.id, pricingSnapshot?.fetchedAt, pricingSnapshot?.status]) });

  // Each builder has already committed its events. Failed/partial scans keep
  // the previous durable cursor so a restart can retry without losing history.
  for (const [source, result, commit] of [['codex', codexResult, commitCodexScan], ['claude', claudeResult, commitClaudeScan],
    ['deepseek', deepseekResult, commitDeepSeekScan], ['devin', devinResult, commitDevinScan], ['kimi', kimiResult, kimiUsage.commitKimiScan]]) {
    if (result.status === 'fulfilled' && !result.value.scanErrors?.length) {
      try { commit(history); } catch { /* A cache write must not discard usable data. */ }
    }
    if (result.status === 'rejected') require('./scan-checkpoint.cjs').rollback(history, source);
  }

  const cacheBreakdownEvents = history.getEventsNeedingCacheBreakdown();
  if (cacheBreakdownEvents.length) {
    const repriced = cacheBreakdownEvents.flatMap((event) => {
      const eventPricing = history.pricingSnapshot(event.pricingSnapshotId);
      if (!eventPricing) return [];
      return [{
        ...event,
        ...priceEvent(event, eventPricing, { authoritativeTotalCents: event.equivalentCostCents }),
      }];
    });
    if (repriced.length) history.upsertEvents(repriced);
  }

  const unpriced = history.getUnpricedEvents();
  if (unpriced.length) {
    history.upsertEvents(unpriced.map((event) => ({
      ...event,
      ...(() => {
        const eventPricing = history.pricingSnapshot(event.pricingSnapshotId) || pricingSnapshot;
        const priced = priceEvent(event, eventPricing, {
          authoritativeTotalCents: event.source === "cursor" && !event.eventKey.startsWith("cursor:v3:") ? event.costCents : null,
          authoritativeSource: "charged-total",
          fallbackSnapshot: pricingSnapshot,
        });
        if (priced.pricingStatus !== "unavailable") priced.pricingStatus = `first-import-${priced.pricingStatus}`;
        return priced;
      })(),
    })));
    history.unifyCodexDollarEquivalent();
  }

  let cursor = null;
  let cursorCached = false;
  let cursorError = null;
  if (cursorResult.status === "fulfilled") {
    cursor = cursorResult.value;
    if (cursor.accountKey === cursorAccount) history.saveCache(`cursor-snapshot:${cursorAccount}`, cursor);
    else cursor = null;
  } else {
    cursorError = cursorResult.reason?.message || String(cursorResult.reason);
    const cached = cursorSubscription.cachedSnapshot(history, cursorAccount);
    if (cached) {
      cursor = cached.value;
      cursorCached = true;
    }
  }

  let codex = null;
  let codexError = null;
  if (codexResult.status === "fulfilled") codex = codexResult.value;
  else codexError = codexResult.reason?.message || String(codexResult.reason);

  let claude = null;
  let claudeError = null;
  if (claudeResult.status === "fulfilled") claude = claudeResult.value.files > 0 || claudeResult.value.quota ? claudeResult.value : null;
  else claudeError = claudeResult.reason?.message || String(claudeResult.reason);

  const deepseek = deepseekResult.status === "fulfilled" && deepseekResult.value.available ? deepseekResult.value : null;
  const deepseekError = deepseekResult.status === "fulfilled"
    ? deepseekResult.value.scanErrors[0] || deepseekResult.value.balance.error : "Harness 数据读取失败";
  const devin = devinResult.status === "fulfilled" && devinResult.value.available ? devinResult.value : null;
  const devinError = devinResult.status === "fulfilled" ? devinResult.value.scanErrors[0] || devinResult.value.subscription.error : "Devin 数据读取失败";
  const kimi = kimiResult.status === "fulfilled" && kimiResult.value.available ? kimiResult.value : null;
  const kimiError = kimiResult.status === "fulfilled" ? kimiResult.value.scanErrors[0] || kimiResult.value.subscription.error : "Kimi Code 数据读取失败";
  if (!cursor && !codex && !claude && !deepseek && !devin && !kimi) throw new Error(cursorError || codexError || claudeError || deepseekError || devinError || kimiError || "未找到可用的用量数据");

  if (codex) {
    const start = monthBounds(now).startAt - WEEK_MS;
    codex.monthlyQuota = buildCodexMonthly({
      capacitiesByPlan: { plus: 10000, prolite: 50000, pro: 200000, pro5x:50000, pro20x:200000 },
      dollarBased: true,
      windows: codex.quota?.windows,
      shortLimit: codex.quota?.shortLimit,
      samples: history.getQuotaSamples({ copy: false, source: "codex", start, end: now + 1 }),
      events: history.getQuotaConsumption({ source: "codex", start, end: now + 1 }),
      now,
    });
  }

  const trendStart = startOfLocalDay(now - 29 * DAY_MS);
  const cursorTrendEvents = history.getEvents({ copy: false, sources: "cursor", start: trendStart, end: now + 60_000 });
  cursor = withCursorHistoryTotals(cursor, cursorTrendEvents, now);
  const codexTrendEvents = history.getEvents({ copy: false, sources: "codex", start: trendStart, end: now + 60_000 });
  const claudeTrendEvents = history.getEvents({ copy: false, sources: "claude", start: trendStart, end: now + 60_000 });
  const deepseekTrendEvents = history.getEvents({ copy: false, sources: "deepseek", start: trendStart, end: now + 60_000 });
  const devinTrendEvents = history.getEvents({ copy: false, sources: "devin", start: trendStart, end: now + 60000 });
  const kimiTrendEvents = history.getEvents({ copy: false, sources: "kimi", start: trendStart, end: now + 60000 });
  if (kimi) {
    // The unpriced-event pass may have filled a newly supported model after
    // collection. Overview and charts must use the same final history rows.
    const today = kimiTrendEvents.filter(event => event.timestamp >= startOfLocalDay(now));
    kimi.costs = { today: costSummary(today), month: costSummary(kimiTrendEvents) };
  }
  const combinedEvents = [...cursorTrendEvents, ...codexTrendEvents, ...claudeTrendEvents, ...deepseekTrendEvents, ...devinTrendEvents, ...kimiTrendEvents].sort((a, b) => a.timestamp - b.timestamp);
  const combinedToday = combinedEvents.filter((event) => event.timestamp >= startOfLocalDay(now));
  const combinedHour = combinedEvents.filter((event) => event.timestamp >= now - 60 * 60_000);
  const combinedFiveMinutes = combinedEvents.filter((event) => event.timestamp >= now - 5 * 60_000);
  const codexTrendCosts = costSummary(codexTrendEvents);

  const cursorView = cursor ? {
    label: "Cursor",
    periodLabel: "最近 30 天 · 所有已采集 Cursor 账号",
    eventCount: cursor.eventCount,
    costAvailable: true,
    costCoveragePercent: cursor.costs?.all30Equivalent?.coveragePercent ?? 100,
    modelBreakdowns: cursor.modelBreakdowns,
    trends: cursor.trends,
  } : sourceView("Cursor", "最近 30 天", cursorTrendEvents, now, true);
  const codexView = codex ? {
    label: "Codex",
    periodLabel: codex.periodLabel,
    eventCount: codex.eventCount,
    costAvailable: codexTrendCosts.pricedEvents > 0,
    costCoveragePercent: codexTrendCosts.coveragePercent,
    modelBreakdowns: codex.modelBreakdowns,
    trends: codex.trends,
  } : sourceView("Codex", "最近 30 天", codexTrendEvents, now);

  const base = cursor || {
    fetchedAt: now,
    email: null,
    planName: codex?.planName || claude?.planName || deepseek?.planName || devin?.planName || kimi?.planName || "本机用量",
    billingCycleStart: null,
    billingCycleEnd: null,
    daysLeft: null,
    cursorModels: null,
    otherModels: null,
    onDemand: { enabled: false },
    tokens: { cycle: decorateTokens(emptyTokens()), today: decorateTokens(emptyTokens()), h1: decorateTokens(emptyTokens()), m5: decorateTokens(emptyTokens()) },
    costs: { cycleCents: 0, todayCents: 0, cycleEquivalent: costSummary([]), todayEquivalent: costSummary([]) },
    modelBreakdowns: { coarse: [], speed: [], exact: [] },
    trends: trendBundle([], now),
    lastEvent: null,
    eventCount: 0,
  };

  const result = {
    ...base,
    fetchedAt: now,
    codex,
    claude,
    deepseek,
    devin,
    kimi,
    verification: getVerification().status(),
    modelUsage: getModelUsage(loadSettings().modelRange, now),
    localOnly: !network,
    combined: {
      tokens: {
        today: sumEventTokens(combinedToday),
        h1: sumEventTokens(combinedHour),
        m5: sumEventTokens(combinedFiveMinutes),
        month: sumEventTokens(combinedEvents),
      },
      lastEvent: lastEventFromHistory(combinedEvents),
      eventCount: eventCount(combinedEvents),
      costs: costSummary(combinedEvents),
    },
    sources: {
      all: sourceView("全部", "最近 30 天", combinedEvents, now),
      cursor: cursorView,
      codex: codexView,
      claude: sourceView("Claude Code", "最近 30 天", claudeTrendEvents, now),
      deepseek: sourceView("DeepSeek Harness", "最近 30 天", deepseekTrendEvents, now),
      devin: sourceView("Devin", "最近 30 天", devinTrendEvents, now),
      kimi: sourceView("Kimi Code", "最近 30 天", kimiTrendEvents, now),
    },
    persistence: history.stats(),
    sourceStatus: {
      cursor: { ok: network ? cursorResult.status === "fulfilled" : Boolean(cursor), cached: cursorCached,
        pending: !network, error: !network && cursor ? null : cursorError },
      codex: { ok: codexResult.status === "fulfilled", cached: false, error: codexError },
      claude: { ok: Boolean(claude), cached: false, error: claudeError || (claude ? null : "未找到 Claude Code 本机会话") },
      deepseek: { ok: Boolean(deepseek) && !deepseekError, cached: Boolean(deepseek?.balance.cached), error: deepseekError },
      kimi: { ok: Boolean(kimi) && !kimiError, cached: Boolean(kimi?.subscription.cached), error: kimiError },
      devin: { ok: Boolean(devin) && !devinError, cached: Boolean(devin?.subscription.cached), error: devinError },
    },
    pricing: {
      id: pricingSnapshot?.id || null,
      fetchedAt: pricingSnapshot?.fetchedAt || null,
      status: pricingSnapshot?.status || "built-in",
      note: pricingSnapshot?.note || null,
      refreshErrors: pricingResult.errors || [],
      sourceUrls: pricingSnapshot?.sourceUrls || [],
      nextCheckAt: pricingResult.nextCheckAt || null,
      updated: pricingResult.updated,
    },
  };
  require('./snapshot-cache.cjs').expireLive(result, now);
  result.quotaInsights = buildQuotaInsights(result, now);
  result.quotaTimeline = getQuotaTimeline({
    pool: loadSettings().quotaLevelPool,
    range: loadSettings().balanceRange,
    now,
    live: livePointsFromSnapshot(result, now),
  });
  return result;
}

function getQuotaTimeline({ pool, cycleKey, range = loadSettings().balanceRange, now = Date.now(), live = [] } = {}) {
  const history = getHistory();
  const kimiAccount = history.loadCache("kimi-active-account")?.value.accountKey;
  const devinAccount = history.loadCache("devin-active-account")?.value.accountKey;
  const cursorAccount = currentCursorAccountKey();
  const currentAccountSample = sample => sample.source === "cursor" ? Boolean(cursorAccount && sample.pool?.endsWith(`:${cursorAccount}`))
    : sample.source === "kimi" ? Boolean(kimiAccount && sample.pool?.endsWith(`:${kimiAccount}`))
    : sample.source !== "devin" || Boolean(devinAccount && sample.pool?.endsWith(`:${devinAccount}`));
  const samples = claudeQuota.annotateQuotaSamples(history.getQuotaSamples({ copy: false }).filter(currentAccountSample),
    history.getEvents({ copy: false, sources: "claude", start: now - 35 * DAY_MS, end: now + 60_000 }));
  const quota = buildQuotaTimeline(samples, { pool, cycleKey, now, live: live.filter(currentAccountSample) });
  const accountKey = history.loadCache("deepseek-active-account")?.value.accountKey;
  const balancePools = ["CNY", "USD"].map((currency) => {
    const exists = accountKey && history.db.prepare("SELECT 1 FROM balance_samples WHERE source = 'deepseek' AND account_key = ? AND currency = ? AND timestamp <= ? LIMIT 1").get(accountKey, currency, now);
    return { id: `deepseek-balance-${currency}`, label: `DeepSeek ${currency} 余额`, source: "deepseek", hasData: Boolean(exists) };
  });
  const pools = [...quota.pools, ...balancePools];
  if (String(pool).startsWith("deepseek-balance-")) {
    const currency = pool.endsWith("USD") ? "USD" : "CNY";
    return { ...buildBalanceTimeline(history.getBalanceSamples({ accountKey, currency, end: now + 1 }),
      { currency, range, cycleKey, now }), pool: `deepseek-balance-${currency}`, pools };
  }
  return { ...quota, pools };
}

function queryUsageEvents({ source = "all", query = "", offset = 0, limit = 40 } = {}) {
  const sources = source && source !== "all" ? source : undefined;
  return getHistory().queryEvents({ sources, query, offset, limit });
}

function getPricingCatalog({ snapshotId = null, source = "all" } = {}) {
  const history = getHistory();
  const snapshots = history.listPricingSnapshots(36);
  const selected = snapshotId == null
    ? mergeFallbackCatalog(history.latestPricingSnapshot())
    : history.pricingSnapshot(snapshotId);
  const current = codexAccounting.catalog(selected || mergeFallbackCatalog(history.latestPricingSnapshot()));
  return {
    snapshots,
    selectedId: current?.id ?? null,
    snapshot: current ? summarizePricingSnapshot(current) : null,
    rows: current ? flattenPricingSnapshot(current, { source }) : [],
  };
}

module.exports = {
  APP_DIR,
  loadSettings,
  saveSettings,
  fetchSnapshot,
  buildClaudeSnapshot,
  buildDevinSnapshot,
  resolveAuth,
  fetchCursorSnapshot,
  currentCursorAccountKey,
  withCursorHistoryTotals,
  cursorFetch,
  cursorEventToHistory,
  normalizeModelDescriptor,
  buildModelBreakdowns,
  buildTrendSeries,
  costSummary,
  quotaCostSummary,
  speedUsageSummary,
  buildModelUsage,
  getModelUsage,
  getTrendUsage,
  getQuotaTimeline,
  queryUsageEvents,
  getPricingCatalog,
  collapseCursorSnapshots,
  currentCodexRateWindow,
  inferPoolQuota,
  cursorModelQuota,
  isCursorModel,
  pickUsagePercent,
};

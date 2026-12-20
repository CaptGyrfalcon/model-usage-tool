const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

function runtime() {
  const elements = new Map();
  const callbacks = {};
  const frames = new Map();
  const queries = [];
  let frameId = 0;
  const element = () => ({ listeners: {}, dataset: {}, addEventListener(name, callback) { this.listeners[name] = callback; }, querySelectorAll: () => [], querySelector: () => null,
    classList: { toggle() {}, contains: () => true, add() {}, remove() {} },
    style: { setProperty() {} }, setAttribute() {}, getClientRects: () => [],
  });
  const document = { hidden: false, body: element(), documentElement: element(),
    querySelectorAll: () => [], getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
    addEventListener(name, callback) { callbacks[name] = callback; },
  };
  const pending = () => new Promise(() => {});
  const widget = { getSettings: pending, getSnapshot: pending, getWindowState: pending,
    onSnapshot(callback) { callbacks.snapshot = callback; }, onSettings() {}, onWindowState() {}, onWindowMotion() {},
    queryUsageEvents() { queries.push("events"); return pending(); },
  };
  const context = vm.createContext({ document, console, setTimeout, clearTimeout, setInterval() {},
    requestAnimationFrame(callback) { const id = ++frameId; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    ResizeObserver: class { observe() {} },
    window: { widget, addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
      TrendRange: require("../src/renderer/trend-range.js"),
      ModelDisplay: require("../src/renderer/model-display.js"),
      OfficialQuota: require("../src/renderer/official-quota.js"),
      ReceiptModel: require("../src/renderer/receipt-model.js"),
      UsageCharts: require("../src/renderer/usage-charts.js"), WidgetMotion: require("../src/renderer/motion.js"), FullscreenMorph: require("../src/renderer/fullscreen-morph.js"), LiquidPool: require("../src/renderer/liquid-pool.js") },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../src/renderer/app.js"), "utf8"), context);
  return { context, callbacks, frames, document, queries, run: (code) => vm.runInContext(code, context) };
}

test("titlebar includes Devin and Kimi plans, unknown fallbacks and a privacy-safe full tooltip", () => {
  const app = runtime();
  app.run(`renderPlanHeader({ email: 'synthetic@example.invalid', cursorModels: {}, planName: 'Pro',
    codex: {planName: 'Plus'}, claude: {}, deepseek: {}, devin: {planName: 'Pro'}, kimi: {planName: 'Kimi Code（套餐未知）'} });`);
  const line = app.document.getElementById('planLine');
  assert.equal(app.document.getElementById('planBadge').textContent, '6 源');
  assert.equal(line.textContent, 'synthetic@example.invalid · Cursor Pro · Codex Plus · Claude Code · DeepSeek Harness · Devin Pro · Kimi Code（套餐未知）');
  assert.equal(line.title, line.textContent);
  app.run(`settings.privacyMode=true;renderPlanHeader({email:'synthetic@example.invalid',devin:{},kimi:{planName:'Plus'}});`);
  assert.equal(line.textContent, '**** · Devin （套餐未知） · Kimi Code Plus');
  assert.equal(line.title, line.textContent);
  assert.doesNotMatch(line.title, /synthetic|undefined|null/);
  app.run(`renderPlanHeader({devin:{planName:'Devin Pro'}});`);
  assert.equal(line.textContent, 'Devin Pro');
  assert.equal(app.document.getElementById('planBadge').textContent, 'Devin');
  app.run(`renderPlanHeader({kimi:{}});`);
  assert.equal(line.textContent, 'Kimi Code （套餐未知）');
  assert.equal(app.document.getElementById('planBadge').textContent, 'Kimi Code');
  app.run(`snapshot.data=null;renderStatus();`);
  assert.equal(line.title, '');
});

test("model trend mode renders matching bars, legend and tooltip and persists exclusive selection", () => {
  const app = runtime();
  const saved = [];
  app.context.window.widget.saveSettings = (partial) => saved.push(partial);
  app.run('settings.trendBreakdown = true; settings.trendSpeedBreakdown = true;');
  app.document.getElementById("modelBreakdownBtn").listeners.click();
  assert.equal(saved.at(-1).trendModelBreakdown, true);
  assert.equal(saved.at(-1).trendBreakdown, false);
  assert.equal(saved.at(-1).trendSpeedBreakdown, false);
  app.run(`renderTrends({ sources: { all: { costAvailable: true, trends: { day: [
    { total: 40, count: 2, shortLabel: '12', models: { 'gpt-5.6-sol': {total: 30}, 'grok-4.6': {total: 10} } }
  ] } } } }); fillChartTooltip(0);`);
  assert.match(app.document.getElementById("trendChart").innerHTML, /chart-segment model/);
  assert.match(app.document.getElementById("legendItems").innerHTML, /GPT 5.6 Sol/);
  const tooltip = app.document.getElementById("chartTooltipRows").innerHTML;
  assert.match(tooltip, /75%/);
  assert.match(tooltip, /25%/);
  assert.doesNotMatch(tooltip, /Fast/);
  app.document.getElementById("speedBreakdownBtn").listeners.click();
  assert.equal(saved.at(-1).trendModelBreakdown, false);
  assert.equal(saved.at(-1).trendSpeedBreakdown, true);
});

test("custom trend requests ignore stale responses and allow retry after errors", async () => {
  const app = runtime();
  const pending = [];
  app.context.window.widget.getTrendUsage = (payload) => new Promise((resolve, reject) => pending.push({payload, resolve, reject}));
  app.run('settings.trendCustomCount=1; settings.trendCustomUnit="hour";');
  const first = app.run('loadCustomTrends()');
  app.run('settings.trendCustomCount=2;');
  const second = app.run('loadCustomTrends()');
  pending[1].resolve({ marker: "new" });
  await second;
  pending[0].resolve({ marker: "old" });
  await first;
  assert.equal(app.run('customTrendUsage.marker'), "new");
  const failed = app.run('loadCustomTrends()');
  pending[2].reject(new Error("读取失败"));
  await failed;
  assert.equal(app.run('customTrendLoading'), false);
  assert.equal(app.run('customTrendError'), "读取失败");
  const retry = app.run('loadCustomTrends()');
  pending[3].resolve({ marker: "retried" });
  await retry;
  assert.equal(app.run('customTrendUsage.marker'), "retried");
  assert.equal(app.run('customTrendError'), "");
});

test("custom trend refresh preserves pixel scroll through loading, failure and retry", async () => {
  const app = runtime();
  const chart = app.document.getElementById("trendChart");
  let html = "", left = 0, maxLeft = 0;
  Object.defineProperties(chart, {
    innerHTML: { get: () => html, set(value) {
      html = value;
      maxLeft = Math.max(0, Number(value.match(/<svg[^>]* width="(\d+)"/)?.[1] || 400) - 400);
      left = Math.min(left, maxLeft);
    } },
    scrollLeft: { get: () => left, set(value) { left = Math.max(0, Math.min(value, maxLeft)); } },
  });
  chart.querySelector = () => html.includes('class="bar-chart') ? { classList: { remove() {} } } : null;
  const data = (length) => ({ range: { label: "近 10 天" }, sources: { all: {
    trends: { custom: Array.from({ length }, (_, i) => ({ total: i, shortLabel: String(i) })) },
  } } });
  const pending = [];
  app.context.window.widget.getTrendUsage = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
  app.run('settings.trendRange="custom"; settings.trendCustomCount=10; snapshot.data={};');
  const initial = app.run('loadCustomTrends()');
  pending.shift().resolve(data(240));
  await initial;
  chart.scrollLeft = 713.5;
  for (const outcome of [data(300), new Error("offline"), data(240)]) {
    // Snapshot refresh invalidates the query before the scheduled render.
    app.run('customTrendKey=null; renderTrends(snapshot.data); renderTrends(snapshot.data);');
    assert.equal(chart.scrollLeft, 0); // Placeholder cannot physically scroll.
    const request = pending.shift();
    if (outcome instanceof Error) request.reject(outcome);
    else request.resolve(outcome);
    await new Promise(setImmediate);
    assert.equal(chart.scrollLeft, outcome instanceof Error ? 0 : 713.5);
  }
  chart.scrollLeft = 500;
  app.run('renderTrends(snapshot.data);');
  assert.equal(chart.scrollLeft, 500);
  app.run('settings.trendCustomCount=20; renderTrends(snapshot.data);');
  pending.shift().resolve(data(480));
  await new Promise(setImmediate);
  assert.equal(chart.scrollLeft, 0);
});

test("custom trend form saves its range and rejects invalid N without querying", async () => {
  const app = runtime();
  const saved = [];
  const queries = [];
  app.context.window.widget.saveSettings = (value) => saved.push(value);
  app.context.window.widget.getTrendUsage = async (payload) => { queries.push(payload); return {}; };
  const submit = app.document.getElementById("trendCustomForm").listeners.submit;
  app.document.getElementById("trendCustomCount").value = "0";
  app.document.getElementById("trendCustomUnit").value = "year";
  submit({preventDefault() {}});
  assert.equal(queries.length, 0);
  assert.match(app.document.getElementById("trendCustomHint").textContent, /1–100/);
  app.document.getElementById("trendCustomCount").value = "3";
  submit({preventDefault() {}});
  assert.equal(saved[0].trendRange, "custom");
  assert.equal(saved[0].trendCustomCount, 3);
  assert.equal(queries[0].unit, "year");
  await Promise.resolve();
});

test("titlebar double-click toggles fullscreen both ways but ignores window controls", () => {
  const app = runtime();
  app.run('setFullscreen = () => { windowState.fullscreen = !windowState.fullscreen; };');
  const doubleClick = app.document.getElementById("titlebar").listeners.dblclick;
  const event = { button: 0, target: { closest: () => null }, preventDefault() {} };
  doubleClick(event);
  assert.equal(app.run("windowState.fullscreen"), true);
  doubleClick(event);
  assert.equal(app.run("windowState.fullscreen"), false);
  doubleClick({ ...event, target: { closest: () => ({}) } });
  assert.equal(app.run("windowState.fullscreen"), false);
  doubleClick({ ...event, button: 2 });
  assert.equal(app.run("windowState.fullscreen"), false);
});

test("titlebar dragging uses pointer capture and is disabled in fullscreen", () => {
  const app = runtime();
  const phases = [];
  app.context.window.widget.titlebarDrag = (phase) => phases.push(phase);
  const titlebar = app.document.getElementById("titlebar");
  let captured = null;
  titlebar.setPointerCapture = (id) => { captured = id; };
  titlebar.hasPointerCapture = (id) => captured === id;
  titlebar.releasePointerCapture = () => { captured = null; };
  const event = { button: 0, pointerId: 1, target: { closest: () => null } };
  titlebar.listeners.pointerdown(event);
  titlebar.listeners.pointermove(event);
  titlebar.listeners.pointerup(event);
  titlebar.listeners.pointermove(event);
  assert.deepEqual(phases, ["start", "move", "end"]);
  assert.equal(captured, null);
  app.run("windowState.fullscreen = true;");
  titlebar.listeners.pointerdown(event);
  titlebar.listeners.pointermove(event);
  assert.deepEqual(phases, ["start", "move", "end"]);
  app.run("windowState.fullscreen = false;");
  titlebar.listeners.pointerdown({ ...event, target: { closest: () => ({}) } });
  assert.deepEqual(phases, ["start", "move", "end"]);
});

test("renderer cancels its scheduled liquid frame when the window is hidden", () => {
  const app = runtime();
  app.run('settings.orbMode = true; settings.orbDisplayMode = "pool"; ensureLiquidAnimation([{id:"test",remaining:40}]);');
  assert.equal(app.frames.size, 1);
  app.document.hidden = true;
  app.callbacks.visibilitychange();
  assert.equal(app.frames.size, 0);
  app.run('ensureLiquidAnimation([{id:"test",remaining:20}]);');
  assert.equal(app.frames.size, 0);
});

test("renderer reduced motion immediately shows exact levels with no animation frame", () => {
  const app = runtime();
  app.run('settings.motionPreference="reduce"; ensureLiquidAnimation([{id:"test",remaining:40,weeklyRemaining:0}]);');
  assert.equal(app.frames.size, 0);
  assert.equal(app.run('liquidState.levels.get("test").level'), 40);
  assert.equal(app.run('liquidState.levels.get("test").weeklyLevel'), 0);
});

test("loading notifications update status without rerendering or querying event history", () => {
  const app = runtime();
  app.run('settings.activeTab="events";');
  app.callbacks.snapshot({ loading: true, data: { fetchedAt: Date.now() } });
  assert.equal(app.queries.length, 0);
  assert.equal(app.frames.size, 0);
});

test('cached startup data renders while background networking remains busy', () => {
  const app = runtime();
  app.run('settings.activeTab="overview";');
  app.callbacks.snapshot({ ok: true, loading: false, refreshing: true, cached: true,
    data: { fetchedAt: Date.now() - 60000 } });
  assert.ok(app.frames.size > 0);
  app.run('renderStatus()');
  assert.equal(app.document.getElementById('bootstrapState').hidden, true);
  assert.match(app.document.getElementById('statusText').textContent, /本地缓存.*后台同步/);
  assert.match(app.document.getElementById('syncCountdown').textContent, /前/);
});

test("unknown quotas are omitted rather than displayed as a full remaining pool", () => {
  const app = runtime();
  assert.equal(app.run('quotaPools({cursorModels:{percentUsed:null},codex:{quota:{windows:[{usedPercent:null,percentRemaining:null}]}}}).length'), 0);
  assert.equal(app.run('quotaPools({cursorModels:{percentUsed:70,percentRemaining:null}})[0].remaining'), 30);
});

test("mini mode renders the overview while preserving the full window's selected tab", () => {
  const app = runtime();
  const result = app.run(`settings.compact = true; settings.activeTab = "models";
    let renderedView;
    renderOverview = () => { renderedView = "overview"; };
    renderModels = () => { renderedView = "models"; };
    renderActiveView({});
    ({ renderedView, selected: settings.activeTab });`);
  assert.equal(result.renderedView, "overview");
  assert.equal(result.selected, "models");
});

function overviewFixture(costAvailable = true) {
  const now = Date.now();
  return {
    planName: "Pro", billingCycleEnd: now + 86_400_000,
    tokens: { today: { total: 1_000 } },
    cursorModels: { percentUsed: 60, percentRemaining: 40, hint: "Grok", quotaEstimate: { usedCents: 100, inferredTotalCents: 250 }, apiEquivalent: {}, tokens: {} },
    otherModels: null,
    devin: { planName: "Pro", tokens: { today: {} }, subscription: {}, quota: { windows: [
      { name: "每日", windowMinutes: 1440, usedPercent: 10, percentRemaining: 90, expired: true },
      { name: "每周", windowMinutes: 10080, usedPercent: 20, percentRemaining: 80, resetsAt: now + 3_600_000 },
    ] } },
    combined: { tokens: { today: { total: 15 } } },
    sources: { all: { costAvailable, trends: { day: [
      { start: now - 7_200_000, end: now - 3_600_000, total: 10, pricedEquivalentCostCents: costAvailable ? 125 : null },
      { start: now - 3_600_000, end: now + 1, total: 5, pricedEquivalentCostCents: costAvailable ? 75 : null },
    ] } } },
  };
}

test("overview keeps unknown and expired quotas unknown and lists unconnected sources", () => {
  const app = runtime();
  app.run("renderVerification = () => {};");
  app.context.testData = overviewFixture();
  app.run("renderOverview(testData)");
  const html = app.document.getElementById("overviewRoot").innerHTML;
  assert.match(html, /id="cursorPool"/);
  assert.match(html, /id="devinPool"/);
  assert.match(html, /三方模型[\s\S]*?—[\s\S]*?暂不可用/);
  assert.match(html, /已重置 · 等待新采样/);
  // Only the two windows with a live percentage draw a ring value.
  assert.equal((html.match(/ov-ring-value/g) || []).length, 2);
  assert.match(html, /<b>—<\/b><small>今日 Token<\/small>/);
  assert.match(html, /未找到可读取的 Codex 本机会话/);
  assert.match(html, /未找到 DeepSeek Harness 数据/);
  assert.match(html, /今日 API 费用<\/span>\s*<b>\$2\.00<\/b>/);
  assert.doesNotMatch(html, /ov-heat/);
  app.context.testData = overviewFixture(false);
  app.run("renderOverview(testData)");
  assert.match(app.document.getElementById("overviewRoot").innerHTML, /今日 API 费用<\/span>\s*<b>—<\/b>/);
});

test("overview draws a Monday contribution grid for daily tokens and reads a hovered day", () => {
  const { build } = require("../src/renderer/activity-calendar.js");
  const now = new Date(2026, 9, 30, 15).getTime();
  const activity = build([
    { start: now, total: 1234, count: 2 },
    { start: new Date(2026, 9, 1, 12).getTime(), total: 8000, count: 4 },
  ], now);
  const app = runtime();
  app.run("renderVerification = () => {};");
  const data = overviewFixture();
  data.activity = activity;
  app.context.testData = data;
  app.run("renderOverview(testData)");
  const html = app.document.getElementById("overviewRoot").innerHTML;
  assert.equal((html.match(/ov-heat-cell/g) || []).length, 53 * 7);
  assert.match(html, /class="ov-heat-cell lv1 today"/);
  assert.match(html, /data-heat-date="10月30日 周五"/);
  assert.match(html, /data-heat-total="1\.2K"/);
  assert.match(html, /data-heat-count="2"/);
  assert.match(html, /data-heat-empty="1"/);
  assert.match(html, /data-heat-toggle="sort"/);
  assert.match(html, /data-heat-toggle="dollar"/);
  assert.doesNotMatch(html, /ov-heat-cell[^>]*\stitle=/);
  assert.match(html, />10月<\/span>/);
  assert.match(html, /<span>一<\/span><span><\/span><span>三<\/span>/);
  assert.doesNotMatch(html, /style=/);
  const future = activity.weeks.flatMap((week) => week.days).filter((day) => day.future).length;
  assert.equal((html.match(/ov-heat-cell pad/g) || []).length, future);
  const classes = new Set();
  const tooltip = app.document.getElementById("chartTooltip");
  tooltip.classList = { add(name) { classes.add(name); }, remove(name) { classes.delete(name); }, contains: (name) => classes.has(name), toggle() {} };
  tooltip.getBoundingClientRect = () => ({ width: 206, height: 72, left: 0, top: 0, right: 206, bottom: 72 });
  tooltip.setAttribute = (name, value) => { tooltip.attributes[name] = value; };
  tooltip.attributes = {};
  app.context.window.innerWidth = 800;
  app.context.window.innerHeight = 600;
  const hovered = new Set();
  const cell = {
    dataset: { heatDate: "10月30日 周五", heatTotal: "1.2K", heatCount: "2", heatEmpty: "0" },
    classList: { contains: () => false, add(name) { hovered.add(name); }, remove(name) { hovered.delete(name); } },
    closest: (selector) => (selector === ".ov-heat-cell" ? cell : null),
  };
  const root = app.document.getElementById("overviewRoot");
  root.listeners.pointermove({ target: cell, clientX: 40, clientY: 50 });
  assert.equal(app.document.getElementById("chartTooltipLabel").textContent, "10月30日 周五");
  assert.equal(app.document.getElementById("chartTooltipTotal").textContent, "1.2K");
  assert.match(app.document.getElementById("chartTooltipMeta").innerHTML, /2 次调用/);
  assert.match(app.document.getElementById("chartTooltipMeta").innerHTML, /包含缓存命中/);
  assert.equal(classes.has("visible"), true);
  assert.equal(tooltip.attributes["aria-hidden"], "false");
  assert.equal(tooltip.style.translate, "56.00px 66.00px");
  assert.equal(hovered.has("is-hovered"), true);
  app.context.heatCell = cell;
  app.run(`activityByDay.set("5", { models: [
    { source: "codex", model: "gpt-5.6-sol", total: 800, count: 2, quotaCents: 100, costCents: 200, unpriced: 0 },
    { source: "codex", model: "gpt-6-luna", total: 100, count: 1, quotaCents: 900, costCents: 300, unpriced: 0 },
  ] }); heatCell.dataset.heatDay = "5"; settings.heatModelSort = false; settings.heatDollar = false; fillActivityTooltip(heatCell);`);
  const tokenRows = app.document.getElementById("chartTooltipRows").innerHTML;
  assert.ok(tokenRows.indexOf("GPT 5.6 Sol") < tokenRows.indexOf("GPT 6 Luna"));
  app.run("settings.heatModelSort = true; fillActivityTooltip(heatCell);");
  const nameRows = app.document.getElementById("chartTooltipRows").innerHTML;
  assert.ok(nameRows.indexOf("GPT 6 Luna") < nameRows.indexOf("GPT 5.6 Sol"));
  app.run("settings.heatDollar = true; settings.heatModelSort = false; fillActivityTooltip(heatCell);");
  const dollarRows = app.document.getElementById("chartTooltipRows").innerHTML;
  assert.ok(dollarRows.indexOf("GPT 5.6 Sol") < dollarRows.indexOf("GPT 6 Luna"));
  assert.match(dollarRows, /\$2\.00/);
  assert.match(dollarRows, /\$3\.00/);
  assert.match(app.document.getElementById("chartTooltipMeta").innerHTML, /官方 API 价格/);
  assert.equal(app.document.getElementById("chartTooltipTotal").textContent, "$5.00");
  const summary = app.run("document.getElementById('overviewRoot').innerHTML.match(/ov-heat-detail[^>]*>([^<]+)/)[1]");
  root.listeners.pointerleave();
  assert.equal(classes.has("visible"), false);
  assert.equal(tooltip.attributes["aria-hidden"], "true");
  assert.equal(hovered.has("is-hovered"), false);
  assert.match(root.innerHTML, new RegExp(summary));
  const cells = Array.from({ length: 14 }, (_unused, index) => ({ index }));
  app.context.heatGrid = { children: cells, getBoundingClientRect: () => ({ left: 0, top: 0, width: 20, height: 14, right: 20, bottom: 14 }) };
  assert.equal(app.run("activityCellFromPoint(heatGrid, 15, 1).index"), 7);
  assert.equal(app.run("activityCellFromPoint(heatGrid, 3, 12).index"), 6);
});

test("overview card expansion survives the next refresh", () => {
  const app = runtime();
  app.run("renderVerification = () => {};");
  app.document.body.classList.contains = () => false;
  app.context.testData = overviewFixture();
  app.run("renderOverview(testData)");
  const attributes = {};
  const card = { classList: { toggle(name, on) { attributes[name] = on; } }, scrollIntoView() {} };
  const toggle = { dataset: { ovToggle: "devin" }, setAttribute(key, value) { attributes[key] = value; }, closest: () => card };
  const target = { closest: (selector) => (selector === "[data-ov-toggle]" ? toggle : null) };
  app.document.getElementById("overviewRoot").listeners.click({ target });
  assert.equal(attributes.open, true);
  assert.equal(attributes["aria-expanded"], "true");
  app.run("renderOverview(testData)");
  assert.match(app.document.getElementById("overviewRoot").innerHTML, /class="ov-source devin open"[\s\S]*?aria-expanded="true"/);
});

test("unified Cursor shows the ring percentage and keeps actual billing separate from quota", () => {
  const app = runtime();
  const data = overviewFixture();
  const resetsAt = Date.now() + 6 * 86400000;
  Object.assign(data, { subscriptionKind: "x-subscription", usageStatus: { available: true, ok: true }, costs: { cycleCents: 0 } });
  Object.assign(data.cursorModels, { startsAt: resetsAt - 7 * 86400000, resetsAt, windowMinutes: 10080,
    samplePool: "cursor-weekly:synthetic", quotaPool: "cursor-weekly", name: "X 共享周额度", officialPercentUsed: 2.5,
    quotaEstimate: { usedCents: 125, inferredTotalCents: 5000, packageTotalCents: 5000, packageTotalSource: "cursor-api" },
    equivalentQuota: {usedCents:500,inferredTotalCents:20000,inferredRemainingCents:19500,unknownFastCount:0} });
  app.context.testData = data;
  const html = app.run("overviewSourceHtml(overviewCursor(testData))");
  assert.match(html, /共享周额度[\s\S]*?97\.50%/);
  assert.match(html, /本周期实际计费[\s\S]*?\$0\.00/);
  assert.doesNotMatch(html, /反推|\$195\.00|\$200\.00/);
  assert.doesNotMatch(html, /三方模型[\s\S]*?ov-ring/);
  assert.equal((html.match(/ov-ring-value/g) || []).length, 1);
  assert.equal(app.run("quotaPools(testData)[0].remaining"), 97.5);
  assert.equal(app.run("quotaPools(testData)[0].capacityCents"), null);
  assert.equal(app.run("officialCombinedPools(usagePools(testData)).length"), 0);
  assert.equal(app.run("liveQuotaPoints(testData)[0].resetsAt"), resetsAt);
  assert.equal(app.run("liveQuotaPoints(testData)[0].pool"), "cursor-weekly:synthetic");
  app.context.testData.cursorModels.expired = true;
  assert.match(app.run("overviewSourceHtml(overviewCursor(testData))"), /已重置 · 等待同步/);
  app.context.testPage = { events: [{ source: "cursor", model: "grok-4.7", timestamp: Date.now(), input: 10, output: 1,
    cacheRead: 20, cacheWrite: 0, equivalentCostCents: 1, fastKnown: false,
    billingCurrency: "USD", billingAmount: "0.0000000000", billingKind: "official",
    billingBasis: { source: "cursor-dashboard-v2", usageType: "included" } }], total: 1, offset: 0, limit: 40 };
  app.run("eventPage = testPage; renderEvents()");
  const events = app.document.getElementById("eventList").innerHTML;
  assert.match(events, /官方计费[\s\S]*订阅内 Included/);
  assert.match(events, /速度未知/);
  assert.doesNotMatch(events, /undefined|汇率待获取|节假日/);
});

function modelFixture(costAvailable) {
  return `modelUsage = { key: settings.modelRange, sources: { all: { label: "全部", costAvailable: ${costAvailable}, eventCount: 3, modelBreakdowns: { coarse: [
    { name: "grok-4.6", total: 25, effective: 10, count: 1, input: 5, cacheWrite: 0, cacheRead: 15, output: 5, costCents: 0 },
    { name: "gpt-5.6-sol", total: 100, effective: 40, count: 2, input: 20, cacheWrite: 10, cacheRead: 50, output: 20, costCents: 1234 },
  ] } } } };`;
}

test("model list ranks by total, uses provider logos and scales composition bars to the leader", () => {
  const app = runtime();
  app.context.window.ReceiptModel = require("../src/renderer/receipt-model.js");
  app.context.window.ReceiptBrandIcons = { openai: "data:openai", xai: "data:xai" };
  app.run(`settings.modelRange = "month1"; settings.modelView = "list"; ${modelFixture(true)} renderModels({});`);
  const html = app.document.getElementById("modelList").innerHTML;
  assert.ok(html.indexOf("GPT 5.6 Sol") < html.indexOf("Grok 4.6"));
  assert.match(html, /md-logo openai[^>]*><img src="data:openai"/);
  assert.match(html, /\$12\.34/);
  const widths = [...html.matchAll(/<g class="md-bar-fill">(.*?)<\/g>/g)]
    .map(([, bar]) => [...bar.matchAll(/width="([\d.]+)"/g)].reduce((sum, [, w]) => sum + Number(w), 0));
  assert.deepEqual(widths.map((w) => Math.round(w)), [100, 25]);
  assert.match(html, /占 80\.0%/);
});

test("supplier mode displays the same named groups and logos in the model list and donut", () => {
  const app = runtime();
  app.context.window.ReceiptBrandIcons = { openai: "data:openai", grok: "data:grok" };
  app.run(`settings.modelPrecision = "provider"; ${modelFixture(true)} renderModels({});`);
  const list = app.document.getElementById("modelList").innerHTML;
  assert.match(list, /data-md-toggle="provider:openai"[\s\S]*?data:openai[\s\S]*?<b>OpenAI<\/b>/);
  assert.match(list, /data-md-toggle="provider:grok"[\s\S]*?<b>xAI<\/b>/);
  assert.doesNotMatch(list, /GPT 5\.6 Sol|Grok 4\.6/);
  assert.match(app.document.getElementById("precisionNote").textContent, /未知供应商/);

  app.run(`settings.modelView = "donut"; renderModels({});`);
  const donut = app.document.getElementById("modelDonutContent").innerHTML;
  assert.match(donut, /aria-label="总 Token按模型供应商分布"/);
  assert.match(donut, /data:openai[\s\S]*?<b>OpenAI<\/b>[\s\S]*?80\.0%/);
  assert.match(donut, /data:grok[\s\S]*?<b>xAI<\/b>[\s\S]*?20\.0%/);
});

test("agent list hover and donut focus show each coarse model and known API cost", () => {
  const app = runtime();
  app.context.window.innerWidth = 456;
  app.context.window.innerHeight = 700;
  app.context.window.ReceiptBrandIcons = { cursor: "data:cursor" };
  app.context.agentTarget = {
    dataset: { modelProvider: "cursor" }, setAttribute() {}, removeAttribute() {},
    getBoundingClientRect: () => ({ left: 15, right: 440, top: 120, bottom: 154 }),
  };
  const tooltip = app.document.getElementById("modelProviderTooltip");
  tooltip.offsetWidth = 360;
  tooltip.offsetHeight = 150;
  const row = { closest: (selector) => selector === "[data-model-provider]" ? app.context.agentTarget : null };
  const view = app.document.getElementById("modelsView");
  app.run(`settings.modelPrecision = "provider"; settings.modelProviderDimension = "agent"; ${modelFixture(true)}
    const modelSource = modelUsage.sources.all;
    modelSource.modelBreakdowns.coarse[0].costCents = null;
    modelSource.modelBreakdowns.coarse[1].fast = true;
    modelSource.modelBreakdowns.coarse[1].effort = "high";
    modelUsage.sources.cursor = { ...modelSource, label: "Cursor" }; renderModels({});`);
  assert.match(app.document.getElementById("modelList").innerHTML, /data-md-toggle="agent:cursor"[\s\S]*?data:cursor[\s\S]*?<b>Cursor<\/b>/);
  view.listeners.pointerover({ target: row });
  assert.equal(tooltip.hidden, false);
  assert.equal(app.document.getElementById("modelProviderTooltipLabel").textContent, "Cursor");
  const rows = app.document.getElementById("modelProviderTooltipRows").innerHTML;
  assert.match(rows, /GPT 5\.6 Sol[\s\S]*?100[\s\S]*?\$12\.34/);
  assert.match(rows, /Grok 4\.6[\s\S]*?未计价/);
  assert.doesNotMatch(rows, /Fast|High/);

  app.run(`settings.modelView = "donut"; renderModels({});`);
  assert.equal(tooltip.hidden, true);
  assert.match(app.document.getElementById("modelDonutContent").innerHTML, /按Agent 供应商分布/);
  view.listeners.focusin({ target: row });
  assert.equal(tooltip.hidden, false);
  assert.equal(app.document.getElementById("modelProviderTooltipRows").innerHTML, rows);
});

test("unpriced model usage says so instead of showing zero dollars", () => {
  const app = runtime();
  app.run(`settings.modelRange = "month1"; settings.modelView = "list"; ${modelFixture(false)} renderModels({});`);
  const html = app.document.getElementById("modelList").innerHTML;
  assert.match(html, /class="unpriced">未计价/);
  assert.doesNotMatch(html, /\$0\.00/);
  app.run(`${modelFixture(true)} modelUsage.sources.all.modelBreakdowns.coarse[0].costCents = null; renderModels({});`);
  const mixed = app.document.getElementById("modelList").innerHTML;
  assert.match(mixed, /\$12\.34/);
  assert.match(mixed, /class="unpriced">未计价/);
  assert.doesNotMatch(mixed, /\$0\.00/);
});

test("model row expansion survives the next refresh", () => {
  const app = runtime();
  app.document.body.classList.contains = () => false;
  app.run(`settings.modelRange = "month1"; settings.modelView = "list"; ${modelFixture(true)} renderModels({});`);
  const list = app.document.getElementById("modelList");
  const key = list.innerHTML.match(/data-md-toggle="([^"]+)"/)[1].replace(/&quot;/g, '"');
  const row = { classList: { toggle() {} } };
  const toggle = { dataset: { mdToggle: key }, setAttribute() {}, closest: () => row };
  list.listeners.click({ target: { closest: (selector) => (selector === "[data-md-toggle]" ? toggle : null) } });
  app.run("renderModels({})");
  assert.match(list.innerHTML, /class="md-row open"[\s\S]*?aria-expanded="true"/);
});

test("renderer markup has unique IDs and every referenced ID exists", () => {
  const html = fs.readFileSync(path.join(__dirname, "../src/renderer/index.html"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "../src/renderer/app.js"), "utf8");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const dynamic = new Set([...app.matchAll(/\bid="([\w-]+)"/g)].map((match) => match[1]));
  for (const [, id] of app.matchAll(/\$\("([\w-]+)"\)/g)) assert.ok(ids.includes(id) || dynamic.has(id), id);
});

test("Codex uses separate official windows in the provider card and liquid pools", () => {
  const app = runtime();
  const estimate = { inferredRemainingCents: 10000, estimateStatus: "local-dollar-usage" };
  const weekly = { windowMinutes: 10080, name: "每周", usedPercent: 98, officialUsedPercent: 27, quotaEstimate: estimate };
  const short = { windowMinutes: 300, name: "5 小时", usedPercent: 20, officialUsedPercent: 64, quotaEstimate: estimate };
  app.context.fixture = { codex: { quota: { shortLimit: "present", windows: [weekly, short] } } };
  const html = app.run(`providerOverviewHtml(fixture, "codex")`);
  assert.match(html, /5 小时[\s\S]*?36%/);
  assert.match(html, /每周[\s\S]*?73%/);
  assert.match(html, /计量摘要/);
  assert.doesNotMatch(html, /假设|累计美元消耗|\$100\.00/);
  assert.deepEqual(Array.from(app.run("usagePools(fixture).map(pool => pool.remaining)")), [36, 73]);
  assert.equal(app.run("officialCombinedPools(usagePools(fixture)).length"), 0);
  short.officialUsedPercent = null;
  assert.deepEqual(Array.from(app.run("usagePools(fixture).map(pool => pool.remaining)")), [73]);
  assert.match(app.run(`overviewCodex(fixture).body`), /5 小时[\s\S]*?<b>—<\/b>/);
});

test("adding a cycle reference leaves the chart's actual curve and horizontal labels unchanged", () => {
  const app = runtime();
  const result = app.run(`const series = [{at:200,remainingPercent:70},{at:400,remainingPercent:50}];
    const plain = levelChartSvg(series);
    const reference = levelChartSvg(series,{reference:{startAt:0,endAt:1000}});
    ({plain,reference});`);
  const actual = (svg) => svg.match(/class="level-line"[^>]* points="([^"]+)"/)[1];
  const labels = (svg) => [...svg.matchAll(/<text class="axis-x"[^>]*>[^<]*<\/text>/g)].map((match) => match[0]);
  assert.equal(actual(result.plain), actual(result.reference));
  assert.deepEqual(labels(result.plain), labels(result.reference));
  assert.match(result.reference, /class="uniform-line" points="42.0,47.6 388.0,81.2"/);
});

test("DeepSeek water level renders currency, top-ups and negative balances without subscription percentages", () => {
  const app = runtime();
  app.run(`const start = Date.now() - 3600000;
    quotaTimeline = { kind: 'balance', pool: 'deepseek-balance-CNY', currency: 'CNY', change: 8,
      pools: [{id:'deepseek-balance-CNY',label:'DeepSeek CNY 余额',hasData:true}],
      cycle: {key:'today',label:'今日',startAt:start,endAt:Date.now()+1000,startRemaining:-2,endRemaining:6},
      cycles: [{key:'today',label:'今日'}],
      series: [{at:start+1000,balance:-2,toppedUp:-2,granted:0},{at:start+2000,balance:6,toppedUp:0,granted:6}] };
    renderLevels();`);
  assert.equal(app.document.getElementById("balanceRangeSwitch").hidden, false);
  assert.equal(app.document.getElementById("levelStart").textContent, "¥-2.00");
  assert.equal(app.document.getElementById("levelTotal").textContent, "¥6.00");
  assert.equal(app.document.getElementById("levelPaceLabel").textContent, "已采样净变化");
  assert.equal(app.document.getElementById("levelPace").textContent, "+¥8.00");
  assert.equal(app.document.getElementById("uniformLegend").hidden, true);
  const svg = app.document.getElementById("levelChart").innerHTML;
  assert.match(svg, /DeepSeek 余额变化趋势/);
  assert.doesNotMatch(svg, /NaN|uniform-line|\d+%/);
  assert.match(app.document.getElementById("uniformNote").textContent, /净变化 \+¥8.00/);
  app.document.getElementById("chartTooltip").getBoundingClientRect = () => ({ width: 150, height: 50 });
  app.context.window.innerWidth = 800;
  app.context.window.innerHeight = 600;
  app.run(`handleLevelPointerMove({target:{closest:()=>({dataset:{levelIndex:'1'}})},clientX:10,clientY:20});`);
  assert.equal(app.document.getElementById("chartTooltipTotal").textContent, "余额 ¥6.00");
  assert.match(app.document.getElementById("chartTooltipRows").innerHTML, /赠送余额 ¥6.00/);
});
test("DeepSeek request dollars retain sub-cent precision without implying an actual bill", () => {
  const app=runtime();
  assert.equal(app.run(`formatRequestUsd({source:'deepseek'},0.001)`),'$0.000010');
  assert.equal(app.run(`formatRequestUsd({source:'deepseek'},0.000001)`),'<$0.000001');
  assert.equal(app.run(`formatRequestUsd({source:'deepseek'},null)`),'—');
  assert.equal(app.run(`formatRequestUsd({source:'cursor'},0.001)`),'$0.00');
});

test("trend stats average only elapsed buckets and bars animate on selection change, not on refresh", () => {
  const app = runtime();
  const now = Date.now();
  app.context.testData = { sources: { all: { costAvailable: true, trends: { day: [
    { start: now - 7_200_000, total: 30, shortLabel: "01", label: "01:00–02:00" },
    { start: now - 3_600_000, total: 10, shortLabel: "02", label: "02:00–03:00" },
    { start: now + 3_600_000, total: 0, shortLabel: "04", label: "04:00–05:00" },
  ] } } } };
  app.run("settings.trendRange = 'day'; settings.trendMetric = 'total'; renderTrends(testData)");
  const text = (id) => app.document.getElementById(id).textContent;
  assert.equal(text("trendTotalLabel"), "总 Token合计");
  assert.equal(text("trendAvgLabel"), "平均 / 小时");
  assert.equal(text("trendAvg"), app.run("formatTokens(20)"));
  assert.equal(text("trendPeakLabel"), "峰值 · 01:00–02:00");
  assert.equal(text("chartPeak"), app.run("formatTokens(30)"));
  assert.match(app.document.getElementById("trendChart").innerHTML, /class="bar-chart animate"/);
  app.run("renderTrends(testData)");
  assert.doesNotMatch(app.document.getElementById("trendChart").innerHTML, /animate/);
  app.run("settings.trendMetric = 'effective'; renderTrends(testData)");
  assert.match(app.document.getElementById("trendChart").innerHTML, /class="bar-chart animate"/);
});

test("level pace uses the cycle reference at the latest real sample and stays unknown without one", () => {
  const app = runtime();
  app.context.window.ReceiptBrandIcons = { openai: "data:openai" };
  const timeline = (reference) => `quotaTimeline = { pool: 'codex-10080',
    pools: [{ id: 'codex-10080', label: 'Codex 每周', hasData: true }, { id: 'other-models', label: 'Cursor 三方模型池', hasData: false }],
    cycle: { key: 'c', label: '当前', startAt: 0, endAt: Date.now() + 1000, startRemaining: 90, endRemaining: 40${reference ? ", reference: { startAt: 0, endAt: 1000 }" : ""} },
    cycles: [{ key: 'c', label: '当前' }],
    series: [{ at: 100, remainingPercent: 90 }, { at: 400, remainingPercent: 40 }, { at: 900, remainingPercent: 10, projected: true }] };
    renderLevels();`;
  const pace = app.document.getElementById("levelPace");
  const classes = new Set();
  pace.classList = { toggle(name, on) { if (on) classes.add(name); else classes.delete(name); } };
  app.run(timeline(true));
  // 400 of a 0–1000 reference leaves 60%; the projected point at 900 is ignored.
  assert.equal(pace.textContent, app.run("formatCursorPct(60)"));
  assert.deepEqual([...classes], ["down"]);
  assert.equal(app.document.getElementById("levelStart").textContent, app.run("formatCursorPct(90)"));
  const providers = app.document.getElementById("levelProviderSwitch").innerHTML;
  const periods = app.document.getElementById("levelPeriodSwitch").innerHTML;
  assert.match(providers, /class="active"[^>]*data-level-provider="codex"[^>]*>[\s\S]*?data:openai/);
  assert.match(providers, /data-level-provider="cursor"[^>]*disabled/);
  assert.match(periods, /class="lv-period active"[^>]*data-level-pool="codex-10080"[^>]*>每周/);
  assert.doesNotMatch(periods, /other-models|三方模型池/);
  app.run(timeline(false));
  assert.equal(pace.textContent, "—");
  assert.deepEqual([...classes], []);
});

test("Antigravity level distinguishes a real opening full reading from the first used sample", () => {
  const app = runtime();
  app.run(`quotaTimeline = { pool: 'antigravity-quota-example', cycle: {
    key: 'reset:10000', label: '当前', startAt: 1000, scheduledEndAt: 10000, endAt: 10000,
    startRemaining: 98.49, endRemaining: 94, openingFullSample: { at: 800, usedPercent: 0, remainingPercent: 100 },
  }, series: [{ at: 1200, remainingPercent: 98.49 }, { at: 1600, remainingPercent: 94 }] }; renderLevelChart();`);
  const node = (id) => app.document.getElementById(id);
  assert.equal(node("levelStartLabel").textContent, "首次用量前");
  assert.equal(node("levelStart").textContent, app.run("formatCursorPct(100)"));
  assert.match(node("levelStart").title, /官方满额采样/);
  assert.match(node("levelChart").innerHTML, /class="level-opening"[^>]*><title>[^<]*官方满额采样/);
  assert.equal(node("levelPeak").textContent, "2 个采样点");
  assert.match(node("uniformNote").textContent, /空心点/);
  app.run("delete quotaTimeline.cycle.openingFullSample; renderLevelChart()");
  assert.equal(node("levelStartLabel").textContent, "首个采样");
  assert.equal(node("levelStart").textContent, app.run("formatCursorPct(98.49)"));
  assert.doesNotMatch(node("levelChart").innerHTML, /level-opening/);
  assert.match(node("uniformNote").textContent, /缺少满额采样/);
});

test("water level shows both selected cycle amounts and each model's share of official API costs", () => {
  const app = runtime();
  const value = app.document.getElementById("levelApiConsumption");
  const capacity = app.document.getElementById("levelApiCapacity");
  const stat = app.document.getElementById("levelApiUsage");
  const bar = app.document.getElementById("levelModelBar");
  app.run(`quotaTimeline = { pool: 'codex-10080', cycle: { key: 'current', label: '当前', endRemaining: 40,
    reference: { startAt: 1000, endAt: 3000, estimated: true } }, cycleApiUsage: { cents: 2480, theoreticalCents: 4960,
    usedPercent: 50, sampledAt: 2000, pricedRecords: 3, totalRecords: 4, models: [
      {model:'gpt-6.2-sol-high', costCents:1000, unpriced:1}, {model:'gpt-6.2-sol', costCents:860},
      {model:'gpt-6.2-astra', costCents:620} ] } }; renderLevelChart();`);
  assert.equal(stat.hidden, false);
  assert.equal(value.textContent, "≈$24.80");
  assert.equal(capacity.textContent, "≈$49.60");
  assert.match(capacity.title, /官方已用 50\.00%/);
  assert.match(bar.innerHTML, /width="37\.5"[\s\S]*?GPT 6\.2 Sol" data-amount="\$18\.60"/);
  assert.match(bar.innerHTML, /width="12\.5"[\s\S]*?GPT 6\.2 Astra" data-amount="\$6\.20"/);
  assert.equal(app.document.getElementById("levelTotal").textContent, app.run("formatCursorPct(40)"));
  app.run(`quotaTimeline.cycle = { key: 'previous', label: '历史', reference: { startAt: 0, endAt: 1000 } };
    quotaTimeline.cycleApiUsage = { cents: 920, theoreticalCents: null, pricedRecords: 1, totalRecords: 1 }; renderLevelChart();`);
  assert.equal(value.textContent, "$9.20");
  assert.equal(capacity.textContent, "—");
  app.run("quotaTimeline.cycleApiUsage = null; renderLevelChart();");
  assert.equal(value.textContent, "—");
  app.run(`quotaTimeline.pool = 'kimi-300'; quotaTimeline.cycleApiUsage = { scope: 'local', cents: 1000, theoreticalCents: null,
    usedPercent: 50, models: [{model:'kimi-k3',costCents:1000}], pricedRecords: 1, totalRecords: 1 }; renderLevelChart();`);
  assert.equal(app.document.getElementById("levelApiConsumptionLabel").textContent, "同期本机 API 消耗");
  assert.equal(value.textContent, "$10.00");
  assert.equal(capacity.textContent, "—");
  assert.match(bar.innerHTML, /width="100"[\s\S]*?Kimi K3" data-amount="\$10\.00"/);
  app.run(`quotaTimeline.pool = 'antigravity-quota-example'; quotaTimeline.cycleApiUsage = { scope: 'local', modelGroup: 'Gemini Models',
    cents: 500, theoreticalCents: 2000, usedPercent: 25, sampledAt: 2000, hasLaterUsage: true,
    models: [{model:'gemini-4-neon',costCents:400},{model:'gemini-4-hydrogen',costCents:100}],
    pricedRecords: 2, totalRecords: 3 }; renderLevelChart();`);
  assert.equal(value.textContent, "≈$5.00");
  assert.equal(capacity.textContent, "≈$20.00");
  assert.match(capacity.title, /该模型组同期本机 API 等效消耗 ÷ 官方已用 25\.00%/);
  assert.match(capacity.title, /估算受本机用量覆盖和账号归属影响。总消耗包含采样后发生的用量。部分请求未计价。/);
  assert.match(bar.innerHTML, /width="20"[\s\S]*?Gemini 4 Neon[\s\S]*?width="5"[\s\S]*?Gemini 4 Hydrogen/);
  app.run("quotaTimeline.cycleApiUsage.theoreticalCents = null; quotaTimeline.cycleApiUsage.usedPercent = 0; renderLevelChart()");
  assert.equal(capacity.textContent, "—");
  assert.match(capacity.title, /大于 0/);
  app.run("quotaTimeline.kind = 'balance'; renderLevelChart();");
  assert.equal(stat.hidden, true);
});

test("level provider opens only its own periods and restores the last selected one", async () => {
  const app = runtime();
  const saved = [];
  const requests = [];
  const pools = [
    { id: "codex-300", source: "codex", label: "Codex 5 小时", hasData: true },
    { id: "codex-10080", source: "codex", label: "Codex 每周", hasData: true },
    { id: "cursor-models", source: "cursor", label: "Cursor 模型池", hasData: true },
    { id: "other-models", source: "cursor", label: "Cursor 三方模型池", hasData: false },
  ];
  app.context.window.widget.saveSettings = (value) => saved.push(value);
  app.context.window.widget.getQuotaTimeline = (payload) => {
    requests.push(payload);
    return Promise.resolve({ pool: payload.pool, pools, cycles: [], cycle: null, series: [] });
  };
  app.run(`quotaTimeline = { pool: 'codex-10080', pools: ${JSON.stringify(pools)}, cycles: [], series: [] };
    settings.activeTab = 'levels'; settings.quotaLevelPool = 'codex-10080'; renderLevels();`);
  assert.match(app.document.getElementById("levelPeriodSwitch").innerHTML, /5 小时/);
  assert.match(app.document.getElementById("levelPeriodSwitch").innerHTML, /每周/);
  assert.doesNotMatch(app.document.getElementById("levelPeriodSwitch").innerHTML, /模型池/);
  const click = (id, selector, dataset, disabled = false) => {
    app.document.getElementById(id).listeners.click({
      target: { closest: (query) => query === selector ? { disabled, dataset } : null },
    });
  };
  const chart = app.document.getElementById("levelChart");
  chart.innerHTML = "old-chart";
  click("levelProviderSwitch", "[data-level-provider]", { levelProvider: "cursor" });
  assert.equal(saved.at(-1).quotaLevelPool, "cursor-models");
  assert.match(app.document.getElementById("levelPeriodSwitch").innerHTML, /data-level-pool="cursor-models"/);
  assert.equal(chart.innerHTML, "old-chart");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(chart.innerHTML, "old-chart");
  const flushFrames = () => {
    const pending = [...app.frames.values()];
    app.frames.clear();
    pending.forEach((callback) => callback());
  };
  flushFrames();
  assert.equal(chart.innerHTML, "old-chart");
  flushFrames();
  assert.doesNotMatch(chart.innerHTML, /old-chart/);
  assert.equal(requests.at(-1).pool, "cursor-models");
  assert.equal(requests.at(-1).cycleKey, null);
  const cursorPeriods = app.document.getElementById("levelPeriodSwitch").innerHTML;
  assert.match(cursorPeriods, /class="lv-period active"[^>]*data-level-pool="cursor-models"[^>]*>模型池/);
  assert.match(cursorPeriods, /data-level-pool="other-models"[^>]*disabled>三方模型池/);
  assert.doesNotMatch(cursorPeriods, /每周/);
  click("levelPeriodSwitch", "[data-level-pool]", { levelPool: "other-models" }, true);
  assert.equal(saved.at(-1).quotaLevelPool, "cursor-models");
  click("levelProviderSwitch", "[data-level-provider]", { levelProvider: "codex" });
  assert.equal(saved.at(-1).quotaLevelPool, "codex-10080");
});

test("fullscreen provider navigation scopes request loads and discards a response after switching source", async () => {
  const app = runtime();
  const requests = [];
  app.context.window.widget.saveSettings = () => {};
  app.context.window.widget.queryUsageEvents = (payload) => new Promise((resolve) => requests.push({ payload, resolve }));
  app.run(`settings.activeTab = 'events'; settings.eventSource = 'claude';
    windowState.fullscreen = true; selectFullscreenProvider('codex'); setActiveTab('events');`);
  app.run(`selectFullscreenProvider('kimi'); setActiveTab('events');`);
  assert.deepEqual(requests.map(({ payload }) => payload.source), ["codex", "kimi"]);
  requests[0].resolve({ total: 1, offset: 0, events: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.run("eventPage"), null);
  assert.equal(app.run("settings.eventSource"), "claude");
  app.run(`windowState.fullscreen = false; renderNavigation();`);
  assert.equal(requests.at(-1).payload.source, "claude");
  assert.equal(app.run("visibleTab()"), "events");
});

test("fullscreen quota history never falls back to another provider's pool", async () => {
  const app = runtime();
  const requests = [];
  app.document.getElementById("verificationPanel").querySelector = () => ({ disabled: false });
  app.context.window.widget.saveSettings = () => {};
  app.context.window.widget.getQuotaTimeline = async ({ pool }) => {
    requests.push(pool);
    return { pool, series: [] };
  };
  app.run(`windowState.fullscreen = true;
    snapshot.data = { quotaTimeline: { pool: 'cursor-models', pools: [
      { id: 'cursor-models', source: 'cursor', hasData: true },
      { id: 'codex-300', source: 'codex', hasData: true },
      { id: 'claude-300', source: 'claude', hasData: false },
    ] } };
    selectFullscreenProvider('claude'); setActiveTab('levels');`);
  assert.deepEqual(requests, []);
  assert.equal(app.run("currentLevelTimeline()"), null);
  assert.match(app.document.getElementById("levelSubtitle").textContent, /暂无额度或余额历史/);
  app.run(`selectFullscreenProvider('codex'); setActiveTab('levels');`);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, ["codex-300"]);
  assert.equal(app.run("currentLevelTimeline().pool"), "codex-300");
  assert.equal(app.run("settings.quotaLevelPool"), "cursor-models");
});

test("events group by local day, show clock time and a composition bar of the request's own tokens", () => {
  const app = runtime();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5).getTime();
  const earlier = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3, 23, 30).getTime();
  app.context.testPage = { total: 3, offset: 0, limit: 40, events: [
    { source: "devin", model: "swe-2", timestamp: today, input: 25, cacheWrite: 0, cacheRead: 50, output: 25, equivalentCostCents: 110 },
    { source: "codex", model: "gpt-5.6-sol", timestamp: today - 60_000, input: 1, output: 1, equivalentCostCents: 1 },
    { source: "cursor", model: "grok-4.6", timestamp: earlier, input: 1, output: 1, equivalentCostCents: 1 },
  ] };
  app.run("eventPage = testPage; renderEvents()");
  const html = app.document.getElementById("eventList").innerHTML;
  assert.equal((html.match(/class="ev-day"/g) || []).length, 2);
  assert.match(html, /<div class="ev-day">今天 · /);
  assert.match(html, /<span>09:05<\/span><span>Devin<\/span>/);
  const bar = html.match(/<svg class="ev-bar"[^>]*>(.*?)<\/svg>/)[1];
  assert.deepEqual([...bar.matchAll(/width="([\d.]+)"/g)].map(([, w]) => Number(w)), [25, 0, 50, 25]);
  assert.equal(app.document.getElementById("eventPager").innerHTML, "");
});

test('Cursor request speed badges distinguish user confirmation, local sampling and unknown',()=>{
  const app=runtime();
  app.context.testPage={total:3,offset:0,limit:40,events:[
    {source:'cursor',model:'grok-4.7',timestamp:1000,fast:true,fastKnown:true,tierSource:'user-confirmed',input:1,output:1},
    {source:'cursor',model:'grok-4.7',timestamp:2000,fast:false,fastKnown:true,tierSource:'local-request-observed',input:1,output:1},
    {source:'cursor',model:'grok-4.7',timestamp:3000,fastKnown:false,input:1,output:1},
  ]};
  app.run('eventPage=testPage; renderEvents()');
  const html=app.document.getElementById('eventList').innerHTML;
  assert.match(html,/title="速度由用户确认">Fast<\/span>/);
  assert.match(html,/title="请求发生时采样的本地模型参数">非 Fast<\/span>/);
  assert.match(html,/title="速度未知">速度未知<\/span>/);
});

test("requests view keeps Gemini 4 Neon B while chart grouping folds it into Gemini 4 Neon", () => {
  const app = runtime();
  app.context.testPage = { total: 2, offset: 0, limit: 40, events: [
    { source: "antigravity", model: "gemini-4-neon-b", timestamp: 2000, fast: false, fastKnown: true, tierSource: "user-confirmed", input: 100, output: 20, equivalentCostCents: 12 },
    { source: "antigravity", model: "gemini-4-neon", timestamp: 1000, fast: false, fastKnown: true, tierSource: "user-confirmed", input: 100, output: 20, equivalentCostCents: 12 },
  ] };
  app.run("eventPage = testPage; renderEvents()");
  const html = app.document.getElementById("eventList").innerHTML;
  assert.match(html, />Gemini 4 Neon B<\/b>/);
  assert.match(html, />Gemini 4 Neon<\/b>/);
  app.context.testModels = [
    { source: "antigravity", model: "gemini-4-neon-b", total: 120, count: 1, costCents: 12, unpriced: 0 },
    { source: "antigravity", model: "gemini-4-neon", total: 120, count: 1, costCents: 12, unpriced: 0 },
  ];
  const groups = app.run("chartModelGroups(testModels)");
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "Gemini 4 Neon");
  assert.equal(groups[0].costCents, 24);
});

test("pricing groups consecutive tiers per model and never shows unknown rates as $0", () => {
  const app = runtime();
  app.context.testCatalog = { selectedId: 1, snapshots: [], rows: [
    { source: "cursor", model: "grok-4.6", speed: "normal", speedLabel: "非 Fast", contextLabel: "全部上下文", input: 2, output: 6, cacheWrite: 0, cacheRead: 0.5 },
    { source: "cursor", model: "grok-4.6", speed: "fast", speedLabel: "Fast", contextLabel: "全部上下文", input: 4, output: 12, cacheWrite: null, cacheRead: 1 },
    { source: "codex", model: "gpt-5.6-sol", speed: "normal", speedLabel: "非 Fast", contextLabel: "默认上下文", input: 4, output: 20, cacheWrite: 5, cacheRead: 0.4 },
  ] };
  app.run("pricingCatalog = testCatalog; renderPricing()");
  const html = app.document.getElementById("pricingList").innerHTML;
  assert.equal((html.match(/class="pr-group"/g) || []).length, 2);
  assert.equal((html.match(/class="pr-tier pr-cols"/g) || []).length, 3);
  assert.match(html, /<b class="zero">\$0<\/b>/);
  assert.match(html, /<b class="">—<\/b>/);
  assert.equal(app.run("formatRate(null)"), "—");
});

test("balance range selection persists and requests calendar ranges without an old cycle selection", async () => {
  const app = runtime();
  const saved = [], requests = [];
  app.context.window.widget.saveSettings = (value) => saved.push(value);
  app.context.window.widget.getQuotaTimeline = (payload) => { requests.push(payload); return new Promise(() => {}); };
  app.run(`settings.quotaLevelPool='deepseek-balance-CNY'; selectedCycleKey='old-day';`);
  for (const range of ["day", "week", "month", "year"]) {
    app.document.getElementById("balanceRangeSwitch").listeners.click({ target: { closest: () => ({ dataset: { balanceRange: range } }) } });
    assert.equal(saved.at(-1).balanceRange, range);
    assert.equal(requests.at(-1).range, range);
    assert.equal(requests.at(-1).cycleKey, null);
    assert.equal(requests.at(-1).pool, "deepseek-balance-CNY");
  }
});

test("Codex water-level live points use the official reading and its original timestamp", () => {
  const app = runtime();
  app.context.waterData = { fetchedAt: 20_000, codex: { quota: { windows: [
    { windowMinutes: 10080, usedPercent: 5, officialUsedPercent: 73, sampledAt: 10_000, resetsAt: 50_000 },
    { windowMinutes: 300, usedPercent: 0, sampledAt: 9000, expired: true },
  ] } } };
  const points = app.run("liveQuotaPoints(waterData)");
  assert.equal(points.length, 1);
  assert.equal(points[0].usedPercent, 73);
  assert.equal(points[0].timestamp, 10_000);
});

test("Antigravity live quota points retain windowMinutes for cycle API usage and pace", () => {
  const app = runtime();
  app.context.agyData = { fetchedAt: 20_000, antigravity: { subscription: { cached: false }, quota: { windows: [
    { pool: "antigravity-quota-aaaaaaaaaaaaaaaaaaaaaaaa:acc", sampledAt: 15_000, usedPercent: 12.5, windowMinutes: 10080, resetsAt: 90_000 },
    { pool: "antigravity-quota-bbbbbbbbbbbbbbbbbbbbbbbb:acc", sampledAt: 15_000, usedPercent: 30, windowMinutes: 300, resetsAt: 25_000, expired: true },
  ] } } };
  const points = app.run("liveQuotaPoints(agyData)");
  assert.equal(points.length, 1);
  assert.equal(points[0].source, "antigravity");
  assert.equal(points[0].windowMinutes, 10080);
  assert.equal(points[0].resetsAt, 90_000);
});

test("water levels follow a new cycle unless the user selected a historical cycle", async () => {
  const app = runtime();
  const requests = [];
  let current = "first";
  app.context.window.widget.getQuotaTimeline = async (payload) => {
    requests.push(payload);
    const key = payload.cycleKey || current;
    return { cycle: { key, current: key === current }, cycles: [
      { key: current, current: true }, { key: "first", current: current === "first" },
    ] };
  };
  await app.run("loadQuotaTimeline()");
  assert.equal(requests.at(-1).cycleKey, null);
  current = "second";
  await app.run("loadQuotaTimeline()");
  assert.equal(requests.at(-1).cycleKey, null);
  assert.equal(app.run("quotaTimeline.cycle.key"), "second");

  const select = app.document.getElementById("levelCycleSelect").listeners.change;
  select({ target: { value: "first" } });
  await new Promise(setImmediate);
  await app.run("loadQuotaTimeline()");
  assert.equal(requests.at(-1).cycleKey, "first");
  assert.equal(app.run("quotaTimeline.cycle.key"), "first");

  select({ target: { value: "second" } });
  await new Promise(setImmediate);
  await app.run("loadQuotaTimeline()");
  assert.equal(requests.at(-1).cycleKey, null);
  assert.equal(app.run("quotaTimeline.cycle.key"), "second");
});

test("selecting the current balance period continues to follow the calendar", async () => {
  const app = runtime();
  const requests = [], now = Date.now();
  let current = { key: "today", startAt: now - 1000, endAt: now + 1000 };
  app.context.window.widget.getQuotaTimeline = async payload => {
    requests.push(payload);
    return { kind: "balance", cycle: current, cycles: [current] };
  };
  await app.run("loadQuotaTimeline()");
  app.document.getElementById("levelCycleSelect").listeners.change({ target: { value: "today" } });
  await new Promise(setImmediate);
  assert.equal(requests.at(-1).cycleKey, null);
  current = { key: "tomorrow", startAt: now - 1000, endAt: now + 1000 };
  await app.run("loadQuotaTimeline()");
  assert.equal(requests.at(-1).cycleKey, null);
  assert.equal(app.run("quotaTimeline.cycle.key"), "tomorrow");
});


test("quota dial and usage pools hide confirmed free plans even when their windows reset", () => {
  const app = runtime();
  app.run(`const noReset = { percentRemaining: 60 };
    const withReset = { ...noReset, resetsAt: Date.now() + 60_000 };
    const freeData = { planName: "Cursor Hobby", cursorModels: withReset,
      codex: { planName: "ChatGPT Free", quota: { windows: [{ ...withReset, windowMinutes: 300 }] } },
      claude: { subscription: { planName: "Free Tier" }, quota: { windows: [{ ...noReset, windowMinutes: 300 }] } },
      devin: { planName: "Devin Free", quota: { windows: [{ ...withReset, windowMinutes: 1440 }, { ...withReset, windowMinutes: 10080 }] } },
      antigravity: { planName: "Google AI Free", quota: { windows: [
        { ...withReset, id: "antigravity-free-5h", group: "Gemini Models", windowMinutes: 300 },
        { ...withReset, id: "antigravity-free-week", group: "Gemini Models", windowMinutes: 10080 },
      ] } },
      kimi: { planName: "Kimi Code（套餐未知）", quota: { windows: [{ ...noReset, id: "kimi-300" }] } },
      zcode: { planName: "Pro", quota: { windows: [{ ...noReset, id: "zcode-300" }] } },
    };`);
  for (const mode of ["quota", "speed", "pool"]) {
    assert.equal(app.run(`orbPools(freeData, "${mode}").map(pool => pool.id).join(",")`),
      "kimi-300,zcode-300");
  }
  app.run('settings.orbPool = "antigravity-free-5h";');
  assert.equal(app.run('selectedQuotaPool(orbPools(freeData), freeData).id'), "kimi-300");
});

test("Antigravity pairs 5h and weekly quotas by official group and resolves either saved selection", () => {
  const app = runtime();
  app.run(`const agyWindow = (id, group, windowMinutes, percentRemaining) => ({
    id: "antigravity-" + id, group, windowMinutes, percentRemaining, resetsAt: Date.now() + 60_000,
  });
  const agy = { antigravity: { quota: { windows: [
    agyWindow("gemini-5h", "Gemini Models", 300, 80),
    agyWindow("partner-week", "Claude and GPT models", 10080, 95),
    agyWindow("gemini-week", "Gemini Models", 10080, 70),
    agyWindow("partner-5h", "Claude and GPT models", 300, 68),
    agyWindow("argon-week", "Gemini 4 Argon", 10080, 90),
  ] } } };
  settings.orbPool = "antigravity-gemini-5h";`);
  assert.equal(app.run('orbPools(agy, "quota").map(pool => pool.id).join(",")'),
    "antigravity-gemini-week,antigravity-partner-week,antigravity-argon-week");
  assert.equal(app.run('selectedQuotaPool(orbPools(agy, "quota"), agy).weeklyPool.remaining'), 70);
  assert.equal(app.run('selectedQuotaPool(orbPools(agy, "quota"), agy).shortPool.remaining'), 80);
  assert.equal(app.run('orbPools(agy, "speed").length'), 5);
  assert.equal(app.run('usagePools(agy).map(pool => pool.id).join(",")'),
    "antigravity-gemini-week,antigravity-partner-week,antigravity-argon-week");
  assert.equal(app.run('usagePools(agy)[0].layers.map(layer => layer.level).join(",")'), "24,70");
  assert.equal(app.run('usagePools(agy)[1].layers.map(layer => layer.level).join(",")'), "20.4,95");
  assert.equal(app.run('usagePools(agy)[2].layers'), undefined);
  assert.equal(app.run('officialCombinedPools(usagePools(agy)).length'), 0);
  app.run('agy.antigravity.quota.windows[0].resetsAt = Date.now() - 1;');
  assert.equal(app.run('selectedQuotaPool(orbPools(agy, "quota"), agy).weeklyPool.remaining'), 70);
  assert.equal(app.run('selectedQuotaPool(orbPools(agy, "quota"), agy).shortPool'), undefined);
  assert.equal(app.run('usagePools(agy).find(pool => pool.id === "antigravity-gemini-week").layers[0].level'), null);
  app.run('agy.antigravity.quota.windows[0].resetsAt = Date.now() + 60_000; agy.antigravity.quota.windows[2].resetsAt = Date.now() - 1;');
  assert.equal(app.run('selectedQuotaPool(orbPools(agy, "quota"), agy).weeklyPool'), undefined);
  assert.equal(app.run('selectedQuotaPool(orbPools(agy, "quota"), agy).shortPool.remaining'), 80);
  assert.equal(app.run('usagePools(agy).find(pool => pool.id === "antigravity-gemini-week").layers[1].level'), 80);
});

test("Kimi expired selection stays unknown instead of switching to another provider", () => {
  const app = runtime();
  app.run('settings.orbPool = "kimi-300";');
  assert.equal(app.run('selectedQuotaPool([{id:"codex-300",source:"codex"}])'), undefined);
  assert.equal(app.run('selectedQuotaPool([{id:"kimi-10080",source:"kimi"}])'), undefined);
  assert.equal(app.run('selectedQuotaPool([{id:"kimi-300",source:"kimi"}]).source'), 'kimi');
});

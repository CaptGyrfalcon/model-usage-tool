const zcodeUsage = require('./zcode.cjs');
const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { app, BrowserWindow, dialog, ipcMain, shell, Menu, screen, Tray, nativeImage, Notification, globalShortcut } = require("electron");
const { loadSettings, saveSettings } = require("./lib.cjs");
const { codexHomePath } = require("./codex.cjs");
const { claudeProjectDirs } = require("./claude-code.cjs");
const { claudeAppDataDir } = require("./claude-quota.cjs");
const { statuslinePath } = require("./claude-statusline.cjs");
const kimiUsage = require("./kimi.cjs");
const { credentialsFile: devinCredentialsFile, sessionsFile: devinSessionsFile } = require("./devin.cjs");
const { smartDockBounds, windowMetrics, windowModeOptions } = require("./window-layout.cjs");
const { alertLevel } = require("./quota-insights.cjs");
const { createWindowDrag } = require("./window-drag.cjs");
const { createTaskbarMeters, menuPopupAnchor } = require("./taskbar-meters.cjs");
const { remaining: officialRemaining } = require("./renderer/official-quota.js");
const { createAgentOverlayHost } = require("./agent-overlay-host.cjs");
const { RefreshScheduler } = require("./refresh-scheduler.cjs");

const MIN_INTERVAL = 15_000;
const MAX_INTERVAL = 300_000;
const SMART_DOCK_REVEAL = 12;
const SMART_DOCK_DELAY = 280;
const SMART_DOCK_DURATION = 210;

let win;
let tray;
let taskbarMeters;
const agentOverlayHost = createAgentOverlayHost({
  startOverlay: options => require("./agent-overlay.cjs").startAgentOverlay(options),
});
let pollTimer;
let codexWatcher;
let codexRefreshTimer;
let claudeWatchers = [];
let claudeRefreshTimer = null;
const changedClaudeSources = new Set();
let activePull;
let isQuitting = false;
let fullscreenRestore = null;
let fullscreenRestoreTimer = null;
let boundsSaveTimer = null;
let lastWindowMotionAt = 0;
let dashboardFullscreen = false;
let fullscreenTransition = false;
let fullscreenMorph = null;
let fullscreenMorphId = 0;
let fullscreenMorphTimer = null;
const titlebarDrag = createWindowDrag({
  getWindow: () => win,
  getCursor: () => screen.getCursorScreenPoint(),
  isFullscreen: () => dashboardFullscreen,
  getSize: (window) => windowMetrics(loadSettings(), screen.getDisplayMatching(window.getBounds())),
});
let presentationDisplayId = null;
let smartDockTimer = null;
let dockAnimationTimer = null;
let smartDockState = null;
let dockTransition = false;
let shortcutStatus = {};
let latest = { ok: false, loading: true, data: null };
let dataWorker = null;
let dataTaskId = 0;
const dataTasks = new Map();
const quotaAlertState = new Map();
const refreshScheduler = new RefreshScheduler({ run: performPull, interval: () => clampInterval(loadSettings().intervalMs) });

const workbenchPrimaryInstance=app.requestSingleInstanceLock();
if (!workbenchPrimaryInstance) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (argv.includes('--quit-widget')) return quitApp();
    if (argv.includes('--restart-widget')) { app.relaunch(); return quitApp(); }
    if (!argv.includes("--workbench-provider")) showWindow();
  });
}

function clampInterval(value) {
  return Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, Number(value) || 30_000));
}

function resetDescription(timestamp) {
  if (!Number.isFinite(Number(timestamp))) return "等待同步重置时间";
  return new Date(Number(timestamp)).toLocaleString("zh-CN", {
    month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

function checkQuotaAlerts(data) {
  // WIP: 额度提醒 / 提醒阈值有严重 bug，入口已关闭，暂不启用。
  return;
  const settings = loadSettings();
  if (!settings.quotaAlerts || !Notification.isSupported()) return;
  const threshold = Number(settings.alertThreshold) || 20;
  const pending = [];
  for (const insight of data?.quotaInsights || []) {
    const level = alertLevel(insight.remainingPercent, threshold);
    const resetKey = Number(insight.resetsAt) || 0;
    const previous = quotaAlertState.get(insight.id);
    if (!level) {
      if (Number(insight.remainingPercent) > threshold + 2) quotaAlertState.delete(insight.id);
      continue;
    }
    const severity = level === "critical" ? 2 : 1;
    if (!previous || previous.resetKey !== resetKey || severity > previous.severity) {
      pending.push({ ...insight, level, severity });
      quotaAlertState.set(insight.id, { resetKey, severity });
    }
  }
  if (!pending.length) return;
  const critical = pending.some((item) => item.level === "critical");
  const body = pending
    .slice(0, 3)
    .map((item) => `${item.label} 剩余 ${Number(item.remainingPercent).toFixed(String(item.id).startsWith("cursor") ? 2 : 0)}% · ${resetDescription(item.resetsAt)}`)
    .join("\n");
  const notification = new Notification({
    title: critical ? "额度即将耗尽" : "额度余量提醒",
    body,
    icon: appImage(64),
    timeoutType: critical ? "never" : "default",
  });
  notification.on("click", () => showWindow());
  notification.show();
}

function registerGlobalShortcuts() {
  const shortcuts = {
    "CommandOrControl+Alt+U": () => toggleWindow(),
    "CommandOrControl+Alt+O": () => {
      const settings = loadSettings();
      applySettings({ orbMode: !settings.orbMode, compact: false });
      showWindow();
    },
    "CommandOrControl+Alt+M": () => {
      const settings = loadSettings();
      applySettings({ compact: !settings.compact, orbMode: false });
      showWindow();
    },
    "CommandOrControl+Alt+P": () => {
      const settings = loadSettings();
      applySettings({ privacyMode: !settings.privacyMode });
      showWindow();
    },
  };
  shortcutStatus = {};
  for (const [accelerator, action] of Object.entries(shortcuts)) {
    try {
      shortcutStatus[accelerator] = globalShortcut.register(accelerator, action);
    } catch {
      shortcutStatus[accelerator] = false;
    }
  }
  broadcastWindowState();
}

function rejectDataTasks(error, targetWorker = null) {
  for (const [id, pending] of dataTasks) {
    if (targetWorker && pending.worker !== targetWorker) continue;
    dataTasks.delete(id);
    pending.reject(error);
  }
}

function createDataWorker() {
  if (dataWorker) return dataWorker;
  // Windows' own AppData location, independent of a launcher's APPDATA.
  process.env.WIDGET_SYSTEM_APPDATA ||= app.getPath("appData");
  const worker = new Worker(path.join(__dirname, "data-worker.cjs"));
  const kimiRenewal = new AbortController();
  worker.once('exit', () => kimiRenewal.abort());
  dataWorker = worker;
  worker.on("message", (message) => {
    if (message.kind === 'kimi-usage-request') {
      const reply = value => { if (worker.threadId !== -1) worker.postMessage({ kind: 'kimi-usage-result', requestId: message.requestId, ...value }); };
      if (message.file !== kimiUsage.credentialsFile()) { reply({ ok: false }); return; }
      require('./kimi-login.cjs').readOfficialUsage({ file: message.file, signal: kimiRenewal.signal })
        .then(payload => reply({ ok: true, payload }), () => reply({ ok: false })).catch(() => {});
      return;
    }
    const { id, ok, data, error, stack, progress, phase } = message;
    const pending = dataTasks.get(id);
    if (!pending) return;
    if (progress) {
      latest = { ok: Boolean(data), loading: !data, refreshing: true, cached: Boolean(data), phase,
        data, error: null, fetchedAt: data?.fetchedAt || null };
      if (win) win.webContents.send('snapshot', latest);
      updateTray();
      return;
    }
    dataTasks.delete(id);
    if (ok) pending.resolve(data);
    else {
      const taskError = new Error(error || "后台数据任务失败");
      if (stack) taskError.stack = stack;
      pending.reject(taskError);
    }
  });
  worker.on("error", (error) => {
    if (dataWorker === worker) dataWorker = null;
    rejectDataTasks(error, worker);
  });
  worker.on("exit", (code) => {
    if (dataWorker === worker) dataWorker = null;
    rejectDataTasks(new Error(`后台数据线程已退出（${code}）`), worker);
  });
  return worker;
}

function runDataTask(task, payload = {}) {
  const worker = createDataWorker();
  const id = ++dataTaskId;
  return new Promise((resolve, reject) => {
    dataTasks.set(id, { resolve, reject, worker });
    try {
      worker.postMessage({ id, task, payload });
    } catch (error) {
      dataTasks.delete(id);
      reject(error);
    }
  });
}

function stopDataWorker() {
  const worker = dataWorker;
  dataWorker = null;
  rejectDataTasks(new Error("应用正在退出"));
  if (worker) worker.terminate();
}

function widgetSize(settings, display = screen.getPrimaryDisplay()) {
  const { width, height } = windowMetrics(settings, display);
  return { width, height };
}

function safeWindowPosition(settings) {
  const displays = screen.getAllDisplays();
  const targetDisplay = Number.isFinite(settings.x) && Number.isFinite(settings.y)
    ? screen.getDisplayNearestPoint({ x: settings.x, y: settings.y })
    : screen.getPrimaryDisplay();
  const size = widgetSize(settings, targetDisplay);
  const desired = { x: settings.x, y: settings.y, ...size };
  if (Number.isFinite(settings.x) && Number.isFinite(settings.y)) {
    const visible = displays.some((display) => {
      const area = display.workArea;
      return desired.x < area.x + area.width - 80 && desired.x + desired.width > area.x + 80 &&
        desired.y < area.y + area.height - 48 && desired.y + 48 > area.y;
    });
    if (visible) return { x: settings.x, y: settings.y };
  }
  const area = targetDisplay.workArea;
  return { x: area.x + area.width - size.width - 20, y: area.y + 20 };
}

const APP_ICON_ICO = path.join(__dirname, "assets", "app-icon.ico");
const APP_ICON_PNG = path.join(__dirname, "assets", "app-icon.png");

function appIconImage() {
  const ico = nativeImage.createFromPath(APP_ICON_ICO);
  return ico.isEmpty() ? nativeImage.createFromPath(APP_ICON_PNG) : ico;
}

function appImage(size) {
  const icon = appIconImage();
  if (!Number.isFinite(size) || size <= 0 || icon.isEmpty()) return icon;
  return icon.resize({ width: size, height: size });
}

function trayMenu() {
  const settings = loadSettings();
  return Menu.buildFromTemplate([
    { label: win?.isVisible() ? "隐藏额度挂件" : "显示额度挂件", click: () => toggleWindow() },
    { label: "立即刷新", click: () => pull(true) },
    { label: "任务栏额度条", type: "checkbox", checked: settings.taskbarMeters !== false,
      click: (item) => applySettings({ taskbarMeters: item.checked }) },
    { label: "副屏任务栏也显示", type: "checkbox", checked: settings.taskbarMetersSecondary !== false,
      enabled: settings.taskbarMeters !== false,
      click: (item) => applySettings({ taskbarMetersSecondary: item.checked }) },
    { label: "Agent 窗口额度贴片", type: "checkbox", checked: settings.agentOverlay !== false,
      click: (item) => applySettings({ agentOverlay: item.checked }) },
    {
      label: "全屏仪表盘",
      type: "checkbox",
      checked: dashboardFullscreen,
      click: () => { showWindow(); win?.webContents.send("fullscreen-request"); },
    },
    { type: "separator" },
    {
      label: "窗口始终置顶",
      type: "checkbox",
      checked: true,
      enabled: false,
    },
    {
      label: "迷你模式",
      type: "checkbox",
      checked: Boolean(settings.compact) && !settings.orbMode,
      click: (item) => applySettings({ compact: item.checked }),
    },
    {
      label: "极简额度球",
      type: "checkbox",
      checked: Boolean(settings.orbMode),
      click: (item) => applySettings({ orbMode: item.checked }),
    },
    // WIP: 智能贴边、额度提醒有严重 bug，托盘入口已关闭。
    {
      label: "隐私模式",
      type: "checkbox",
      checked: Boolean(settings.privacyMode),
      click: (item) => applySettings({ privacyMode: item.checked }),
    },
    {
      label: "开机启动",
      type: "checkbox",
      checked: Boolean(settings.openAtLogin),
      click: (item) => applySettings({ openAtLogin: item.checked }),
    },
    { type: "separator" },
    { label: "打开 Cursor 账单", click: () => shell.openExternal("https://cursor.com/dashboard/spending") },
    { label: "完全退出", click: () => quitApp() },
  ]);
}

function popupTrayMenu(screenPoint) {
  const physical = Number.isFinite(Number(screenPoint?.x)) && Number.isFinite(Number(screenPoint?.y));
  const dip = physical
    ? screen.screenToDipPoint({ x: Number(screenPoint.x), y: Number(screenPoint.y) })
    : screen.getCursorScreenPoint();
  const bounds = win && !win.isDestroyed() ? win.getBounds() : null;
  const anchor = menuPopupAnchor(dip, bounds);
  if (!anchor) return;
  trayMenu().popup({ window: bounds ? win : undefined, ...anchor });
}

function createTray() {
  tray = new Tray(appIconImage());
  tray.setToolTip("AI 用量 · 正在同步");
  tray.setContextMenu(trayMenu());
  tray.on("click", () => toggleWindow());
}

function updateTray() {
  taskbarMeters?.update();
  if (!tray) return;
  if (latest.data) {
    const d = latest.data;
    const parts = ["AI 用量"];
    const now = Date.now();
    const quotaText = (pool, digits = 0) => {
      const remaining = officialRemaining(pool, now);
      return remaining == null ? "—" : `${remaining.toFixed(digits)}%`;
    };
    if (d.cursorModels) {
      parts.push(`${d.subscriptionKind === "x-subscription" ? "X 共享周" : "Cursor"} ${quotaText(d.cursorModels, 2)}`);
    }
    if (d.otherModels) parts.push(`其他模型 ${quotaText(d.otherModels, 2)}`);
    if (d.codex?.quota?.primary) parts.push(`Codex ${quotaText(d.codex.quota.primary)}`);
    const claudeShort = d.claude?.quota?.primary;
    const claudeToday = d.claude?.costs?.today;
    if (claudeShort) parts.push(`Claude ${quotaText(claudeShort)}`);
    else if (claudeToday?.pricedEvents > 0) parts.push(`Claude Code 今日 API $${(claudeToday.equivalentCostCents / 100).toFixed(2)}`);
    const wallet = d.deepseek?.balance?.balances?.[0];
    if (wallet) parts.push(`DeepSeek ${wallet.currency === "CNY" ? "¥" : "$"}${wallet.total.toFixed(2)}${d.deepseek.balance.cached ? "（缓存）" : ""}`);
    const providers = { kimi: "Kimi Code", antigravity: "Antigravity", zcode: "ZCode", devin: "Devin" };
    for (const [source, name] of Object.entries(providers)) {
      for (const window of d[source]?.quota?.windows || []) {
        const value = window.notStarted ? "未生效" : window.expired ? "待更新" : quotaText(window);
        const cached = d[source].subscription?.cached || window.cached ? "（缓存）" : "";
        parts.push(`${name} ${window.name} ${value}${cached}`);
      }
    }
    tray.setToolTip(parts.join(" · "));
  } else if (latest.error) {
    tray.setToolTip(`Cursor 额度 · ${latest.error}`);
  }
  tray.setContextMenu(trayMenu());
}

function createWindow() {
  const settings = loadSettings();
  const position = safeWindowPosition(settings);
  const initialDisplay = screen.getDisplayNearestPoint(position);
  const metrics = windowMetrics(settings, initialDisplay);
  const mode = windowModeOptions(settings);
  const size = { width: metrics.width, height: metrics.height };
  win = new BrowserWindow({
    ...size,
    ...position,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: true,
    skipTaskbar: mode.skipTaskbar,
    alwaysOnTop: mode.alwaysOnTop,
    hasShadow: true,
    show: false,
    backgroundColor: "#00000000",
    icon: appImage(64),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  presentationDisplayId = initialDisplay.id;
  win.on("blur", () => titlebarDrag.end());
  win.on("will-move", (event) => {
    if (dashboardFullscreen || win.isFullScreen()) event.preventDefault();
  });
  win.webContents.setZoomFactor(metrics.zoomFactor);
  win.setAlwaysOnTop(mode.alwaysOnTop, "floating");
  win.setOpacity(Math.min(1, Math.max(0.65, settings.opacity ?? 0.96)));
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.once("ready-to-show", () => { if (!process.argv.includes("--workbench-provider")) showWindow(); });
  win.on("move", () => broadcastWindowMotion(false));
  win.on("moved", () => {
    if (fullscreenMorph || fullscreenTransition) return;
    broadcastWindowMotion(true);
    persistBounds();
    const display = screen.getDisplayMatching(win.getBounds());
    if (display.id !== presentationDisplayId) applyWindowMode(loadSettings(), display);
  });
  win.on("enter-full-screen", () => {
    if (fullscreenRestoreTimer) clearTimeout(fullscreenRestoreTimer);
    fullscreenRestoreTimer = null;
    dashboardFullscreen = true;
    fullscreenTransition = false;
    win.setMovable(false);
    broadcastWindowState();
  });
  win.on("leave-full-screen", () => {
    dashboardFullscreen = false;
    win.setMovable(true);
    broadcastWindowState();
    scheduleWidgetRestore();
  });
  win.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    restoreSmartDock(false);
    win.hide();
    updateTray();
  });
  win.on("closed", () => {
    clearTimeout(fullscreenMorphTimer);
    fullscreenMorph = null;
    cancelDockAnimation();
    dockTransition = false;
    if (fullscreenRestoreTimer) clearTimeout(fullscreenRestoreTimer);
    fullscreenRestoreTimer = null;
    win = null;
  });
}

function broadcastWindowMotion(settled = false) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  const at = Date.now();
  if (!settled && at - lastWindowMotionAt < 16) return;
  lastWindowMotionAt = at;
  const [x, y] = win.getPosition();
  win.webContents.send("window-motion", { x, y, at, settled });
}

function persistBounds() {
  if (!win || fullscreenMorph || fullscreenTransition || win.isFullScreen() || smartDockState || dockTransition) return;
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    boundsSaveTimer = null;
    if (!win || win.isDestroyed() || fullscreenMorph || fullscreenTransition || win.isFullScreen()) return;
    const [x, y] = win.getPosition();
    saveSettings({ x, y });
  }, 180);
}

function cancelSmartDockTimer() {
  if (smartDockTimer) clearTimeout(smartDockTimer);
  smartDockTimer = null;
}

function cancelDockAnimation() {
  if (dockAnimationTimer) clearInterval(dockAnimationTimer);
  dockAnimationTimer = null;
}

function animateWindowBounds(target, duration = SMART_DOCK_DURATION, easing = "smooth") {
  cancelDockAnimation();
  if (!win || win.isDestroyed()) return;
  if (!duration) {
    dockTransition = true;
    win.setBounds(target, false);
    dockTransition = false;
    return;
  }
  const start = win.getBounds();
  const startedAt = Date.now();
  const ease = easing === "out"
    ? (value) => 1 - Math.pow(1 - value, 3)
    : (value) => -(Math.cos(Math.PI * value) - 1) / 2;
  dockTransition = true;
  const tick = () => {
    if (!win || win.isDestroyed()) {
      cancelDockAnimation();
      dockTransition = false;
      return;
    }
    const progress = Math.min(1, (Date.now() - startedAt) / duration);
    const value = ease(progress);
    const bounds = {};
    for (const key of ["x", "y", "width", "height"]) {
      bounds[key] = Math.round(start[key] + (target[key] - start[key]) * value);
    }
    win.setBounds(bounds, false);
    if (progress >= 1) {
      cancelDockAnimation();
      dockTransition = false;
    }
  };
  tick();
  dockAnimationTimer = setInterval(tick, 16);
}

function restoreSmartDock(animate = true) {
  cancelSmartDockTimer();
  cancelDockAnimation();
  if (!win || !smartDockState) return false;
  const state = smartDockState;
  smartDockState = null;
  const display = screen.getAllDisplays().find((item) => item.id === state.displayId)
    || screen.getDisplayMatching(state.restoreBounds);
  const area = display.workArea;
  const target = {
    ...state.restoreBounds,
    x: state.edge === "left"
      ? area.x + 8
      : area.x + area.width - state.restoreBounds.width - 8,
    y: Math.min(area.y + area.height - state.restoreBounds.height, Math.max(area.y, state.restoreBounds.y)),
  };
  animateWindowBounds(target, animate ? 180 : 0, "out");
  broadcastWindowState();
  return true;
}

function dockSmartWindow() {
  // WIP: 智能贴边有严重 bug，入口已关闭，暂不启用。
  return;
  smartDockTimer = null;
  const settings = loadSettings();
  if (!win || !win.isVisible() || smartDockState || dashboardFullscreen || win.isFullScreen() || settings.orbMode || !settings.smartDock) return;
  const bounds = win.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const area = display.workArea;
  const { edge, restoreBounds, dockedBounds } = smartDockBounds(bounds, area, SMART_DOCK_REVEAL);
  smartDockState = { edge, displayId: display.id, restoreBounds };
  saveSettings({ x: restoreBounds.x, y: restoreBounds.y });
  animateWindowBounds(dockedBounds, SMART_DOCK_DURATION, "smooth");
  broadcastWindowState();
}

function handlePointerPresence(present) {
  // WIP: 智能贴边有严重 bug，入口已关闭，暂不启用。
  if (present) {
    cancelSmartDockTimer();
    restoreSmartDock(true);
    return;
  }
  cancelSmartDockTimer();
}

function showWindow() {
  if (!win) return;
  restoreSmartDock(false);
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  updateTray();
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) {
    restoreSmartDock(false);
    win.hide();
  }
  else showWindow();
  updateTray();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function applyWindowMode(settings = loadSettings(), targetDisplay = null) {
  if (!win || fullscreenMorph || fullscreenTransition || dashboardFullscreen || win.isFullScreen()) return;
  restoreSmartDock(false);
  const display = targetDisplay || screen.getDisplayMatching(win.getBounds());
  const metrics = windowMetrics(settings, display);
  const mode = windowModeOptions(settings);
  const size = { width: metrics.width, height: metrics.height };
  const current = win.getBounds();
  const area = display.workArea;
  const maxX = area.x + Math.max(0, area.width - size.width);
  const maxY = area.y + Math.max(0, area.height - size.height);
  presentationDisplayId = display.id;
  win.setBounds({
    x: Math.min(maxX, Math.max(area.x, current.x)),
    y: Math.min(maxY, Math.max(area.y, current.y)),
    ...size,
  }, true);
  win.webContents.setZoomFactor(metrics.zoomFactor);
  win.setSkipTaskbar(mode.skipTaskbar);
  win.setAlwaysOnTop(mode.alwaysOnTop, "floating");
  broadcastWindowState();
}

function windowState() {
  const settings = loadSettings();
  const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const mode = windowModeOptions(settings, dashboardFullscreen);
  return {
    fullscreen: dashboardFullscreen,
    fullscreenTransition,
    uiScale: dashboardFullscreen ? 1 : windowMetrics(settings, display).zoomFactor,
    taskbarVisible: !mode.skipTaskbar,
    smartDocked: Boolean(smartDockState),
    dockEdge: smartDockState?.edge || null,
    shortcuts: shortcutStatus,
  };
}

function broadcastWindowState() {
  if (win && !win.webContents.isDestroyed()) win.webContents.send("window-state", windowState());
  updateTray();
}

function restoreWidgetWindow() {
  if (!win || !fullscreenRestore || win.isFullScreen()) return false;
  const settings = loadSettings();
  const display = screen.getDisplayMatching(fullscreenRestore.bounds);
  const metrics = windowMetrics(settings, display);
  const mode = windowModeOptions(settings);
  const size = { width: metrics.width, height: metrics.height };
  const targetBounds = {
    ...fullscreenRestore.bounds,
    ...(fullscreenRestore.zoomFactor ? {} : size),
  };
  win.setOpacity(Math.min(1, Math.max(0.65, settings.opacity ?? 0.96)));
  win.webContents.setZoomFactor(fullscreenRestore.zoomFactor || metrics.zoomFactor);
  win.setSkipTaskbar(mode.skipTaskbar);
  win.setAlwaysOnTop(mode.alwaysOnTop, "floating");
  presentationDisplayId = display.id;
  win.setResizable(false);
  win.setMaximizable(false);
  win.setMovable(true);
  win.setBounds(targetBounds, false);
  fullscreenRestore = null;
  fullscreenTransition = false;
  showWindow();
  return true;
}

function scheduleWidgetRestore(attempt = 0) {
  if (fullscreenRestoreTimer) clearTimeout(fullscreenRestoreTimer);
  fullscreenRestoreTimer = setTimeout(() => {
    fullscreenRestoreTimer = null;
    if (!win || !fullscreenRestore) return;
    if (restoreWidgetWindow()) {
      broadcastWindowState();
      return;
    }
    if (attempt < 40) scheduleWidgetRestore(attempt + 1);
  }, 75);
}

function prepareFullscreenMorph(force) {
  if (!win || fullscreenMorph || fullscreenTransition) return null;
  const current = dashboardFullscreen || win.isFullScreen();
  const next = typeof force === "boolean" ? force : !current;
  if (next === current) return null;
  titlebarDrag.end();
  const settings = loadSettings();
  const display = screen.getDisplayMatching(win.getBounds());
  const widgetBounds = current ? fullscreenRestore?.bounds : win.getBounds();
  if (!widgetBounds) return null;
  const widgetDisplay = screen.getDisplayMatching(widgetBounds);
  const metrics = windowMetrics(settings, widgetDisplay);
  fullscreenMorph = {
    id: ++fullscreenMorphId, fullscreen: next, stage: display.bounds,
    widget: { ...widgetBounds },
    zoom: current ? (fullscreenRestore.zoomFactor || metrics.zoomFactor) : win.webContents.getZoomFactor(),
  };
  if (next) fullscreenRestore = { bounds: widgetBounds, zoomFactor: fullscreenMorph.zoom };
  fullscreenTransition = true;
  win.setMovable(false);
  // Recover even if the renderer reloads or a transition is interrupted.
  fullscreenMorphTimer = setTimeout(() => {
    if (fullscreenMorph) finishFullscreenMorph(fullscreenMorph.id).catch(console.error);
  }, 5000);
  return fullscreenMorph;
}

function stageFullscreenMorph(id) {
  if (!win || fullscreenMorph?.id !== id) throw new Error("全屏动画已失效");
  if (fullscreenMorph.fullscreen) {
    win.setResizable(true);
    win.setSkipTaskbar(false);
    win.webContents.setZoomFactor(1);
    win.setBounds(fullscreenMorph.stage, false);
    win.setOpacity(1);
  }
  return true;
}

async function finishFullscreenMorph(id) {
  if (!win || fullscreenMorph?.id !== id) return windowState();
  const plan = fullscreenMorph;
  clearTimeout(fullscreenMorphTimer);
  fullscreenMorphTimer = null;
  fullscreenTransition = false;
  toggleFullscreen(plan.fullscreen);
  // Commit only after the OS fullscreen event AND widget bounds restoration.
  for (let attempt = 0; win && fullscreenTransition && attempt < 200; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
  fullscreenMorph = null;
  return windowState();
}

function toggleFullscreen(force) {
  if (!win) return windowState();
  if (fullscreenTransition) return windowState();
  titlebarDrag.end();
  const currentlyFullscreen = dashboardFullscreen || win.isFullScreen();
  const next = typeof force === "boolean" ? force : !currentlyFullscreen;
  if (next === currentlyFullscreen) return windowState();
  fullscreenTransition = true;
  broadcastWindowState();
  if (next) {
    dashboardFullscreen = true;
    win.setMovable(false);
    broadcastWindowState();
    fullscreenRestore ||= { bounds: win.getBounds(), zoomFactor: win.webContents.getZoomFactor() };
    const mode = windowModeOptions(loadSettings(), true);
    win.setSkipTaskbar(mode.skipTaskbar);
    win.setAlwaysOnTop(mode.alwaysOnTop);
    win.webContents.setZoomFactor(1);
    win.setOpacity(1);
    win.setResizable(true);
    win.setMaximizable(true);
    showWindow();
    win.setFullScreen(true);
  } else {
    if (win.isFullScreen()) {
      win.setFullScreen(false);
      scheduleWidgetRestore();
    } else {
      dashboardFullscreen = false;
      broadcastWindowState();
      scheduleWidgetRestore();
    }
  }
  return windowState();
}

function applySettings(partial) {
  const clean = { ...(partial || {}) };
  if ("intervalMs" in clean) clean.intervalMs = clampInterval(clean.intervalMs);
  if (clean.orbMode === true) clean.compact = false;
  if (clean.compact === true) clean.orbMode = false;
  // WIP: 智能贴边、额度提醒有严重 bug，入口已关闭，忽略外部开启。
  clean.smartDock = false;
  clean.quotaAlerts = false;
  if (clean.smartDock === false || "compact" in clean || "orbMode" in clean || "orbDisplayMode" in clean || "orbPoolCombined" in clean) restoreSmartDock(false);
  const next = saveSettings(clean);
  if ("compact" in clean || "orbMode" in clean || "orbDisplayMode" in clean || "orbPoolCombined" in clean) applyWindowMode(next);
  if ("openAtLogin" in clean) app.setLoginItemSettings({ openAtLogin: Boolean(next.openAtLogin) });
  if ("intervalMs" in clean) startPoll();
  if ("agentOverlay" in clean) agentOverlayHost.sync(next);
  if (win) win.webContents.send("settings", next);
  updateTray();
  return next;
}

function pull(forcePricing = false, sources = null, background = false) {
  return refreshScheduler.request({ forcePricing, sources, background });
}

async function performPull({ forcePricing = false, sources = null } = {}) {
  latest = { ...latest, loading: true };
  if (win) win.webContents.send("snapshot", latest);
  activePull = (async () => {
    try {
      const data = await runDataTask("fetch-snapshot", { forcePricing, sources });
      latest = { ok: true, loading: false, refreshing: false, data, error: null, fetchedAt: data.fetchedAt };
    } catch (err) {
      latest = {
        ok: false,
        loading: false,
        data: latest.data || null,
        error: err.message || String(err),
        fetchedAt: latest.fetchedAt || latest.data?.fetchedAt || null,
      };
    } finally {
      activePull = null;
    }
    if (win) win.webContents.send("snapshot", latest);
    if (latest.ok) checkQuotaAlerts(latest.data);
    updateTray();
    return latest;
  })();
  return activePull;
}

function startPoll() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => pull(), clampInterval(loadSettings().intervalMs));
}

function startCodexWatch() {
  try { codexWatcher?.close(); } catch {}
  codexWatcher = null;
  try {
    codexWatcher = fs.watch(codexHomePath(), { persistent: false }, (_event, filename) => {
      const changed = String(filename || "").replaceAll("\\", "/");
      // SQLite readers update SHM locks too; watching SHM creates a refresh loop.
      if (!/(^|\/)logs_2\.sqlite(?:-wal)?$/.test(changed) || codexRefreshTimer) return;
      codexRefreshTimer = setTimeout(() => {
        codexRefreshTimer = null;
        pull(false, ["codex"], true).catch(() => {});
      }, 4000);
    });
  } catch {
    // The regular polling loop remains available when the Codex directory cannot be watched.
  }
}

function startClaudeWatch() {
  for (const watcher of claudeWatchers) { try { watcher.close(); } catch {} }
  claudeWatchers = [];
  const watched = [
    ...claudeProjectDirs().map((dir) => [dir, true, (name) => name.endsWith(".jsonl"), "claude"]),
    // The desktop app rewrites its plan usage samples every 15 minutes.
    [claudeAppDataDir(), false, (name) => name === "plan-usage-history.json", "claude"],
    [require('./antigravity-usage.cjs').conversationsPath(), false, name => /\.db(?:-wal)?$/.test(name), 'antigravity'],
    [path.join(require('./antigravity.cjs').homePath(), 'daemon'), false, name => /^hub_\d+\.json$/.test(name), 'antigravity'],
    [require('./antigravity.cjs').appDataPath(), false, name => ['app_storage.json', 'credential-user-scope'].includes(name), 'antigravity'],
    [path.dirname(zcodeUsage.credentialsFile()), false, () => true, "zcode"],
    [path.dirname(zcodeUsage.sessionsFile()), false, name => name === path.basename(zcodeUsage.sessionsFile()) || name === `${path.basename(zcodeUsage.sessionsFile())}-wal`, "zcode"],
    [path.dirname(kimiUsage.credentialsFile()), false, () => true, "kimi"],
    [kimiUsage.sessionsDir(), true, (name) => name.endsWith("wire.jsonl"), "kimi"],
    [path.dirname(devinCredentialsFile()), false, (name) => name === path.basename(devinCredentialsFile()), "devin"],
    [path.dirname(devinSessionsFile()), false, (name) => name === path.basename(devinSessionsFile()) || name === `${path.basename(devinSessionsFile())}-wal`, "devin"],
    [path.dirname(statuslinePath()), false, (name) => name === path.basename(statuslinePath()), "claude"],
  ];
  for (const [dir, recursive, relevant, source] of watched) {
    try {
      claudeWatchers.push(fs.watch(dir, { persistent: false, recursive }, (_event, filename) => {
        if (!relevant(String(filename || ""))) return;
        changedClaudeSources.add(source);
        if (claudeRefreshTimer) return;
        // Transcripts grow on every streamed message; throttle rather than debounce.
        claudeRefreshTimer = setTimeout(() => {
          claudeRefreshTimer = null;
          const sources = [...changedClaudeSources];
          changedClaudeSources.clear();
          pull(false, sources, true).catch(() => {});
        }, 4000);
      }));
    } catch {
      // The regular polling loop still picks up Claude Code transcripts.
    }
  }
}

app.whenReady().then(() => {
  if (!workbenchPrimaryInstance) return;
  app.setAppUserModelId("com.captgyrfalcon.cursor-usage-widget");
  createTray();
  createWindow();
  taskbarMeters = createTaskbarMeters({ nativeDirectory: path.join(app.getPath('userData'), 'native'),
    getSnapshot: () => latest, getSettings: loadSettings, showWindow,
    showMenu: (point) => popupTrayMenu(point),
    onStatus: state => console.info('Taskbar host:', JSON.stringify(state)) });
  registerGlobalShortcuts();
  createDataWorker();
  // WORKBENCH_USAGE_PROVIDER: serve existing native data without window commands.
  require("./workbench-provider.cjs").startWorkbenchProvider({directory:app.getPath("userData"),getSnapshot:()=>latest,runTask:runDataTask,livePoints:require("./quota-timeline.cjs").livePointsFromSnapshot}).then(provider=>app.once("before-quit",()=>provider.close())).catch(()=>console.error("Workbench usage provider unavailable"));
  app.setLoginItemSettings({ openAtLogin: Boolean(loadSettings().openAtLogin) });
  startPoll();
  agentOverlayHost.sync(loadSettings());
  startCodexWatch();
  startClaudeWatch();
  pull();
  screen.on("display-metrics-changed", () => applyWindowMode(loadSettings()));
});

app.on("activate", () => showWindow());
app.on("window-all-closed", () => {
  // The notification-area icon owns the app lifecycle on Windows.
});
app.on("before-quit", () => {
  isQuitting = true;
  refreshScheduler.dispose();
  taskbarMeters?.dispose();
  agentOverlayHost.dispose();
  clearInterval(pollTimer);
  clearTimeout(codexRefreshTimer);
  try { codexWatcher?.close(); } catch {}
  clearTimeout(claudeRefreshTimer);
  for (const watcher of claudeWatchers) { try { watcher.close(); } catch {} }
  cancelSmartDockTimer();
  globalShortcut.unregisterAll();
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = null;
  stopDataWorker();
});

ipcMain.handle("get-snapshot", () => latest);
ipcMain.handle("refresh", () => pull());
ipcMain.handle("refresh-pricing", () => pull(true));
ipcMain.handle("get-settings", () => loadSettings());
ipcMain.handle("codex-verification", async (_event, action) => {
  if (!["status","sample","start","stop","export"].includes(action)) throw new Error("未知验证操作");
  const payload={action};
  if(action === "export") {
    const result=await dialog.showSaveDialog(win,{title:"导出 Codex 验证记录",defaultPath:"codex-verification.json",filters:[{name:"JSON",extensions:["json"]}]});
    if(result.canceled)return {canceled:true};
    payload.filePath=result.filePath;
  }
  return runDataTask("verification",payload);
});
ipcMain.handle("get-window-state", () => windowState());
ipcMain.handle("get-model-usage", (_event, range) => runDataTask("get-model-usage", { range }));
ipcMain.handle("get-receipt", (_event, payload) => runDataTask("get-receipt", payload));
ipcMain.handle("save-receipt", async (_event, payload) => {
  if (!/^data:image\/png;base64,/.test(payload?.image || "") || payload.image.length > 40_000_000) throw new Error("小票图片无效或过大");
  const result = await dialog.showSaveDialog(win, {
    title: "保存账单小票", defaultPath: `AI-${({ day: "日", week: "周", month: "月", year: "年" })[payload.period] || "日"}账单-${String(payload.date).replace(/[^0-9-]/g, "")}.png`,
    filters: [{ name: "PNG 图片", extensions: ["png"] }],
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  const bytes = Buffer.from(payload.image.slice("data:image/png;base64,".length), "base64");
  if (nativeImage.createFromBuffer(bytes).isEmpty()) throw new Error("无法读取小票图片");
  const temporary = `${result.filePath}.${require("node:crypto").randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(temporary, bytes, { flag: "wx" });
    await fs.promises.rename(temporary, result.filePath);
  } finally { await fs.promises.rm(temporary, { force: true }); }
  return { ok: true, path: result.filePath };
});
ipcMain.handle("get-trend-usage", (_event, payload) => runDataTask("get-trend-usage", payload));
ipcMain.handle("get-quota-timeline", (_event, payload) => runDataTask("get-quota-timeline", payload || {}));
ipcMain.handle("query-usage-events", (_event, payload) => runDataTask("query-usage-events", payload || {}));
ipcMain.handle("get-pricing-catalog", (_event, payload) => runDataTask("get-pricing-catalog", payload || {}));
let exporting = false;
ipcMain.handle("export-usage-events", async (_event, payload) => {
  if (!win) return { ok: false, error: "窗口未就绪" };
  if (exporting) return { ok: false, error: "已有导出正在进行" };
  if (!["csv", "json"].includes(payload?.kind)) return { ok: false, error: "不支持的导出格式" };
  exporting = true;
  try {
    const kind = payload.kind;
    const source = ["cursor", "codex", "claude", "deepseek", "devin", "kimi", "zcode", "antigravity"].includes(payload.source) ? payload.source : "all";
    const query = String(payload.query || "");
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    const result = await dialog.showSaveDialog(win, {
      defaultPath: `usage-events-${stamp}.${kind}`,
      filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    return await runDataTask("export-usage-events", { filePath: result.filePath, kind, source, query });
  } catch (error) {
    return { ok: false, error: error.message || "导出失败" };
  } finally { exporting = false; }
});
ipcMain.handle("toggle-fullscreen", (_event, force) => toggleFullscreen(force));
ipcMain.handle("prepare-fullscreen-morph", (_event, force) => prepareFullscreenMorph(force));
ipcMain.handle("stage-fullscreen-morph", (_event, id) => stageFullscreenMorph(id));
ipcMain.handle("finish-fullscreen-morph", (_event, id) => finishFullscreenMorph(id));
ipcMain.on("titlebar-drag", (event, phase) => {
  if (!win || event.sender !== win.webContents) return;
  if (phase === "start") titlebarDrag.start();
  else if (phase === "move") titlebarDrag.move();
  else if (phase === "end") { titlebarDrag.end(); persistBounds(); }
});
ipcMain.handle("save-settings", (_event, partial) => applySettings(partial));
ipcMain.handle("pointer-presence", (_event, present) => handlePointerPresence(Boolean(present)));
ipcMain.handle("set-opacity", (_event, value) => {
  const opacity = Math.min(1, Math.max(0.65, Number(value) || 0.96));
  if (win) win.setOpacity(opacity);
  return opacity;
});
ipcMain.handle("hide-window", () => {
  if (win) {
    restoreSmartDock(false);
    win.hide();
  }
  updateTray();
});
ipcMain.handle("open-dashboard", () => shell.openExternal("https://cursor.com/dashboard/spending"));
ipcMain.handle("quit", () => quitApp());

app.on("web-contents-created", (_event, contents) => {
  contents.on("context-menu", () => trayMenu().popup({ window: win }));
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
});

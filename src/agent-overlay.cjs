"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen } = require("electron");
const { buildAgentTracker } = require("../scripts/build-agent-overlay.cjs");
const { chipModel, CHIP_MARGIN, parseTrackerLine, placeChip, shouldShowChip } = require("./agent-overlay-layout.cjs");
const { collectQuota } = require("../extensions/cursor-quota-status/quota.cjs");
const { cursorFetch, readCursorSession } = require("../extensions/cursor-quota-status/client.cjs");

const REFRESH_MS = 60_000;

function startAgentOverlay({ onExit, preview = false }) {
  let timer, retry, registered = false;
  let quitting = false;
  let chip;
  let tray;
  let tracker;
  let lastTarget = { found: false };
  let lastQuota = null;
  let quotaPending = null;

  function appIcon() {
    const ico = nativeImage.createFromPath(path.join(__dirname, "assets", "app-icon.ico"));
    return ico.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, "assets", "app-icon.png")) : ico;
  }

  function sendState(state) {
    if (chip && !chip.isDestroyed()) chip.webContents.send("state", state);
  }

  let sentLayout = "";

  function sendLayout(model) {
    if (!tracker || tracker.killed || !tracker.stdin.writable) return;
    const width = model?.width || 332;
    const height = model?.height || 48;
    const line = `size ${width} ${height} ${CHIP_MARGIN}\n`;
    if (line === sentLayout) return;
    sentLayout = line;
    tracker.stdin.write(line);
  }

  function publishQuota() {
    if (quitting) return;
    const model = lastQuota?.view ? chipModel(lastQuota.view, { stale: lastQuota.stale }) : {
      stale: false, width: 332, height: 48, pools: [], message: lastQuota?.message || "额度 …",
    };
    sendState(model);
    if (tray) tray.setToolTip(model.pools.length ? model.pools.map((pool) => `${pool.label} ${pool.text}`).join(" · ") : "额度贴片");
    sendLayout(model);
    place(lastTarget, model);
    return model;
  }

  function chipHwnd() {
    if (!chip || chip.isDestroyed()) return null;
    const handle = chip.getNativeWindowHandle();
    if (!handle?.length) return null;
    const value = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
    return value.toString();
  }

  function attachToCursor() {
    const hwnd = chipHwnd();
    if (!hwnd || !tracker || tracker.killed || !tracker.stdin.writable) return;
    tracker.stdin.write(`attach ${hwnd}\n`);
    sendLayout(lastQuota?.view ? chipModel(lastQuota.view, { stale: lastQuota.stale }) : null);
  }

  function place(target, model = null) {
    if (!chip || chip.isDestroyed()) return;
    const size = model || (lastQuota?.view ? chipModel(lastQuota.view, { stale: lastQuota.stale }) : { width: 332, height: 48, pools: [] });
    if (!shouldShowChip(target)) {
      if (chip.isVisible()) chip.hide();
      return;
    }
    const frame = screen.screenToDipRect(chip, {
      x: target.x, y: target.y, width: target.width, height: target.height,
    });
    const bounds = placeChip(frame, size);
    if (!bounds) {
      if (chip.isVisible()) chip.hide();
      return;
    }
    chip.setBounds(bounds);
    if (!chip.isVisible() || target.restored) chip.showInactive();
  }

  async function refreshQuota() {
    if (quotaPending) return quotaPending;
    quotaPending = (async () => {
      let session;
      try { session = readCursorSession(); }
      catch (error) {
        lastQuota = { message: error.message || "Cursor 未登录" };
        publishQuota();
        return;
      }
      if (lastQuota?.accountKey && lastQuota.accountKey !== session.accountKey) lastQuota = null;
      try {
        const view = await collectQuota(session, cursorFetch);
        lastQuota = { accountKey: session.accountKey, view, stale: false };
      } catch (error) {
        if (lastQuota?.accountKey === session.accountKey && lastQuota.view) lastQuota = { ...lastQuota, stale: true };
        else lastQuota = { message: error.message || "Cursor 额度查询失败" };
      }
      publishQuota();
    })().finally(() => { quotaPending = null; });
    return quotaPending;
  }

  function startTracker() {
    if (quitting) return;
    buildAgentTracker().then((exe) => {
      if (quitting) return;
      const child = spawn(exe, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      tracker = child;
      child.stderr.on("data", (chunk) => console.warn(String(chunk).slice(0, 300)));
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        const target = parseTrackerLine(line);
        if (!target) return;
        const restored = lastTarget.iconic === true && target.iconic === false;
        lastTarget = target;
        place({ ...target, restored });
      });
      child.stdin.on("error", () => {});
      sentLayout = "";
      attachToCursor();
      child.on("error", () => {});
      child.once("close", () => {
        lines.close();
        if (tracker === child) tracker = null;
        if (!quitting) retry = setTimeout(startTracker, 1000).unref();
      });
    }).catch((error) => {
      console.warn(error.message);
      if (!quitting) retry = setTimeout(startTracker, 5000).unref();
    });
  }

  function stopTracker() {
    const child = tracker;
    tracker = null;
    if (!child || child.killed) return;
    child.stdin.end();
    const kill = setTimeout(() => child.kill(), 1000);
    kill.unref?.();
    child.once("exit", () => clearTimeout(kill));
  }

  function createChip() {
    chip = new BrowserWindow({
      width: 332,
      height: 48,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      hasShadow: false,
      alwaysOnTop: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "agent-overlay-preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    chip.setAlwaysOnTop(false);
    chip.setMenuBarVisibility(false);
    chip.on("close", (event) => {
      if (quitting) return;
      event.preventDefault();
    });
  }

  function createTray() {
    tray = new Tray(appIcon());
    tray.setToolTip("额度贴片");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "立即刷新", click: () => { refreshQuota(); } },
      { label: "退出贴片", click: onExit },
    ]));
  }

  function dispose() {
    if (quitting) return;
    quitting = true;
    clearInterval(timer);
    clearTimeout(retry);
    if (registered) ipcMain.removeHandler("overlay:refresh");
    stopTracker();
    tray?.destroy();
    if (chip && !chip.isDestroyed()) chip.destroy();
  }

  try {
    createChip();
    ipcMain.handle("overlay:refresh", event => {
      if (!quitting && event.sender === chip.webContents) return refreshQuota();
    });
    registered = true;
    if (!preview) {
      createTray();
      chip.webContents.once("did-finish-load", publishQuota);
      chip.loadFile(path.join(__dirname, "renderer", "agent-overlay.html")).catch(() => {
        if (!quitting) onExit();
      });
      startTracker();
      refreshQuota();
      timer = setInterval(refreshQuota, REFRESH_MS).unref();
    }
    return { chip, sendState, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

module.exports = { startAgentOverlay };

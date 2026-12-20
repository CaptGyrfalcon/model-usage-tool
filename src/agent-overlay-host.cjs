"use strict";

const { spawn } = require("node:child_process");
const path = require("node:path");

function overlayAppDir() {
  return path.join(__dirname, "..", "overlay");
}

function createAgentOverlayHost({ startOverlay, execPath = process.execPath, env = process.env, spawnImpl = spawn } = {}) {
  let overlay = null;
  let child = null;
  function stop() {
    overlay?.dispose();
    overlay = null;
    const current = child;
    child = null;
    if (current && !current.killed) current.kill();
  }
  function sync(settings) {
    if (settings?.agentOverlay === false) {
      stop();
      return;
    }
    if (overlay || child) return;
    if (startOverlay) {
      try {
        overlay = startOverlay({ onExit: stop });
        return;
      } catch {
        // A failed chip initialization must not prevent widget startup.
        console.warn("额度贴片初始化失败，尝试独立运行");
      }
    }
    const childEnv = { ...env };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const current = spawnImpl(execPath, [overlayAppDir()], {
      env: childEnv,
      windowsHide: true,
      stdio: "ignore",
    });
    child = current;
    current.on("exit", () => { if (child === current) child = null; });
  }
  return { sync, dispose: stop, overlayAppDir };
}

module.exports = { createAgentOverlayHost, overlayAppDir };

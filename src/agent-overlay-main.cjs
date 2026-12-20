"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { chipModel } = require("./agent-overlay-layout.cjs");
const { startAgentOverlay } = require("./agent-overlay.cjs");

const preview = process.argv.find((arg) => arg.startsWith("--preview"));
const previewKind = preview === "--preview=one" ? "one" : preview ? "two" : null;
function settingsPath() {
  const appData = process.env.APPDATA || path.join(require("node:os").homedir(), "AppData", "Roaming");
  return path.join(appData, "cursor-usage-widget", "settings.json");
}

function overlayEnabled() {
  if (previewKind) return true;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    return settings.agentOverlay !== false;
  } catch {
    return true;
  }
}

async function runPreview({ chip, sendState }) {
  const { interpretQuota } = require("../extensions/cursor-quota-status/quota.cjs");
  const now = Date.now();
  const weekEnd = now + 7 * 86400000;
  const merged = previewKind === "one";
  const view = interpretQuota({
    plan: {
      isMerged: merged,
      planInfo: {
        planName: "Preview",
        billingCycleEnd: now + 20 * 86400000,
        ...(merged ? { includedUsagePeriod: "INCLUDED_USAGE_PERIOD_WEEKLY", includedUsageResetsAt: weekEnd } : {}),
      },
    },
    summary: { individualUsage: { plan: { autoPercentUsed: 25.125, apiPercentUsed: 10 } } },
    period: null,
    status: merged ? {
      availability: "available",
      weeklyIncludedStatus: { status: "metered" },
      weeklyIncludedUsage: {
        usedCents: 125, budgetCents: 5000,
        periodStart: new Date(now).toISOString(),
        resetsAt: new Date(weekEnd).toISOString(),
      },
    } : null,
  }, now);
  const model = chipModel(view);
  await chip.loadFile(path.join(__dirname, "renderer", "agent-overlay.html"));
  chip.setBounds({ x: 40, y: 40, width: model.width, height: model.height });
  chip.showInactive();
  await chip.webContents.executeJavaScript("document.fonts ? document.fonts.ready : Promise.resolve()");
  sendState(model);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const image = await chip.capturePage();
  const directory = path.join(__dirname, "..", "out", "agent-overlay");
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `preview-${previewKind}.png`);
  fs.writeFileSync(file, image.toPNG());
  console.log(file);
  console.log(model.pools.map((pool) => `${pool.label} ${pool.text}`).join(" | "));
}

let overlay;
if (!previewKind && !app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(async () => {
  app.setAppUserModelId("com.captgyrfalcon.cursor-agent-overlay");
  overlay = startAgentOverlay({ onExit: () => app.quit(), preview: Boolean(previewKind) });
  if (previewKind) {
    try { await runPreview(overlay); } finally { app.quit(); }
    return;
  }
  setInterval(() => { if (!overlayEnabled()) app.quit(); }, 1000).unref();
});

app.on("before-quit", () => overlay?.dispose());
app.on("window-all-closed", () => {});

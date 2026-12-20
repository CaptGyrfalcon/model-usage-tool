const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { interpretQuota } = require("../extensions/cursor-quota-status/quota.cjs");
const { buildAgentTracker } = require("../scripts/build-agent-overlay.cjs");
const {
  chipModel, isAgentsWindowTitle, parseTrackerLine, placeChip, shouldShowChip,
} = require("../src/agent-overlay-layout.cjs");
const { createAgentOverlayHost } = require("../src/agent-overlay-host.cjs");

const now = Date.UTC(2026, 9, 20, 12);

test("the sticker stays on a visible Cursor window without requiring focus", () => {
  assert.equal(isAgentsWindowTitle("Cursor Agents"), true);
  assert.equal(isAgentsWindowTitle(" Cursor Agents "), true);
  assert.equal(isAgentsWindowTitle("readme - Cursor"), false);
  assert.equal(isAgentsWindowTitle("Cursor Agents - notes"), false);
  const frame = { x: 100, y: 80, width: 1200, height: 800 };
  assert.deepEqual(placeChip(frame, { width: 228, height: 36 }, 12), { x: 1060, y: 832, width: 228, height: 36 });
  assert.deepEqual(placeChip(frame, { width: 300, height: 48 }), { x: 986, y: 818, width: 300, height: 48 });
  assert.equal(placeChip({ x: 0, y: 0, width: 100, height: 800 }, { width: 228, height: 36 }), null);
  assert.equal(shouldShowChip({ found: true, visible: true, foreground: false, iconic: false, cloaked: false }), true);
  assert.equal(shouldShowChip({ found: true, visible: false, foreground: true, iconic: false, cloaked: false }), false);
  assert.equal(shouldShowChip({ found: true, visible: true, foreground: true, iconic: true, cloaked: false }), false);
  assert.equal(shouldShowChip({ found: false }), false);
});

test("tracker lines keep geometry only and quota text keeps two decimal places", () => {
  const parsed = parseTrackerLine('{"type":"target","found":true,"visible":true,"foreground":false,"iconic":false,"cloaked":false,"x":1,"y":2,"width":3,"height":4,"hwnd":"123","title":"Cursor Agents"}');
  assert.equal(parsed.hwnd, "123");
  assert.equal(parsed.title, undefined);
  assert.equal(JSON.stringify(parsed).includes("Cursor Agents"), false);
  assert.deepEqual(parseTrackerLine('{"type":"target","found":false,"title":"secret"}'), { found: false });
  assert.equal(parseTrackerLine("not-json"), null);
  const legacy = interpretQuota({
    plan: { isMerged: false, planInfo: { planName: "Pro", billingCycleEnd: now + 1000 } },
    summary: { individualUsage: { plan: { autoPercentUsed: 25.125, apiPercentUsed: 10 } } },
    period: null,
  }, now);
  const model = chipModel(legacy);
  assert.equal(model.pools.map((pool) => `${pool.label} ${pool.text}`).join(" | "), "一方 74.8750% | 三方 90.0000%");
  assert.deepEqual(model.pools[0].whole, "74");
  assert.deepEqual(model.pools[0].fraction, ".8750%");
  assert.equal(model.width, 620);
  const merged = interpretQuota({
    plan: { isMerged: true, planInfo: { planName: "X", includedUsagePeriod: "INCLUDED_USAGE_PERIOD_WEEKLY", includedUsageResetsAt: now + 1000 } },
    summary: { individualUsage: { plan: { apiPercentUsed: 99 } } },
    period: { planUsage: { autoPercentUsed: 10 } },
    status: null,
  }, now);
  const single = chipModel(merged);
  assert.equal(single.pools.length, 1);
  assert.equal(single.pools[0].text, "90.0000%");
  assert.equal(single.pools[0].whole, "90");
  assert.equal(single.pools[0].fraction, ".0000%");
  assert.match(single.pools[0].tooltip, /剩余 90\.0000%/);
  assert.equal(single.width, 332);
});

test("window tracker matches the Agents title and does not print it", async () => {
  const exe = await buildAgentTracker();
  const match = (title) => execFileSync(exe, ["--match", title], { encoding: "utf8", windowsHide: true }).trim();
  assert.equal(match("Cursor Agents"), "yes");
  assert.equal(match("notes - Cursor"), "yes");
  assert.equal(match(""), "no");
  assert.equal(match("额度贴片"), "no");
  const snapshot = JSON.parse(execFileSync(exe, ["--once"], { encoding: "utf8", windowsHide: true }).trim());
  assert.equal(snapshot.type, "target");
  assert.equal(typeof snapshot.found, "boolean");
  assert.equal(Object.hasOwn(snapshot, "title"), false);
  assert.doesNotMatch(JSON.stringify(snapshot), /Cursor Agents|@|eyJ/);
  if (snapshot.found) {
    assert.equal(snapshot.width > 0 && snapshot.height > 0, true);
    assert.equal(typeof snapshot.foreground, "boolean");
  }
});

test("a shared overlay exits independently and can be re-enabled without launching another Electron", () => {
  let starts = 0, stops = 0, exit;
  const host = createAgentOverlayHost({
    startOverlay({ onExit }) {
      starts++;
      exit = onExit;
      return { dispose() { stops++; } };
    },
    spawnImpl: () => assert.fail("unexpected Electron child"),
  });
  host.sync({});
  host.sync({ agentOverlay: true });
  assert.equal(starts, 1);
  exit();
  assert.equal(stops, 1);
  host.sync({ agentOverlay: true });
  host.sync({ agentOverlay: false });
  host.dispose();
  assert.deepEqual([starts, stops], [2, 2]);
});

test("standalone mode launches one overlay process and stops it when disabled", () => {
  const launches = [];
  const host = createAgentOverlayHost({
    execPath: "electron.exe",
    env: { ELECTRON_RUN_AS_NODE: "1", PATH: "x" },
    spawnImpl: (command, args, options) => {
      launches.push({ command, args, runAsNode: options.env.ELECTRON_RUN_AS_NODE, path: options.env.PATH });
      return { killed: false, kill() { this.killed = true; }, on() {} };
    },
  });
  host.sync({ agentOverlay: true });
  host.sync({ agentOverlay: true });
  assert.equal(launches.length, 1);
  assert.equal(launches[0].runAsNode, undefined);
  assert.equal(launches[0].path, "x");
  assert.match(launches[0].args[0], /overlay$/);
  host.sync({ agentOverlay: false });
  host.sync({ agentOverlay: true });
  assert.equal(launches.length, 2);
});

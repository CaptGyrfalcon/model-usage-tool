const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const accounting = require("../src/codex-accounting.cjs");
const { CodexUsageScanner } = require("../src/codex.cjs");
const { builtInSnapshot, modelKey, priceEvent } = require("../src/pricing.cjs");
const { flattenPricingSnapshot } = require("../src/pricing-table.cjs");
const { UsageHistory } = require("../src/history.cjs");
const { buildModelBreakdowns } = require("../src/lib.cjs");
const { getReceipt } = require("../src/receipt.cjs");

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test("GPT-6.1 Terra uses the fitted 2.8x and 7x rates for all components", () => {
  const oldSnapshot = { models: {}, modelsBySource: { codex: {}, cursor: {} } };
  const catalog = accounting.catalog(oldSnapshot);
  const sol = catalog.modelsBySource.codex["gpt-6.1-sol"];
  const terra = catalog.modelsBySource.codex["gpt-6.1-terra"];
  for (const speed of ["standard", "fast"]) {
    for (const context of ["short", "long"]) {
      for (const component of ["input", "cacheRead", "cacheWrite", "output"]) {
        close(terra[speed][context][component], sol[speed][context][component] * 0.7);
      }
    }
  }
  assert.deepEqual(terra.standard.short, { input: 2.8, cacheRead: 0.14, cacheWrite: 3.5, output: 14 });
  for (const [key, value] of Object.entries({ input: 7, cacheRead: 0.35, cacheWrite: 8.75, output: 35 })) close(terra.fast.short[key], value);
  assert.equal(catalog.modelsBySource.cursor["gpt-6.1-terra"], undefined);
  const rows = flattenPricingSnapshot(catalog, { source: "codex" }).filter(row => row.model === "gpt-6.1-terra");
  assert.equal(rows.length, 4);
  assert.ok(rows.some(row => row.speed === "fast" && row.context === "long" && Math.abs(row.output - 52.5) < 1e-8));
  assert.match(catalog.note, /GPT-6\.1 Terra.*用户假设/);

  const event = { source: "codex", model: "gpt-6.1-terra", input: 10_000, cacheRead: 20_000,
    cacheWrite: 1_000, output: 1_000, fast: false, fastKnown: true };
  for (const change of [
    {}, { fast: true }, { fast: true, fastKnown: false },
    { input: 251_000 }, // 272,000 including caches
    { input: 251_001 }, // 272,001 including caches
    { input: 100_000, cacheRead: 200_000, cacheWrite: 10_000, output: 10_000, fast: true },
  ]) {
    const current = { ...event, ...change };
    const priced = priceEvent(current, oldSnapshot);
    const solPriced = priceEvent({ ...current, model: "gpt-6.1-sol" }, oldSnapshot);
    for (const key of ["inputCostCents", "cacheReadCostCents", "cacheWriteCostCents", "outputCostCents",
      "equivalentCostCents", "quotaEquivalentCostCents"]) close(priced[key], solPriced[key] * 0.7);
    assert.ok(priced.pricingStatus.startsWith(accounting.GPT61_TERRA_VERSION));
  }
  close(priceEvent(event, oldSnapshot).equivalentCostCents, 4.83);
  close(priceEvent({ ...event, fast: true }, oldSnapshot).equivalentCostCents, 12.075);
  close(priceEvent({ ...event, fast: true, fastKnown: false }, oldSnapshot).equivalentCostCents, 4.83);
  const atBoundary = priceEvent({ ...event, input: 251_000 }, oldSnapshot);
  const aboveBoundary = priceEvent({ ...event, input: 251_001 }, oldSnapshot);
  close(atBoundary.inputCostCents, 70.28);
  close(aboveBoundary.inputCostCents, 140.56056);
  assert.equal(modelKey("gpt-6.1-terra-high-fast"), "gpt-6.1-terra");
  assert.equal(priceEvent({ ...event, model: "gpt-6.1-terra-extra" }, oldSnapshot).pricingStatus, "unavailable");
  assert.equal(priceEvent({ ...event, source: "cursor" }, oldSnapshot).pricingStatus, "unavailable");
});

test("Terra backfill only prices missing Codex costs and invalidates cached summaries", () => {
  class Fixture extends UsageHistory { migrateLegacyHistory() {} }
  const history = new Fixture(":memory:");
  try {
    const base = { source: "codex", model: "gpt-6.1-terra", timestamp: 1000, effort: "high",
      input: 10_000, cacheRead: 20_000, cacheWrite: 1_000, output: 1_000, reasoning: 200,
      fast: false, fastKnown: true, pricingStatus: "unavailable" };
    history.upsertEvents([
      { ...base, eventKey: "standard" },
      { ...base, eventKey: "fast", model: "gpt-6.1-terra-high-fast", fast: true },
      { ...base, eventKey: "unknown", fast: true, fastKnown: false },
      { ...base, eventKey: "long", input: 100_000, cacheRead: 200_000, cacheWrite: 10_000, output: 10_000, fast: true },
      { ...base, eventKey: "locked", equivalentCostCents: 123, quotaEquivalentCostCents: 123, pricingStatus: "locked" },
      { ...base, eventKey: "different-model", model: "gpt-6.1-terra-extra" },
      { ...base, source: "cursor", eventKey: "other-source" },
      { ...base, eventKey: "other-model", model: "gpt-6.1-sol" },
    ]);
    const before = history.getEvents({ sources: "codex", start: 0, end: 2000 });
    const preserved = Object.fromEntries(["locked", "different-model", "other-model"].map(key => [key, history.getEvent("codex", key)]));
    const otherSource = history.getEvent("cursor", "other-source");
    assert.equal(history.backfillUnpricedCodexModel(builtInSnapshot(), "gpt-6.1-terra"), 4);
    const after = history.getEvents({ sources: "codex", start: 0, end: 2000 });
    assert.equal(before.length, after.length);
    for (const [key, cost] of [["standard", 4.83], ["fast", 12.075], ["unknown", 4.83], ["long", 224]]) {
      const original = before.find(row => row.eventKey === key);
      const updated = after.find(row => row.eventKey === key);
      close(updated.equivalentCostCents, cost);
      close(updated.quotaEquivalentCostCents, cost);
      assert.ok(updated.pricingStatus.startsWith(`first-import-${accounting.GPT61_TERRA_VERSION}`));
      for (const field of ["timestamp", "model", "input", "cacheRead", "cacheWrite", "output", "reasoning", "effort", "fast", "fastKnown", "tierSource", "pricingSnapshotId"]) {
        assert.equal(updated[field], original[field], `${key}: ${field}`);
      }
    }
    for (const [key, original] of Object.entries(preserved)) assert.deepEqual(history.getEvent("codex", key), original);
    assert.deepEqual(history.getEvent("cursor", "other-source"), otherSource);
    assert.equal(history.backfillUnpricedCodexModel(builtInSnapshot(), "gpt-6.1-terra"), 0);
  } finally { history.close(); }
});


test("Terra repricing updates only its history, invalidates summaries, and uses the requested backup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-terra-reprice-"));
  const backupDir = path.join(dir, "backups");
  fs.mkdirSync(backupDir);
  const backupPath = path.join(backupDir, "before.sqlite");
  class Fixture extends UsageHistory { migrateLegacyHistory() {} }
  const history = new Fixture(path.join(dir, "history.sqlite"));
  try {
    const base = { source: "codex", model: "gpt-6.1-terra", timestamp: 1000, effort: "high",
      input: 10_000, cacheRead: 20_000, cacheWrite: 1_000, output: 1_000, reasoning: 200,
      fast: false, fastKnown: true, equivalentCostCents: 3.45, quotaEquivalentCostCents: 3.45,
      pricingStatus: "old-terra" };
    history.upsertEvents([
      { ...base, eventKey: "standard" },
      { ...base, eventKey: "fast", model: "gpt-6.1-terra-high-fast", fast: true, equivalentCostCents: 8.625, quotaEquivalentCostCents: 8.625 },
      { ...base, eventKey: "unknown", fastKnown: false },
      { ...base, eventKey: "other", model: "gpt-6.1-sol", equivalentCostCents: 999, quotaEquivalentCostCents: 999 },
      { ...base, source: "cursor", eventKey: "cursor", equivalentCostCents: 888, quotaEquivalentCostCents: 888 },
    ]);
    const before = Object.fromEntries(["standard", "fast", "unknown", "other"].map(key => [key, history.getEvent("codex", key)]));
    const cursor = history.getEvent("cursor", "cursor");
    const totalBefore = history.dailyModelUsage(0, 2000).find(row => row.source === "codex" && row.model === "gpt-6.1-terra").costCents;
    const result = history.applyCodexAccounting(builtInSnapshot(), {
      version: accounting.GPT61_TERRA_VERSION, model: "gpt-6.1-terra", backupPath,
    });
    assert.equal(result.updated, 3);
    assert.equal(result.backupPath, backupPath);
    assert.ok(fs.existsSync(backupPath));
    const backup = new (require("node:sqlite").DatabaseSync)(backupPath, { readOnly: true });
    try {
      assert.equal(backup.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      close(backup.prepare("SELECT equivalent_cost_cents FROM usage_events WHERE source='codex' AND event_key='standard'").get().equivalent_cost_cents, 3.45);
    } finally { backup.close(); }
    for (const [key, cost] of [["standard", 4.83], ["fast", 12.075], ["unknown", 4.83]]) {
      const after = history.getEvent("codex", key);
      close(after.equivalentCostCents, cost);
      close(after.quotaEquivalentCostCents, cost);
      assert.ok(after.pricingStatus.startsWith(accounting.GPT61_TERRA_VERSION));
      for (const field of ["timestamp", "model", "input", "cacheRead", "cacheWrite", "output", "reasoning", "effort", "fast", "fastKnown", "tierSource"])
        assert.equal(after[field], before[key][field], key + ": " + field);
    }
    assert.deepEqual(history.getEvent("codex", "other"), before.other);
    assert.deepEqual(history.getEvent("cursor", "cursor"), cursor);
    const totalAfter = history.dailyModelUsage(0, 2000).find(row => row.source === "codex" && row.model === "gpt-6.1-terra").costCents;
    assert.ok(totalAfter > totalBefore);
    assert.equal(history.applyCodexAccounting(builtInSnapshot(), {
      version: accounting.GPT61_TERRA_VERSION, model: "gpt-6.1-terra", backupPath,
    }).alreadyApplied, true);
  } finally {
    history.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Codex Terra session usage reaches history, model statistics, and receipt", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-terra-session-"));
  class Fixture extends UsageHistory { migrateLegacyHistory() {} }
  const history = new Fixture(":memory:");
  try {
    const sessions = path.join(dir, "sessions");
    fs.mkdirSync(sessions);
    const time = +new Date(2026, 9, 31, 12);
    const at = offset => new Date(time + offset * 1000).toISOString();
    const tokenEvent = (offset, total) => ({ timestamp: at(offset), type: "event_msg", payload: {
      type: "token_count", info: { total_token_usage: { input_tokens: total, cached_input_tokens: 40,
        output_tokens: 20, total_tokens: total + 20 }, last_token_usage: { input_tokens: 140,
        cached_input_tokens: 40, output_tokens: 20, total_tokens: 160 } },
    } });
    const records = [
      { timestamp: at(0), type: "session_meta", payload: { id: "synthetic-session" } },
      { timestamp: at(1), type: "turn_context", payload: { model: "gpt-6.1-terra", effort: "high", service_tier: "priority" } },
      tokenEvent(2, 140),
      { timestamp: at(3), type: "turn_context", payload: { model: "gpt-6.1-sol", effort: "medium", service_tier: "default" } },
      tokenEvent(4, 280),
    ];
    fs.writeFileSync(path.join(sessions, "rollout-test.jsonl"), records.map(row => JSON.stringify(row)).join("\n") + "\n");
    const scan = new CodexUsageScanner(dir).scan();
    assert.equal(scan.events.length, 2);
    assert.deepEqual(scan.events.map(row => [row.model, row.fast, row.fastKnown]), [
      ["gpt-6.1-terra", true, true], ["gpt-6.1-sol", false, true],
    ]);
    history.upsertEvents(scan.events.map(event => ({ ...event, ...priceEvent(event, builtInSnapshot()) })));
    const events = history.getEvents({ sources: "codex", start: time, end: time + 10_000 });
    const terra = events.find(row => row.model === "gpt-6.1-terra");
    const models = buildModelBreakdowns(events);
    const terraModel = models.coarse.find(row => row.name === terra.model);
    assert.equal(terraModel.label, "GPT 6.1 Terra");
    close(terraModel.costCents, terra.equivalentCostCents);
    const receipt = getReceipt(history, { date: "2026-10-31", source: "codex", period: "day" });
    const receiptRow = receipt.rows.find(row => row.label.includes("GPT 6.1 Terra"));
    assert.ok(receiptRow);
    close(receiptRow.costCents, terra.input * 2 / 10_000 + terra.output * 10 / 10_000 + terra.cacheRead * .1 / 10_000);
  } finally {
    history.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

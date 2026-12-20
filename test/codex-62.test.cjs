const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const accounting = require("../src/codex-accounting.cjs");
const { CodexUsageScanner } = require("../src/codex.cjs");
const { UsageHistory } = require("../src/history.cjs");
const { builtInSnapshot, priceEvent } = require("../src/pricing.cjs");
const { flattenPricingSnapshot } = require("../src/pricing-table.cjs");

const aliasStart = Date.parse("2026-11-17T16:00:00Z");
const aliasEnd = Date.parse("2026-11-19T16:00:00Z");
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test("Codex 6.2 rates and tier selection agree with the catalog and survive stale price snapshots", () => {
  const snapshot = builtInSnapshot();
  const series = [
    ["gpt-6.2-astra", { input: 11.2, cacheRead: 0.56, cacheWrite: 14, output: 56 }],
    ["gpt-6.2-sol", { input: 2.8, cacheRead: 0.14, cacheWrite: 3.5, output: 14 }],
  ];
  for (const [model] of series) {
    const wrong = { standard: { short: { input: 99, cacheRead: 99, cacheWrite: 99, output: 99 } } };
    snapshot.modelsBySource.codex[model] = wrong;
    snapshot.modelsBySource.cursor[model] = wrong;
  }
  const catalog = accounting.catalog(snapshot);
  const rows = flattenPricingSnapshot(catalog, { source: "codex" });
  for (const [model, standard] of series) {
    const event = { source: "codex", model, input: 251_000, cacheRead: 20_000,
      cacheWrite: 1_000, output: 1_000, fastKnown: true };
    const parts = { input: "inputCostCents", cacheRead: "cacheReadCostCents",
      cacheWrite: "cacheWriteCostCents", output: "outputCostCents" };
    for (const fast of [false, true]) {
      for (const long of [false, true]) {
        const current = { ...event, fast, input: event.input + Number(long) };
        const priced = priceEvent(current, snapshot);
        const row = rows.find(row => row.model === model && row.speed === (fast ? "fast" : "standard")
          && row.context === (long ? "long" : "default"));
        for (const [component, costKey] of Object.entries(parts)) {
          const rate = standard[component] * (fast ? 2 : 1) * (long ? (component === "output" ? 1.5 : 2) : 1);
          close(row[component], rate);
          close(priced[costKey], current[component] * rate / 10_000);
        }
        assert.equal(priced.equivalentCostCents, priced.quotaEquivalentCostCents);
        assert.equal(priced.pricingStatus, accounting.GPT62_VERSION);
      }
    }
    const unknown = priceEvent({ ...event, fast: true, fastKnown: false }, snapshot);
    close(unknown.equivalentCostCents, priceEvent(event, snapshot).equivalentCostCents);
    assert.equal(unknown.pricingStatus, `${accounting.GPT62_VERSION}-tier-unknown`);
    close(priceEvent({ ...event, source: "cursor" }, snapshot).inputCostCents, 251_000 * 99 / 10_000);
  }
  assert.equal(accounting.capacity("prolite", 10080, aliasEnd), 100_000);
});

test("Codex scanner reclassifies only the two Beijing dates and preserves legacy request keys", () => {
  const scanner = new CodexUsageScanner("unused");
  const state = {};
  const events = [];
  function parse(type, time, payload) {
    scanner.parseLine(JSON.stringify({ type, timestamp: new Date(time).toISOString(), payload }), state, "fixture", events);
  }
  parse("session_meta", aliasStart - 2000, { id: "session" });
  parse("turn_context", aliasStart - 1000, { model: "gpt-6-astra", effort: "high", service_tier: "priority" });
  for (const time of [aliasStart - 1, aliasStart, aliasEnd - 1, aliasEnd]) {
    parse("event_msg", time, { type: "token_count", info: { last_token_usage: {
      input_tokens: 20, cached_input_tokens: 10, output_tokens: 4, total_tokens: 24,
    } } });
  }
  assert.deepEqual(events.map(event => event.model), ["gpt-6-astra", "gpt-6.2-astra", "gpt-6.2-astra", "gpt-6-astra"]);
  assert.ok(events.every(event => event.eventKey.endsWith(":24:gpt-6-astra:high") && event.fast));
  assert.equal(accounting.modelForEvent("gpt-6-astra-preview", aliasStart), "gpt-6-astra-preview");
  const legacy = { ...events[1], model: "gpt-6-astra" };
  close(priceEvent(legacy, null).equivalentCostCents, priceEvent(events[1], null).equivalentCostCents);
});

test("Codex 6.2 migration backs up and reprices only the affected rows, including locked legacy Astra prices", () => {
  class FixtureHistory extends UsageHistory { migrateLegacyHistory() {} }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-62-migration-"));
  const backupPath = path.join(directory, "backup.sqlite");
  const snapshot = builtInSnapshot();
  let history;
  try {
    history = new FixtureHistory(path.join(directory, "history.sqlite"));
    const event = { source: "codex", model: "gpt-6-astra", timestamp: aliasStart,
      effort: "high", fast: true, fastKnown: true, serviceTier: "priority", tierSource: "response",
      input: 8_000, output: 200, cacheRead: 10_000, cacheWrite: 20, reasoning: 80,
      equivalentCostCents: 100, quotaEquivalentCostCents: 100, pricingStatus: "locked" };
    const rows = [
      { ...event, eventKey: "legacy", model: "gpt-6-astra-high-fast" },
      { ...event, eventKey: "unknown-speed", model: "gpt-6.2-astra", fastKnown: false },
      { ...event, eventKey: "sol", model: "gpt-6.2-sol", pricingStatus: "unavailable", equivalentCostCents: null },
      { ...event, eventKey: "before", timestamp: aliasStart - 1 },
      { ...event, eventKey: "after", timestamp: aliasEnd },
      { ...event, eventKey: "terra", model: "gpt-6.1-terra" },
      { ...event, eventKey: "cursor", source: "cursor" },
    ];
    history.upsertEvents(rows);
    const before = history.getEvents({ end: Number.MAX_SAFE_INTEGER });
    assert.ok(history.dailyModelUsage(aliasStart, aliasEnd).some(row => row.model === "gpt-6-astra-high-fast"));
    const migrate = () => history.applyCodexAccounting(snapshot, {
      version: accounting.GPT62_VERSION, model: accounting.GPT62_MODELS, backupPath,
    });
    assert.deepEqual(migrate(), { updated: 3, reclassified: 1, backupPath });
    assert.equal(migrate().alreadyApplied, true);
    assert.equal(history.getEvents({ end: Number.MAX_SAFE_INTEGER }).length, rows.length);
    const daily = history.dailyModelUsage(aliasStart, aliasEnd);
    assert.ok(daily.some(row => row.model === "gpt-6.2-astra-high-fast" && row.costCents > 0));
    assert.ok(!daily.some(row => row.model === "gpt-6-astra-high-fast"));
    const backup = new DatabaseSync(backupPath, { readOnly: true });
    try {
      assert.equal(backup.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n, rows.length);
      const old = backup.prepare("SELECT model, equivalent_cost_cents FROM usage_events WHERE event_key = 'legacy'").get();
      assert.equal(old.model, "gpt-6-astra-high-fast");
      assert.equal(old.equivalent_cost_cents, 100);
    } finally { backup.close(); }
    for (const prior of before) {
      const actual = history.getEvent(prior.source, prior.eventKey);
      if (!["legacy", "sol", "unknown-speed"].includes(prior.eventKey)) {
        assert.deepEqual(actual, prior);
        continue;
      }
      if (prior.eventKey === "legacy") assert.equal(actual.model, "gpt-6.2-astra-high-fast");
      for (const key of ["timestamp", "input", "output", "cacheRead", "cacheWrite", "reasoning",
        "effort", "serviceTier", "tierSource", "fast", "fastKnown", "count"]) assert.equal(actual[key], prior[key]);
      const expected = priceEvent(actual, snapshot);
      close(actual.equivalentCostCents, expected.equivalentCostCents);
      assert.equal(actual.quotaEquivalentCostCents, actual.equivalentCostCents);
      assert.equal(actual.pricingStatus, expected.pricingStatus);
    }
  } finally {
    history?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

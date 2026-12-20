const { test } = require("node:test");
const assert = require("node:assert/strict");
const { UsageHistory } = require("../src/history.cjs");
const { getReceipt } = require("../src/receipt.cjs");
const { buildModelUsage, getTrendUsage } = require("../src/lib.cjs");
const { builtInSnapshot, officialApiCatalog, officialApiPrice } = require("../src/pricing.cjs");
const { flattenPricingSnapshot } = require("../src/pricing-table.cjs");
const { parse } = require("../src/openai-api-pricing.cjs");

const table = (title, short, long) => `### ${title} pricing data
| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| gpt-6.2-sol | $${short} | $10 | $0.10 | $2.50 | $5 | $${long} | $15 | $0.20 | $5 | $10 |`;

test("official price parsing follows named columns and the explicit Standard and Fast tables", () => {
  const models = parse([table("Standard", 2, 4), table("Batch", 1, 2), table("Fast", 4, 8), table("Ultrafast", 6, 12)].join("\n"));
  const sol = models["gpt-6.2-sol"];
  assert.deepEqual(sol.standard.short, { input: 2, output: 10, cacheRead: .1, cacheWrite: 2.5, cacheWrite12h: 5 });
  assert.equal(sol.fast.long.input, 8);
  assert.equal(sol.fast.short.input, 4);
});

test("GPT-6.3 Astra uses OpenAI Standard and Fast rates on both sides of 272k including caches", () => {
  const catalog = officialApiCatalog(builtInSnapshot());
  const rows = flattenPricingSnapshot(catalog, { source: "codex" }).filter(row => row.model === "gpt-6.3-astra");
  assert.deepEqual(rows.map(r => [r.speed, r.context, r.input, r.output, r.cacheRead, r.cacheWrite, r.cacheWrite12h]), [
    ["standard", "default", 8, 40, .4, 10, 20],
    ["standard", "long", 16, 60, .8, 20, 40],
    ["fast", "default", 16, 80, .8, 20, 40],
    ["fast", "long", 32, 120, 1.6, 40, 80],
  ]);
  const event = { source: "codex", model: "gpt-6.3-astra", input: 250_000, cacheRead: 12_000,
    cacheWrite: 10_000, output: 10_000, fast: true, fastKnown: true };
  const price = changes => officialApiPrice({ ...event, ...changes }, null, null);
  assert.equal(price({ fastKnown: false }).equivalentCostCents, 250.48);
  assert.equal(price({}).equivalentCostCents, 500.96);
  assert.equal(price({ input: 250_001, fast: false }).equivalentCostCents, 480.9616);
  assert.equal(price({ input: 250_001 }).equivalentCostCents, 961.9232);
  assert.equal(price({ model: "gpt-6.3-astra-preview" }), null);
});

test("upgrading from v2 fills missing Astra API costs once and preserves locked prices and quotas", () => {
  const history = new UsageHistory(":memory:");
  try {
    const pricingSnapshotId = history.savePricingSnapshot({ modelsBySource: { codex: {} } });
    const row = { source: "codex", model: "gpt-6.3-astra", timestamp: Date.now(), pricingSnapshotId,
      input: 100_000, output: 10_000, fastKnown: false, quotaEquivalentCostCents: 17 };
    history.upsertEvents([{ ...row, eventKey: "missing" }, { ...row, eventKey: "locked" }]);
    history.db.exec(`UPDATE usage_events SET api_price = CASE event_key
      WHEN 'missing' THEN '{}' ELSE '{"equivalentCostCents":42}' END;
      DELETE FROM app_cache WHERE key LIKE 'api-price-reprice-%'`);
    history.saveCache("api-price-reprice-v2", { at: Date.now() });
    history.repriceEmptyApiPrices();
    const prices = Object.fromEntries(history.getApiEvents().map(e => [e.eventKey, e.equivalentCostCents]));
    assert.deepEqual(prices, { missing: 120, locked: 42 });
    assert.equal(history.getEvent("codex", "missing").quotaEquivalentCostCents, 17);
    const before = history.db.prepare("SELECT total_changes() AS n").get().n;
    history.repriceEmptyApiPrices();
    assert.equal(history.db.prepare("SELECT total_changes() AS n").get().n, before);
  } finally { history.close(); }
});

test("upgrading from v3 retries unpriced Helium requests without changing a locked API price", () => {
  const history = new UsageHistory(":memory:");
  try {
    const event = { source: "antigravity", model: "gemini-4-helium", timestamp: Date.now(), input: 100_000 };
    history.upsertEvents([{ ...event, eventKey: "pending" }, { ...event, eventKey: "locked" }]);
    history.db.exec(`UPDATE usage_events SET api_price = CASE event_key
      WHEN 'pending' THEN '{}' ELSE '{"equivalentCostCents":42}' END;
      DELETE FROM app_cache WHERE key LIKE 'api-price-reprice-%'`);
    history.saveCache("api-price-reprice-v3", { at: Date.now() });
    history.repriceEmptyApiPrices();
    assert.deepEqual(Object.fromEntries(history.getApiEvents().map(e => [e.eventKey, e.equivalentCostCents])),
      { pending: 15, locked: 42 });
  } finally { history.close(); }
});

test("Cursor Auto uses the service's official model price and keeps charged-only entries unpriced", () => {
  const history = new UsageHistory(":memory:");
  try {
    const row = { source: "cursor", eventKey: "auto", model: "default", timestamp: Date.now(), input: 200,
      costCents: 7, equivalentCostCents: 7, pricingStatus: "charged-total-unallocated" };
    history.upsertEvents([row]);
    assert.equal(history.getApiEvents()[0].equivalentCostCents, null);
    history.db.prepare("UPDATE usage_events SET equivalent_cost_cents = ?, pricing_status = ? WHERE event_key = ?")
      .run(12, "api-total-unallocated", "auto");
    const [priced] = history.getApiEvents();
    assert.equal(priced.equivalentCostCents, 12);
    assert.equal(priced.inputCostCents, null);
    assert.equal(history.getEvents()[0].costCents, 7);
  } finally { history.close(); }
});

test("Cursor GPT and GLM history use official model rates and enforce context and missing-unit prices", () => {
  const cursor = { source: "cursor", timestamp: Date.now(), input: 260_000, cacheRead: 20_000, output: 10_000 };
  assert.equal(officialApiPrice({ ...cursor, model: "gpt-5.4-medium" }, null, null).equivalentCostCents, 153.5);
  assert.equal(officialApiPrice({ ...cursor, model: "gpt-5.5-high" }, null, null).equivalentCostCents, 307);
  assert.equal(officialApiPrice({ ...cursor, model: "gpt-5.4-fast", fast: true }, null, null), null);
  assert.equal(officialApiPrice({ ...cursor, model: "GLM-5.2", input: 10_000, cacheRead: 0, output: 0 }, null, null).equivalentCostCents, 1.4);
  assert.equal(officialApiPrice({ ...cursor, model: "GLM-5.2", cacheWrite: 100 }, null, null), null);
});

test("history, model totals, trends, receipts and the public request page share the API price independently of credits", () => {
  const history = new UsageHistory(":memory:");
  try {
    const date = new Date(2026, 10, 28, 12);
    const timestamp = +date;
    const row = { source: "codex", eventKey: "case", model: "gpt-6.2-sol", timestamp, input: 100_000, output: 20_000,
      fastKnown: false, equivalentCostCents: 123.4, quotaEquivalentCostCents: 123.4 };
    history.upsertEvents([row, { ...row, eventKey: "codex:unknown:synthetic", model: "unknown", input: 0, output: 0, equivalentCostCents: 1, quotaEquivalentCostCents: 1 }]);
    history.getEvents({ copy: false, start: timestamp, end: timestamp + 1 });
    const [priced, unavailable] = history.getApiEvents({ start: timestamp, end: timestamp + 1 });
    assert.equal(priced.equivalentCostCents, 40);
    assert.equal(priced.pricingStatus, "official-api-standard");
    assert.equal(Object.hasOwn(priced, "quotaEquivalentCostCents"), false);
    assert.equal(unavailable.equivalentCostCents, null);
    const query = history.queryEvents({ api: true }).events.find((event) => event.eventKey === "case");
    assert.equal(query.equivalentCostCents, 40);
    const models = buildModelUsage([priced, unavailable], "all", timestamp).sources.codex.modelBreakdowns.coarse;
    assert.equal(models[0].costCents, 40);
    assert.equal(models[1].costCents, null);
    assert.equal(models[1].inputCostCents, null);
    assert.equal(getTrendUsage({ count: 1, unit: "day" }, timestamp + 1, history).sources.codex.trends.custom.reduce((sum, item) => sum + item.equivalentCostCents, 0), 40);
    const receipt = getReceipt(history, { date: "2026-11-28", source: "codex" });
    assert.equal(receipt.rows.find((item) => item.model === "gpt-6.2-sol").costCents, 40);
    history.db.prepare("UPDATE usage_events SET fast=1, service_tier='priority' WHERE event_key='case'").run();
    assert.equal(history.getApiEvents({ start: timestamp, end: timestamp + 1 })[0].equivalentCostCents, 80);
    assert.equal(history.getEvents({ start: timestamp, end: timestamp + 1 })[0].quotaEquivalentCostCents, 123.4);
    // Codex uses OpenAI's 30m cache write tier ($2.50/1M for gpt-6.2-sol); models without a write rate stay unpriced.
    const withWrite = officialApiPrice({ ...row, cacheWrite: 100_000 }, null, null);
    assert.ok(Math.abs(withWrite.cacheWriteCostCents - 25) < 1e-8);
    assert.ok(Math.abs(withWrite.equivalentCostCents - 65) < 1e-8);
    assert.equal(officialApiPrice({ ...row, model: "gpt-5.3-codex", cacheWrite: 30 }, null, null), null);
  } finally { history.close(); }
});

test("Devin Claude cache writes use 5-minute write pricing and reprice previously empty api_price rows without relaxing Claude Code or Antigravity", () => {
  const { builtInSnapshot } = require("../src/pricing.cjs");
  const snap = builtInSnapshot();
  const base = { timestamp: Date.now(), model: "claude-opus-5-5-medium", fastKnown: false,
    input: 100_000, output: 10_000, cacheRead: 200_000, cacheWrite: 50_000, cacheWrite1h: null };
  // Opus 5.5 standard: input $4, output $20, cacheRead $0.2, 5m cacheWrite $5 per 1M tokens.
  // Expected cents: 0.1*400 + 0.01*2000 + 0.2*20 + 0.05*500 = 40 + 20 + 4 + 25 = 89.
  const devin = officialApiPrice({ ...base, source: "devin" }, snap, snap);
  assert.ok(devin);
  assert.ok(Math.abs(devin.cacheWriteCostCents - 25) < 1e-8);
  assert.ok(Math.abs(devin.equivalentCostCents - 89) < 1e-8);
  assert.equal(devin.pricingStatus, "official-api-standard");
  // Claude Code and Antigravity still require explicit TTL evidence.
  assert.equal(officialApiPrice({ ...base, source: "claude" }, snap, snap), null);
  assert.equal(officialApiPrice({ ...base, source: "antigravity" }, snap, snap), null);
  // Devin SWE-2 still leaves cache writes unpriced.
  assert.equal(officialApiPrice({ ...base, source: "devin", model: "swe-2-high" }, snap, snap), null);

  const history = new UsageHistory(":memory:");
  try {
    history.upsertEvents([
      { ...base, source: "devin", eventKey: "devin:opus-cw" },
      { ...base, source: "devin", eventKey: "devin:swe-cw", model: "swe-2-high" },
    ]);
    history.db.prepare("UPDATE usage_events SET api_price = '{}' WHERE source = 'devin'").run();
    history.db.exec("DELETE FROM app_cache WHERE key LIKE 'api-price-reprice-%'");
    history.repriceEmptyApiPrices();
    const events = history.getApiEvents({ sources: "devin" });
    const opus = events.find((event) => event.eventKey === "devin:opus-cw");
    const swe = events.find((event) => event.eventKey === "devin:swe-cw");
    assert.ok(Math.abs(opus.equivalentCostCents - 89) < 1e-8);
    assert.equal(swe.equivalentCostCents, null);
  } finally { history.close(); }
});

test("mapped official model rates, DeepSeek peak/off-peak, and zero-token priced events work while unmapped models stay unpriced", () => {
  const { builtInSnapshot } = require("../src/pricing.cjs");
  const snap = builtInSnapshot();

  // codex-auto-review uses gpt-6-luna pricing while keeping its own model display name; 0-token review-turn prices to 0.
  const review = officialApiPrice({
    source: "codex", model: "codex-auto-review", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 100_000, output: 100_000, cacheRead: 100_000, cacheWrite: 0, fast: false, fastKnown: true,
  }, snap, snap);
  assert.ok(Math.abs(review.equivalentCostCents - 6.1) < 1e-8);
  const reviewLong = officialApiPrice({
    source: "codex", model: "codex-auto-review", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0, fast: false, fastKnown: true,
  }, snap, snap);
  assert.ok(Math.abs(reviewLong.equivalentCostCents - 97) < 1e-8);
  const reviewZero = officialApiPrice({
    source: "codex", eventKey: "codex:review-turn:1", model: "codex-auto-review", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, fast: false, fastKnown: true, equivalentCostCents: 1,
  }, snap, snap);
  assert.equal(reviewZero.equivalentCostCents, 0);

  // gpt-5.3-codex-spark uses gpt-5.3-codex official pricing.
  const spark = officialApiPrice({
    source: "codex", model: "gpt-5.3-codex-spark", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 100_000, output: 10_000, cacheRead: 100_000, cacheWrite: 0, fast: false, fastKnown: true,
  }, snap, snap);
  assert.ok(Math.abs(spark.equivalentCostCents - 33.25) < 1e-8);

  // Antigravity gemini-4-hydrogen-tiered-high maps to gemini-4-hydrogen.
  const hydrogen = officialApiPrice({
    source: "antigravity", model: "gemini-4-hydrogen-tiered-high", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 100_000, output: 10_000, cacheRead: 200_000, cacheWrite: 0, fast: false, fastKnown: true,
  }, snap, snap);
  assert.ok(Math.abs(hydrogen.equivalentCostCents - 24) < 1e-8);

  // Cursor deepseek-v4-pro uses DeepSeek official USD peak (2x) and off-peak (1x) pricing.
  const peakTs = Date.UTC(2026, 4, 18, 2, 0, 0); // Monday 10:00 UTC+8 (peak)
  const offPeakTs = Date.UTC(2026, 4, 3, 2, 0, 0); // 2026-05-03 Chinese holiday (off-peak)
  const unknownHolidayTs = Date.UTC(2027, 4, 17, 2, 0, 0); // Monday 10:00 UTC+8 in 2027 (holiday calendar unknown)
  const dsBase = { source: "cursor", model: "deepseek-v4-pro", input: 100_000, output: 100_000, cacheRead: 1_000_000, cacheWrite: 0, fastKnown: true };
  const dsOff = officialApiPrice({ ...dsBase, timestamp: offPeakTs }, snap, snap);
  const dsPeak = officialApiPrice({ ...dsBase, model: "DeepSeek-V4 pro", timestamp: peakTs }, snap, snap);
  // Off-peak: 0.1*66 + 0.1*198 + 1*2.2 = 6.6 + 19.8 + 2.2 = 28.6 cents; Peak = 57.2 cents.
  assert.ok(Math.abs(dsOff.equivalentCostCents - 28.6) < 1e-8);
  assert.ok(Math.abs(dsPeak.equivalentCostCents - 57.2) < 1e-8);
  assert.equal(officialApiPrice({ ...dsBase, timestamp: unknownHolidayTs }, snap, snap), null);

  // Kimi kimi-for-coding uses kimi-k2.7-code rates.
  const kimi = officialApiPrice({
    source: "kimi", model: "kimi-for-coding", effort: "high", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 1_000_000, output: 100_000, cacheRead: 2_000_000, cacheWrite: 0, fast: false, fastKnown: false,
  }, snap, snap);
  assert.ok(Math.abs(kimi.equivalentCostCents - 173) < 1e-8);

  // Zero-token requests with a known official rate price to $0; unknown/compactor stay null.
  assert.equal(officialApiPrice({
    source: "codex", model: "gpt-6.1-sol", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, fast: false, fastKnown: true,
  }, snap, snap).equivalentCostCents, 0);
  assert.equal(officialApiPrice({
    source: "cursor", model: "DeepSeek-V4 pro", timestamp: offPeakTs,
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, fast: false, fastKnown: true,
  }, snap, snap).equivalentCostCents, 0);
  assert.equal(officialApiPrice({
    source: "devin", model: "compactor", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 100, output: 50, cacheRead: 0, cacheWrite: 0, fast: false, fastKnown: false,
  }, snap, snap), null);
  assert.equal(officialApiPrice({
    source: "cursor", model: "grok-bot-automation", timestamp: Date.UTC(2026, 10, 28, 12),
    input: 0, output: 0, cacheRead: 0, cacheWrite: 0, fast: false, fastKnown: true, pricingStatus: "charged-total-unallocated",
  }, snap, snap), null);
});

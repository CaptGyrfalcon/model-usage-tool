const test = require("node:test");
const assert = require("node:assert/strict");
const { modelSlices, providerRows, uniformRemaining, uniformSegment } = require("../src/renderer/usage-charts.js");
const { buildModelUsage, buildTrendSeries } = require("../src/lib.cjs");
const ModelDisplay = require("../src/renderer/model-display.js");

test("model lists, donuts and trends combine display aliases without dropping usage", () => {
  const now = Date.UTC(2026, 8, 7);
  const models = ["GLM-5.2", "glm-5.2", "DeepSeek-V4 pro", "deepseek-v4-pro",
    "claude-4.5-sonnet-thinking", "claude-4.5-sonnet", "claude-4-sonnet", "claude-4-sonnet-thinking"];
  const events = models.map((model, i) => Object.freeze({
    model, source: i === 3 ? "deepseek" : "cursor", timestamp: now - 1000,
    input: 10, cacheRead: 5, output: 2, count: 2, equivalentCostCents: i % 2 ? 3 : null,
  }));
  const { sources } = buildModelUsage(events, "all", now);
  for (const [precision, size] of [["coarse", 4], ["speed", 4], ["exact", 6]]) {
    const list = sources.all.modelBreakdowns[precision];
    const donut = modelSlices(sources, { precision, metric: "costCents" });
    assert.equal(list.length, size);
    assert.equal(donut.rows.length, size);
    const labels = list.map(row => ModelDisplay.format(row, { precision })).sort();
    assert.equal(new Set(labels).size, size);
    assert.deepEqual(donut.rows.map(row => row.label).sort(), labels);
    assert.equal(labels.includes("Claude 4.5 Sonnet - Thinking"), precision === "exact");
    for (const rows of [list, donut.rows]) {
      assert.equal(rows.reduce((n, row) => n + row.total, 0), 136);
      assert.equal(rows.reduce((n, row) => n + row.count, 0), 16);
      assert.equal(rows.reduce((n, row) => n + row.costCents, 0), 12);
      if (precision !== "exact") assert.ok(rows.every(row => row.total === 34 && row.costCents === 3));
    }
  }
  const bucket = buildTrendSeries(events, "day", now).find(row => row.count);
  assert.equal(Object.keys(bucket.models).length, 4);
  assert.ok(Object.values(bucket.models).every(row => row.total === 34));
});

test("Gemini 4 Neon B folds into Gemini 4 Neon in summaries, charts and receipts while preserving variant formatting", () => {
  const ReceiptModel = require("../src/renderer/receipt-model.js");
  const now = Date.UTC(2026, 11, 16, 12);
  const events = [
    { source: "antigravity", model: "gemini-4-neon", timestamp: now - 2000, input: 100, cacheRead: 200, output: 30, fast: false, fastKnown: true, equivalentCostCents: 10 },
    { source: "antigravity", model: "gemini-4-neon-b", timestamp: now - 1000, input: 100, cacheRead: 200, output: 30, fast: false, fastKnown: true, equivalentCostCents: 10 },
  ];
  assert.equal(ModelDisplay.format(events[1], { preserveVariant: true }), "Gemini 4 Neon B");
  assert.equal(ModelDisplay.format(events[1]), "Gemini 4 Neon");
  const { sources } = buildModelUsage(events, "all", now);
  for (const precision of ["coarse", "speed", "exact"]) {
    const list = sources.all.modelBreakdowns[precision];
    const donut = modelSlices(sources, { precision, metric: "costCents" });
    assert.equal(list.length, 1);
    assert.equal(list[0].label, "Gemini 4 Neon");
    assert.equal(list[0].costCents, 20);
    assert.equal(donut.rows.length, 1);
    assert.equal(donut.rows[0].label, "Gemini 4 Neon");
  }
  const trend = buildTrendSeries(events, "day", now).find(row => row.count);
  assert.deepEqual(Object.keys(trend.models), ["gemini-4-neon"]);
  assert.equal(trend.models["gemini-4-neon"].total, 660);
  const receipt = ReceiptModel.build(events.map(e => ({ ...e, count: 1, cacheWrite: 0, unpriced: 0, costCents: e.equivalentCostCents })), {
    date: "2026-12-16", period: "day", source: "all", splitEffort: false, splitSpeed: false,
  }, now);
  assert.equal(receipt.rows.length, 1);
  assert.equal(receipt.rows[0].label, "Gemini 4 Neon");
  assert.equal(receipt.rows[0].costCents, 20);
});

test("exact grouping prioritizes explicit effort and separates Fast and unknown speeds", () => {
  const now = Date.UTC(2026, 8, 7);
  const events = [
    { model: "claude-4-5-sonnet-thinking-high" },
    { model: "claude-4.5-sonnet", effort: "High" },
    { model: "CLAUDE_4.5_SONNET_high_thinking", effort: "low" },
    { model: "claude-4.5-sonnet-high-fast" },
    { model: "claude-4.5-sonnet-high", fastKnown: false },
  ].map(row => ({ ...row, timestamp: now, source: "cursor", input: 1 }));
  const { sources } = buildModelUsage(events, "all", now);
  assert.equal(sources.cursor.modelBreakdowns.coarse.length, 1);
  assert.equal(sources.cursor.modelBreakdowns.speed.length, 3);
  for (const rows of [sources.cursor.modelBreakdowns.exact, modelSlices(sources, { precision: "exact" }).rows]) {
    assert.equal(rows.length, 4);
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.label, row.total])), {
      "Claude 4.5 Sonnet - High": 2, "Claude 4.5 Sonnet - Low": 1,
      "Claude 4.5 Sonnet - High - Fast": 1, "Claude 4.5 Sonnet - High - 速度未知": 1,
    });
  }
});
const { buildQuotaTimeline } = require("../src/quota-timeline.cjs");

test("uniform usage is anchored to the cycle and clipped without extending the data domain", () => {
  const cycle = { reference: { startAt: 0, endAt: 1000 } };
  assert.equal(uniformRemaining(cycle, 0), 100);
  assert.equal(uniformRemaining(cycle, 1000), 0);
  assert.deepEqual(uniformSegment(cycle, 200, 400), [{ at: 200, remainingPercent: 80 }, { at: 400, remainingPercent: 60 }]);
  assert.deepEqual(uniformSegment(cycle, -100, 1200), [{ at: 0, remainingPercent: 100 }, { at: 1000, remainingPercent: 0 }]);
  assert.deepEqual(uniformSegment(cycle, 1100, 1200), []);
  assert.deepEqual(uniformSegment({ reference: { startAt: 1, endAt: 1 } }, 1, 1), []);
  assert.equal(uniformRemaining({}, 20), null);
});

test("current Cursor reference uses its actual 31-day billing period, not first sample", () => {
  const start = Date.UTC(2026, 7, 1), end = Date.UTC(2026, 8, 1), now = start + 10 * 86400000;
  const sample = { source: "cursor", pool: "cursor-models", timestamp: now, usedPercent: 40, resetsAt: end, startsAt: start };
  const timeline = buildQuotaTimeline([], { now, live: [sample] });
  assert.deepEqual(timeline.cycle.reference, { startAt: start, endAt: end, estimated: false });
  assert.equal(timeline.series.length, 1);
  assert.equal(timeline.series[0].at, now);
  assert.ok(Math.abs(uniformRemaining(timeline.cycle, now) - 100 * 21 / 31) < 1e-10);
});

test("Codex reference recovers the full window even when collection starts mid-cycle", () => {
  const end = 10 * 3600000, now = end - 3600000;
  const timeline = buildQuotaTimeline([], { pool: "codex-300", now, live: [{ source: "codex", pool: "primary-300", timestamp: now, usedPercent: 70, windowMinutes: 300, resetsAt: end }] });
  assert.equal(timeline.cycle.reference.startAt, end - 5 * 3600000);
  assert.equal(uniformRemaining(timeline.cycle, now), 20);
  assert.equal(timeline.series.at(-1).at, now);
});

test("unknown cycle ends omit the line and guessed Cursor starts are marked", () => {
  const base = { source: "cursor", pool: "cursor-models", timestamp: 1000, usedPercent: 25 };
  assert.equal(buildQuotaTimeline([base], { now: 1200 }).cycle.reference, null);
  assert.equal(buildQuotaTimeline([{ ...base, resetsAt: 2000 }], { now: 1200 }).cycle.reference.estimated, true);
});

function usage() {
  const at = Date.UTC(2026, 8, 7);
  return buildModelUsage([
    { source: "codex", model: "gpt-5.6-sol", timestamp: at + 0, effort: "high", fast: false, fastKnown: true, input: 20, output: 10, equivalentCostCents: 2 },
    { source: "codex", model: "gpt-5.6-sol", timestamp: at + 1, effort: "high", fast: true, fastKnown: false, input: 30, output: 10, cacheRead: 10, equivalentCostCents: 3 },
    { source: "codex", model: "gpt-5.6-sol", timestamp: at + 2, effort: "low", fast: true, fastKnown: true, input: 10, output: 10, equivalentCostCents: 5 },
    { source: "cursor", model: "gpt-5.6-sol", timestamp: at + 3, effort: "high", fast: false, fastKnown: true, input: 40, output: 10, equivalentCostCents: 4 },
  ], "all", at + 2000);
}

test("donut folds unknown Codex speed into non-Fast, preserving list data and every amount", () => {
  const data = usage();
  const before = JSON.stringify(data);
  const slices = modelSlices(data.sources, { source: "codex", precision: "speed" });
  assert.equal(slices.rows.length, 2);
  const normal = slices.rows.find((row) => row.label === "GPT 5.6 Sol");
  assert.equal(normal.total, 80);
  assert.equal(normal.count, 2);
  assert.equal(normal.costCents, 5);
  assert.equal(slices.total, 100);
  assert.equal(JSON.stringify(data), before);
  assert.ok(data.sources.codex.modelBreakdowns.speed.some((row) => !row.fastKnown));
});

test("donut shares source and precision filters and keeps metric sums intact", () => {
  const sources = usage().sources;
  assert.equal(modelSlices(sources, { source: "all", precision: "coarse" }).rows.length, 1);
  assert.equal(modelSlices(sources, { source: "all", precision: "speed" }).total, 150);
  assert.equal(modelSlices(sources, { source: "cursor", precision: "speed" }).total, 50);
  assert.equal(modelSlices(sources, { source: "codex", precision: "exact", metric: "effective" }).total, 90);
  const cost = modelSlices(sources, { source: "all", precision: "exact", metric: "costCents" });
  assert.equal(cost.total, 14);
  assert.equal(cost.rows.length, 2);
  assert.ok(Math.abs(cost.rows.reduce((sum, row) => sum + row.percent, 0) - 100) < 1e-10);
});

test("supplier grouping merges model families across clients and preserves filtered usage and prices", () => {
  const now = Date.UTC(2026, 8, 7);
  const event = { timestamp: now - 1, input: 20, output: 10, cacheRead: 30, cacheWrite: 5, reasoning: 4 };
  const { sources } = buildModelUsage([
    { ...event, source: "codex", model: "gpt-5.6-sol-high-fast", equivalentCostCents: 7, inputCostCents: 2, outputCostCents: 3, cacheReadCostCents: 1 },
    { ...event, source: "cursor", model: "gpt-6.2-astra", effort: "low", equivalentCostCents: 0, outputCostCents: 0 },
    { ...event, source: "cursor", model: "claude-opus-4-7", equivalentCostCents: 9 },
    { ...event, source: "cursor", model: "gemma-4", equivalentCostCents: 3 },
    { ...event, source: "antigravity", model: "gemini-4-hydrogen" },
    { ...event, source: "kimi", model: "kimi-for-coding" },
    { ...event, source: "cursor", model: "moonshot-v1" },
    { ...event, source: "cursor", model: "model-without-attribution" },
    { ...event, source: "codex", model: "gpt-5.6-sol", timestamp: now - 86_400_001 },
  ], "day1", now);
  const before = JSON.stringify(sources);
  const rows = Object.fromEntries(providerRows(sources).map((row) => [row.key, row]));
  assert.deepEqual(rows.openai, {
    key: "openai", brand: "openai", label: "OpenAI", total: 130, effective: 60, count: 2, input: 40, output: 20,
    cacheRead: 60, cacheWrite: 10, reasoning: 8, costCents: 7, inputCostCents: 2, outputCostCents: 3,
    cacheReadCostCents: 1, cacheWriteCostCents: null, unallocatedCostCents: 1,
    models: [{ label: "GPT 5.6 Sol", total: 65, costCents: 7 }, { label: "GPT 6.2 Astra", total: 65, costCents: 0 }],
  });
  assert.equal(rows.google.count, 2);
  assert.equal(rows.google.costCents, 3);
  assert.equal(rows.moonshot.count, 2);
  assert.equal(rows.moonshot.costCents, null);
  assert.ok(rows.moonshot.models.every((model) => model.costCents === null));
  assert.equal(rows.unknown.label, "未知供应商");
  assert.equal(rows.unknown.count, 1);

  for (const [metric, total] of [["total", 520], ["effective", 240], ["costCents", 19]]) {
    const slices = modelSlices(sources, { precision: "provider", metric });
    assert.equal(slices.total, total);
    assert.equal(slices.rows.length, 5);
    assert.ok(Math.abs(slices.rows.reduce((sum, row) => sum + row.percent, 0) - 100) < 1e-10);
  }
  const codex = modelSlices(sources, { source: "codex", precision: "provider" });
  assert.equal(codex.total, 65);
  assert.equal(codex.rows[0].label, "OpenAI");
  assert.equal(modelSlices(sources, { source: "kimi", precision: "provider", metric: "costCents" }).total, null);
  assert.deepEqual(modelSlices(sources, { source: "devin", precision: "provider" }).rows, []);
  assert.equal(JSON.stringify(sources), before);
});

test("agent grouping partitions the same model by client and tooltip models merge speed and effort", () => {
  const { sources } = usage();
  const model = providerRows(sources)[0];
  assert.equal(model.label, "OpenAI");
  assert.deepEqual(model.models, [{ label: "GPT 5.6 Sol", total: 150, costCents: 14 }]);

  const options = { precision: "provider", providerDimension: "agent" };
  const agents = modelSlices(sources, options);
  assert.equal(agents.total, 150);
  assert.deepEqual(agents.rows.map((row) => [row.label, row.total, row.costCents, row.count]), [
    ["Codex", 100, 10, 3], ["Cursor", 50, 4, 1],
  ]);
  assert.deepEqual(agents.rows[0].models, [{ label: "GPT 5.6 Sol", total: 100, costCents: 10 }]);
  assert.deepEqual(modelSlices(sources, { ...options, source: "cursor", metric: "costCents" }).rows.map((row) => row.key), ["cursor"]);
  assert.equal(modelSlices(sources, { ...options, source: "cursor", metric: "costCents" }).total, 4);
  assert.deepEqual(modelSlices(sources, { ...options, source: "kimi" }).rows, []);
});

test("the all-sources donut includes Devin models like the list view", () => {
  const sources = {
    codex: { modelBreakdowns: { coarse: [{ name: "gpt-5.6-sol", total: 70 }] } },
    devin: { modelBreakdowns: { coarse: [{ name: "swe-2", total: 30, fastKnown: false }] } },
  };
  const slices = modelSlices(sources, { source: "all" });
  assert.equal(slices.total, 100);
  assert.ok(slices.rows.some((row) => row.name === "swe-2"));
});

test("donut retains tiny and zero groups without NaN or arbitrary truncation", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ name: `model-${i}`, total: i, costCents: 0 }));
  const sources = { codex: { modelBreakdowns: { coarse: rows } } };
  assert.equal(modelSlices(sources).rows.length, 50);
  const emptyCost = modelSlices(sources, { metric: "costCents" });
  assert.equal(emptyCost.total, 0);
  assert.ok(emptyCost.rows.every((row) => row.percent === 0));
});

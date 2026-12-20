const test = require("node:test");
const assert = require("node:assert/strict");
const { buildQuotaTimeline, groupCycles, livePointsFromSnapshot, remainingOf } = require("../src/quota-timeline.cjs");
const { UsageHistory } = require("../src/history.cjs");

test("retired Gemini Desktop samples do not appear in any quota timeline", () => {
  const id = "antigravity-gemini-desktop-300";
  const sample = { source: "antigravity", pool: `${id}:old-account`, timestamp: 1000,
    usedPercent: 20, resetsAt: 10_000, windowMinutes: 300 };
  const timeline = buildQuotaTimeline([sample], { pool: id, now: 2000, live: [sample] });
  assert.equal(timeline.pool, "cursor-models");
  assert.deepEqual(timeline.series, []);
  assert.ok(timeline.pools.every(pool => !pool.hasData));
});

test("Antigravity preserves real used windows and groups rolling full previews", () => {
  const hour = 3_600_000;
  const start = Date.UTC(2026, 10, 24);
  const week = 168 * hour;
  const pool = `antigravity-quota-${"a".repeat(24)}`;
  const definitions = [{ id: pool, source: "antigravity", label: "Gemini Models 每周", typicalMs: null }];
  const sample = (at, usedPercent, resetsAt) => ({ timestamp: start + at * hour, usedPercent, resetsAt,
    source: "antigravity", pool, windowMinutes: 10080 });
  const waiting = (at) => sample(at, 0, start + at * hour + week);
  const active = (at, used, opens) => sample(at, used, start + opens * hour + week);
  const read = (samples, at) => buildQuotaTimeline(samples, { pool, now: start + at * hour, definitions });
  const initial = read([waiting(0), waiting(1), waiting(2), waiting(3)], 3);
  assert.equal(initial.cycles.length, 1);
  assert.equal(initial.cycle.label, "当前 · 满额待使用");
  assert.equal(initial.cycle.endRemaining, 100);
  assert.equal(initial.cycle.reference, null);
  assert.equal(initial.cycle.openingFullSample, undefined);
  const used = [waiting(0), active(2, 13, 2), waiting(5), active(6, 16, 2)];
  assert.equal(read(used, 6).cycles.length, 1);
  const afterReset = [...used, waiting(9), waiting(10), waiting(11)];
  const idle = read(afterReset, 11);
  assert.equal(idle.cycles.length, 2);
  assert.equal(idle.cycles.find((cycle) => cycle.interrupted).endAt, start + 9 * hour);
  assert.equal(idle.cycle.label, "当前 · 满额待使用");
  const resumed = read([...afterReset, active(12, 3, 12), active(13, 4, 12)], 13);
  assert.equal(resumed.cycles.length, 2);
  assert.equal(resumed.cycles.filter((cycle) => cycle.interrupted).length, 1);
  assert.equal(resumed.cycle.startAt, start + 12 * hour);
  assert.deepEqual(resumed.cycle.openingFullSample, { at: start + 11 * hour, usedPercent: 0, remainingPercent: 100 });
  assert.equal(resumed.cycle.startRemaining, 97);
  assert.deepEqual(resumed.series[0], { at: start + 12 * hour, usedPercent: 3, remainingPercent: 97 });
  assert.equal(resumed.cycle.endRemaining, 96);
  const firstSeenAfterUsage = read([active(2, 13, 2), active(6, 16, 2)], 6);
  assert.equal(firstSeenAfterUsage.cycle.openingFullSample, undefined);
  assert.equal(firstSeenAfterUsage.cycle.startRemaining, 87);
  assert.deepEqual(firstSeenAfterUsage.cycle.reference, { startAt: start + 2 * hour, endAt: start + 2 * hour + week, estimated: true });
  // A live observation missing windowMinutes must not wipe out the cycle duration or reference.
  const withMissingWindowLive = buildQuotaTimeline([active(2, 13, 2)], {
    pool, now: start + 6 * hour, definitions,
    live: [{ timestamp: start + 6 * hour, usedPercent: 16, resetsAt: start + 2 * hour + week, source: "antigravity", pool }],
  });
  assert.equal(withMissingWindowLive.cycle.windowMinutes, 10080);
  assert.deepEqual(withMissingWindowLive.cycle.reference, { startAt: start + 2 * hour, endAt: start + 2 * hour + week, estimated: true });
});

function saveApiUsage(history, events) {
  history.upsertEvents(events);
  const store = history.db.prepare("UPDATE usage_events SET api_price = ? WHERE source = ? AND event_key = ?");
  for (const event of events) store.run(JSON.stringify(event.apiCents == null ? {} : { equivalentCostCents: event.apiCents }), event.source, event.eventKey);
}

test("cycle API cost and theoretical capacity use the actual cycle and the last observed official percentage", () => {
  const hour = 3_600_000;
  const start = Date.UTC(2026, 10, 10);
  const earlyReset = start + 4 * 24 * hour;
  const now = earlyReset + hour;
  const sample = (timestamp, resetsAt) => ({ timestamp, resetsAt, source: "codex", pool: "secondary-10080", windowMinutes: 10080, usedPercent: 40 });
  const samples = [sample(start + hour, start + 7 * 24 * hour), sample(earlyReset + 1, earlyReset + 7 * 24 * hour)];
  const active = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  const previous = buildQuotaTimeline(samples, { pool: active.pool, now, cycleKey: active.cycles.find((cycle) => !cycle.current).key });
  assert.equal(previous.cycle.endAt, earlyReset);
  const history = new UsageHistory(":memory:");
  const event = (eventKey, timestamp, apiCents, model = "gpt-6.2-sol") => ({ source: "codex", eventKey, model, timestamp,
    equivalentCostCents: 3456, quotaEquivalentCostCents: 888, apiCents });
  try {
    saveApiUsage(history, [event("before", start - 1, 100), event("start", start, 120), event("middle", earlyReset - 1, 230, "gpt-6.2-astra"),
      event("reset", earlyReset, 450), event("unknown", now - 1, null), event("now", now, 110), event("future", now + 1, 900),
      event("spark", earlyReset - 1, 90, "gpt-5.3-codex-spark"), event("codex:review-turn:marker", now - 1, null, "codex-auto-review")]);
    const total = (timeline, lastSample = timeline.series.findLast((point) => !point.projected)) => history.getCycleApiUsage({
      pool: timeline.pool, cycle: timeline.cycle, now, lastSample,
    });
    const old = total(previous);
    assert.equal(old.cents, 350);
    assert.equal(old.theoreticalCents, 875);
    assert.equal(old.sampledAt, start + hour);
    assert.deepEqual(old.models.map((row) => [row.model, row.costCents]), [["gpt-6.2-astra", 230], ["gpt-6.2-sol", 120]]);
    const current = total(active);
    assert.equal(current.cents, 560);
    assert.equal(current.theoreticalCents, 1400);
    assert.equal(current.hasLaterUsage, true);
    assert.equal(current.pricedRecords, 2);
    assert.equal(current.totalRecords, 3);
    assert.equal(total(active, { usedPercent: 0, at: now }).theoreticalCents, null);
    assert.equal(total(active, { usedPercent: null, at: now }).theoreticalCents, null);
    assert.equal(total({ ...active, cycle: { ...active.cycle, reference: null } }), null);
    assert.equal(total({ ...active, pool: "claude-300" }).cents, null);
  } finally { history.close(); }
});

test("Cursor cycle API usage is scoped to the active account and selected allowance", () => {
  const history = new UsageHistory(":memory:");
  const cycle = { startAt: 1000, endAt: 2000, reference: { startAt: 1000, endAt: 2000 } };
  const event = (eventKey, apiCents, options = {}) => ({ source: "cursor", eventKey, timestamp: 1500,
    model: "composer", accountKey: "account-a", pool: "cursor-models", apiCents, ...options });
  try {
    saveApiUsage(history, [event("legacy-local", 180), event("legacy-third-party", 330, { pool: "other-models" }),
      event("cursor:v3:a", 210, { billingBasis: { usageType: "included" } }),
      event("cursor:v3:b", 900, { billingBasis: { usageType: "on_demand" } }),
      event("cursor:v3:c", 700, { accountKey: "account-b", billingBasis: { usageType: "included" } }),
      event("cursor:v3:d", 650, { pool: "other-models", billingBasis: { usageType: "included" } }),
      event("unassigned", 780, { accountKey: null })]);
    const get = (pool, cursorAccount = "account-a") => history.getCycleApiUsage({ pool, cycle, now: 2000, cursorAccount });
    assert.equal(get("cursor-models").cents, 180);
    assert.equal(get("other-models").cents, 330);
    assert.equal(get("cursor-weekly").cents, 210);
    assert.equal(get("cursor-weekly", "account-b").cents, 700);
    assert.equal(get("cursor-weekly", null), null);
    assert.equal(get("devin-1440").scope, "local");
  } finally { history.close(); }
});

test("local provider period amounts are time scoped and require a model-group mapping to estimate capacity", () => {
  const history = new UsageHistory(":memory:");
  const antigravityPool = `antigravity-quota-${"b".repeat(24)}`;
  const cycle = { key: "reset:2000", startAt: 1000, endAt: 2000, windowMinutes: 300, scheduledEndAt: 2000 };
  try {
    saveApiUsage(history, [
      { source: "antigravity", eventKey: "before", timestamp: 999, model: "gemini-4-neon", apiCents: 777 },
      { source: "antigravity", eventKey: "eligible", timestamp: 1500, model: "gemini-4-neon", apiCents: 600 },
      { source: "antigravity", eventKey: "end", timestamp: 2000, model: "gemini-4-neon", apiCents: 999 },
      { source: "kimi", eventKey: "kimi", timestamp: 1500, model: "kimi-k3", apiCents: 300 },
      { source: "devin", eventKey: "devin", timestamp: 1500, model: "swe-2", apiCents: 450 },
      { source: "zcode", eventKey: "zcode", timestamp: 1500, model: "glm-5.3", apiCents: 200 },
    ]);
    const get = (pool, selected) => history.getCycleApiUsage({ pool, cycle: selected, now: 2200,
      lastSample: { usedPercent: 50, at: 2000 }, antigravityGroup: "Gemini Models" });
    assert.deepEqual([get(antigravityPool, cycle).cents, get("zcode-300", cycle).cents], [600, 200]);
    const known = { ...cycle, reference: { startAt: 1000, endAt: 2000 } };
    assert.equal(get("kimi-300", known).cents, 300);
    assert.equal(get("devin-1440", known).cents, 450);
    for (const pool of ["kimi-300", "devin-1440", "zcode-300"]) assert.equal(get(pool, known).theoreticalCents, null);
    assert.equal(get("zcode-month", known), null);
    assert.equal(get(antigravityPool, { ...cycle, key: "open:1000" }), null);
    const usage = get(antigravityPool, cycle);
    assert.equal(usage.scope, "local");
    assert.equal(usage.theoreticalCents, 1200);
    assert.equal(usage.estimatedStart, true);
    assert.equal(usage.models[0].model, "gemini-4-neon");
  } finally { history.close(); }
});

test("Antigravity cycle amounts, counts, and model bars use the selected official model group", () => {
  const history = new UsageHistory(":memory:");
  const cycle = { key: "reset:2000", startAt: 1000, endAt: 2000, windowMinutes: 10080, scheduledEndAt: 2000 };
  const get = (antigravityGroup, index, usedPercent = 20) => history.getCycleApiUsage({ pool: `antigravity-quota-${index.repeat(24)}`,
    cycle, now: 2000, antigravityGroup, lastSample: { usedPercent, at: 1400 } });
  try {
    saveApiUsage(history, [
      ["gemini-4-neon", 120, 1500], ["google/gemini-4-hydrogen", null, 1500],
      ["gemini-pro-orchestrator-argon", 30, 1500], ["claude-opus-5-5-medium", 300, 1200],
      ["gpt-oss-120b", 20, 1300], ["other-model-v1", 40, 1350], ["unknown", 800, 1600],
    ].map(([model, apiCents, timestamp]) => ({ source: "antigravity", eventKey: model, model, apiCents, timestamp,
      equivalentCostCents: 5000, quotaEquivalentCostCents: 7000 })));
    const gemini = get("Gemini Models", "a");
    assert.equal(gemini.cents, 150);
    assert.equal(gemini.pricedRecords, 2);
    assert.equal(gemini.totalRecords, 3);
    assert.equal(gemini.theoreticalCents, 750);
    assert.equal(gemini.hasLaterUsage, true);
    assert.deepEqual(gemini.models.map(row => row.model), ["gemini-4-neon", "gemini-pro-orchestrator-argon", "google/gemini-4-hydrogen"]);
    const other = get("Claude and GPT models", "b");
    assert.equal(other.cents, 360);
    assert.equal(other.pricedRecords, 3);
    assert.equal(other.totalRecords, 3);
    assert.equal(other.hasLaterUsage, false);
    assert.equal(other.theoreticalCents, 1800);
    assert.deepEqual(other.models.map(row => row.model), ["claude-opus-5-5-medium", "gpt-oss-120b", "other-model-v1"]);
    assert.equal(get("Gemini 4 Argon", "c").theoreticalCents, 150);
    for (const invalid of [0, null, 101]) assert.equal(get("Gemini Models", "a", invalid).theoreticalCents, null);
    assert.equal(get("其他官方额度", "d"), null);
    assert.equal(get(undefined, "e"), null);
  } finally { history.close(); }
});

test("timeline normalizes each historical and live sample once across all pools and cycles", () => {
  let reads = 0;
  const rows = Array.from({ length: 2000 }, (_, i) => ({ source: i % 2 ? "cursor" : "codex",
    pool: i % 2 ? "cursor-models" : "primary-300", windowMinutes: i % 2 ? null : 300,
    get timestamp() { reads++; return i * 1000; }, usedPercent: i % 100,
    resetsAt: (Math.floor(i / 100) + 1) * 100000 + 18000000,
  }));
  const live = { source: "cursor", pool: "cursor-models", usedPercent: 0,
    get timestamp() { reads++; return 2000000; }, resetsAt: 20000000 };
  const timeline = buildQuotaTimeline(rows, { now: 2000000, live: [live] });
  assert.equal(reads, rows.length + 1);
  assert.ok(timeline.cycles.length > 1);
  assert.equal(timeline.series.at(-1).remainingPercent, 100);
});

test("remaining percent is the water level", () => {
  assert.equal(remainingOf(61.37), 38.63);
  assert.equal(remainingOf(0), 100);
  assert.equal(remainingOf(null), null);
});

test("groups cursor samples into billing cycles by reset time", () => {
  const now = Date.UTC(2026, 7, 31, 5);
  const previousEnd = Date.UTC(2026, 7, 12);
  const currentEnd = Date.UTC(2026, 8, 11);
  const samples = [
    { source: "cursor", pool: "cursor-models", timestamp: previousEnd - 10 * 86_400_000, usedPercent: 20, resetsAt: previousEnd },
    { source: "cursor", pool: "cursor-models", timestamp: previousEnd - 86_400_000, usedPercent: 88, resetsAt: previousEnd },
    { source: "cursor", pool: "cursor-models", timestamp: previousEnd + 86_400_000, usedPercent: 12, resetsAt: currentEnd },
    { source: "cursor", pool: "cursor-models", timestamp: now, usedPercent: 40, resetsAt: currentEnd },
  ];
  const cycles = groupCycles(samples, "cursor-models", now);
  assert.equal(cycles.length, 2);
  assert.equal(cycles[0].current, true);
  assert.equal(cycles[0].endRemaining, 60);
  assert.equal(cycles[1].endRemaining, 12);
});

test("starts a new cycle when used percent drops and reset time is missing", () => {
  const now = 20 * 86_400_000;
  const samples = [
    { source: "cursor", pool: "other-models", timestamp: 1 * 86_400_000, usedPercent: 10 },
    { source: "cursor", pool: "other-models", timestamp: 10 * 86_400_000, usedPercent: 90 },
    { source: "cursor", pool: "other-models", timestamp: 11 * 86_400_000, usedPercent: 8 },
    { source: "cursor", pool: "other-models", timestamp: 15 * 86_400_000, usedPercent: 30 },
  ];
  const cycles = groupCycles(samples, "other-models", now);
  assert.equal(cycles.length, 2);
  assert.equal(cycles[0].points[0].usedPercent, 8);
});

test("keeps live points in the current cycle and extends a past cycle to its end", () => {
  const now = Date.UTC(2026, 7, 31, 8);
  const currentEnd = now + 10 * 86_400_000;
  const previousEnd = now - 20 * 86_400_000;
  const samples = [
    { source: "cursor", pool: "cursor-models", timestamp: previousEnd - 5 * 86_400_000, usedPercent: 55, resetsAt: previousEnd },
    { source: "cursor", pool: "cursor-models", timestamp: previousEnd - 86_400_000, usedPercent: 92, resetsAt: previousEnd },
    { source: "cursor", pool: "cursor-models", timestamp: now - 2 * 86_400_000, usedPercent: 18, resetsAt: currentEnd },
  ];
  const livePoint = { source: "cursor", pool: "cursor-models", timestamp: now, usedPercent: 27, resetsAt: currentEnd };
  const past = buildQuotaTimeline(samples, {
    pool: "cursor-models",
    cycleKey: `reset:${previousEnd}`,
    now,
    live: [livePoint],
  });
  assert.equal(past.cycle.key, `reset:${previousEnd}`);
  assert.equal(past.series.at(-1).remainingPercent, 8);
  assert.equal(past.series.at(-1).at, previousEnd);
  assert.equal(past.series.at(-1).projected, true);
  assert.equal(past.series.some((point) => point.at === now), false);
  assert.equal(past.cycle.current, false);

  const live = buildQuotaTimeline(samples, {
    pool: "cursor-models",
    now,
    live: [livePoint],
  });
  assert.equal(live.cycle.current, true);
  assert.equal(live.series.at(-1).remainingPercent, 73);
  assert.equal(live.series.at(-1).at, now);
  assert.equal(live.series.at(-1).projected, undefined);
});

test("reads live Codex windows from the current snapshot", () => {
  const now = Date.now();
  const points = livePointsFromSnapshot({
    fetchedAt: now,
    billingCycleEnd: now + 86_400_000,
    cursorModels: { percentUsed: 40 },
    otherModels: { percentUsed: 80 },
    codex: { quota: { windows: [{ slot: "primary", windowMinutes: 300, usedPercent: 64, resetsAt: now + 3_600_000 }] } },
  }, now);
  assert.equal(points.length, 3);
  assert.equal(points[2].windowMinutes, 300);
});

test("live Codex points use the original official sample and omit expired windows", () => {
  const now = Date.UTC(2026, 9, 31), sampledAt = now - 30_000;
  const points = livePointsFromSnapshot({ fetchedAt: now, codex: { quota: { windows: [
    { slot: "primary", windowMinutes: 10080, usedPercent: 5, officialUsedPercent: 73,
      sampledAt, resetsAt: now + DAY_MS },
    { slot: "secondary", windowMinutes: 300, usedPercent: 0, expired: true, sampledAt },
  ] } } }, now);
  assert.equal(points.length, 1);
  assert.equal(points[0].timestamp, sampledAt);
  assert.equal(points[0].usedPercent, 73);
});

const DAY_MS = 86_400_000;
const weeklySample = (timestamp, resetsAt, usedPercent = 10) => ({
  source: "codex", pool: "secondary-10080", windowMinutes: 10080,
  timestamp, resetsAt, usedPercent,
});

test("Codex reset jitter merges across minute boundaries without losing observations", () => {
  const reset = Date.UTC(2026, 8, 15, 15, 15, 55);
  const now = reset - DAY_MS;
  const samples = [
    weeklySample(now - 3000, reset, 0),
    weeklySample(now - 2000, reset + 8000, 35),
    weeklySample(now - 1000, reset + 15000, 40),
  ];
  const before = JSON.stringify(samples);
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now,
    cycleKey: `reset:${reset + 8000}`,
    live: [weeklySample(now, reset + 9000, 45)] });
  assert.equal(timeline.cycles.length, 1);
  assert.equal(timeline.cycles[0].sampleCount, 4);
  assert.deepEqual(timeline.series.map((p) => p.usedPercent), [0, 35, 40, 45]);
  assert.equal(timeline.cycle.key, `reset:${reset}`);
  assert.equal(timeline.cycle.endAt, reset + 9000);
  assert.equal(timeline.cycle.reference.startAt, reset + 9000 - 7 * DAY_MS);
  assert.equal(timeline.cycle.reference.estimated, true);
  assert.equal(JSON.stringify(samples), before);
});

test("Codex groups a supported deadline even when the first anchor and a later outlier differ by over a minute", () => {
  const reset = Date.UTC(2026, 10, 5, 10, 8, 20);
  const start = reset - 7 * DAY_MS;
  const now = start + 2 * DAY_MS;
  const samples = [
    weeklySample(start + 1000, reset - 10_000, 0),
    weeklySample(start + 20_000, reset, 1),
    weeklySample(start + 40_000, reset, 2),
    weeklySample(start + 60_000, reset, 3),
    weeklySample(now - 15_000, reset, 59),
    weeklySample(now - 10_000, reset + 58_000, 59),
    weeklySample(now - 1000, reset, 73),
  ];
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.equal(timeline.cycles.length, 1);
  assert.equal(timeline.cycle.current, true);
  assert.equal(timeline.cycle.endRemaining, 27);
  assert.deepEqual(timeline.series.map(point => point.usedPercent), [0, 1, 2, 3, 59, 59, 73]);
});

test("Codex deadline correction is bounded and does not merge evidence of a real reset", () => {
  const now = Date.UTC(2026, 9, 31), reset = now + DAY_MS;
  const repeated = [0, 1, 2, 4, 5, 6].map(i => weeklySample(now - 5000 + i * 100, reset, 70));
  const changed = weeklySample(now - 4700, reset + 80_000, 10);
  assert.equal(groupCycles([...repeated, changed], "codex-10080", now).length, 2);

  // A succession of different deadlines cannot chain unrelated periods.
  const gradual = [0, 0, 0, 60_000, 60_000, 60_000, 60_000,
    120_000, 120_000, 120_000, 120_000, 120_000, 180_000]
    .map((offset, i) => weeklySample(now - 20_000 + i, reset + offset, 20));
  assert.equal(groupCycles(gradual, "codex-10080", now).length, 2);
});

test("Codex reconciles sparse overlapping reset outliers without erasing an unconfirmed new cycle", () => {
  const now = Date.UTC(2026, 9, 31), reset = now + DAY_MS;
  const common = Array.from({ length: 20 }, (_, i) => weeklySample(now - 60_000 + i * 1000, reset, 30));
  const earlyOutlier = weeklySample(now - 59_500, reset + 158_000, 30);
  const timeline = buildQuotaTimeline([...common, earlyOutlier], { pool: "codex-10080", now });
  assert.equal(timeline.cycles.length, 1);
  assert.equal(timeline.cycles[0].sampleCount, 21);
  const laterUnknown = weeklySample(now - 10_000, reset + 158_000, 30);
  assert.equal(groupCycles([...common, laterUnknown], "codex-10080", now).length, 2);
});

test("live Codex readings win timestamp ties after overlapping groups are reconciled", () => {
  const now = Date.UTC(2026, 9, 31), reset = now + DAY_MS;
  const common = Array.from({ length: 6 }, (_, i) => weeklySample(now - 60_000 + i * 1000, reset, 50));
  const older = weeklySample(now - 50_000, reset + 100_000, 50);
  const live = weeklySample(now - 50_000, reset, 51);
  const timeline = buildQuotaTimeline([...common, older], { pool: "codex-10080", now, live: [live] });
  assert.equal(timeline.cycles.length, 1);
  assert.equal(timeline.cycle.endRemaining, 49);
  assert.equal(timeline.series.at(-1).usedPercent, 51);
});

test("only the latest observed cycle is current after early resets", () => {
  const now = Date.UTC(2026, 8, 12, 12);
  const resets = [Date.UTC(2026, 8, 14), Date.UTC(2026, 8, 15), Date.UTC(2026, 8, 19)];
  const samples = resets.map((reset) => weeklySample(reset - 7 * DAY_MS + 1000, reset));
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.equal(timeline.cycles.length, 3);
  assert.equal(timeline.cycles.filter((cycle) => cycle.current).length, 1);
  assert.equal(timeline.cycle.endAt, resets[2]);
  assert.equal(timeline.cycles.filter((cycle) => cycle.label.startsWith("当前")).length, 1);
});

test("a live early reset creates a cycle even while the old deadline is still in the future", () => {
  const now = Date.UTC(2026, 8, 12, 12);
  const oldReset = now + DAY_MS;
  const newReset = now + 7 * DAY_MS;
  const samples = [weeklySample(now - DAY_MS, oldReset, 83)];
  const live = [weeklySample(now, newReset, 0)];
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now, live });
  assert.equal(timeline.cycles.length, 2);
  assert.equal(timeline.cycle.endAt, newReset);
  assert.equal(timeline.cycle.endRemaining, 100);
  assert.equal(timeline.cycles.filter((cycle) => cycle.current).length, 1);
  const past = buildQuotaTimeline(samples, { pool: "codex-10080", now, live, cycleKey: `reset:${oldReset}` });
  assert.equal(past.cycle.current, false);
  assert.equal(past.cycle.endRemaining, 17);
  assert.equal(past.series.some((point) => point.at === now && !point.projected), false);
  assert.equal(past.series.some((point) => point.at > now), false);
});

test("current follows observation order even if the new deadline is earlier", () => {
  const now = Date.UTC(2026, 8, 12, 12);
  const samples = [weeklySample(now - 1000, now + 7 * DAY_MS), weeklySample(now, now + DAY_MS)];
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.equal(timeline.cycle.endAt, now + DAY_MS);
  assert.equal(timeline.cycles.filter((cycle) => cycle.current).length, 1);
});

test("same-day early resets show times and selecting a cycle preserves the labels", () => {
  const first = Date.UTC(2026, 8, 15, 4);
  const second = first + 3_600_000;
  const now = second - DAY_MS;
  const samples = [weeklySample(first - 7 * DAY_MS + 1000, first), weeklySample(second - 7 * DAY_MS + 1000, second)];
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.equal(timeline.cycles.length, 2);
  assert.ok(/\d{2}:\d{2}/.test(timeline.cycles[1].label));
  assert.equal(timeline.cycles[1].endAt, second - 7 * DAY_MS);
  assert.equal(timeline.cycles[1].interrupted, true);
  const selected = buildQuotaTimeline(samples, { pool: "codex-10080", now, cycleKey: `reset:${first}` });
  assert.deepEqual(selected.cycles, timeline.cycles);
});

test("reset tolerance does not chain indefinitely or apply to Cursor billing dates", () => {
  const now = Date.UTC(2026, 8, 12, 12);
  const reset = now + DAY_MS;
  const samples = [0, 40_000, 80_000].map((offset, index) => weeklySample(now - 2000 + index, reset + offset));
  assert.equal(groupCycles(samples, "codex-10080", now).length, 2);
  const cursor = samples.map((sample) => ({ ...sample, source: "cursor", pool: "cursor-models" }));
  assert.equal(groupCycles(cursor, "cursor-models", now).length, 3);
});

test("expired live data is not marked current, and stale live data cannot overwrite newer history", () => {
  const now = Date.UTC(2026, 8, 12, 12);
  const reset = now + DAY_MS;
  const timeline = buildQuotaTimeline([weeklySample(now, reset, 40)], { pool: "codex-10080", now,
    live: [weeklySample(now - 1000, reset, 20)] });
  assert.equal(timeline.cycle.endRemaining, 60);
  assert.deepEqual(timeline.series.map((point) => point.usedPercent), [20, 40]);
  const expired = buildQuotaTimeline([], { pool: "codex-10080", now,
    live: [weeklySample(now - 2000, now - 1000)] });
  assert.equal(expired.cycle.current, false);
});

test("early grants shorten old cycles, their curves and references without shifting their starts", () => {
  const starts = [Date.UTC(2026, 8, 7, 2), Date.UTC(2026, 8, 8, 23), Date.UTC(2026, 8, 12, 16)];
  const resets = starts.map((start) => start + 7 * DAY_MS);
  const now = starts[2] + 3_600_000;
  const samples = starts.flatMap((start, index) => [
    weeklySample(start + 1000, resets[index], 0),
    weeklySample(start + 60_000, resets[index], 20 + index * 10),
  ]);
  // Old windows can still be reported after a grant, even after the latest
  // observation of the replacement window. They must not reopen the old one.
  samples.push(weeklySample(now, resets[0], 90));
  const before = JSON.stringify(samples);
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.equal(timeline.cycles.length, 3);
  assert.equal(timeline.cycles.filter((cycle) => cycle.current).length, 1);
  assert.equal(timeline.cycle.key, `reset:${resets[2]}`);
  for (let index = 0; index < 2; index += 1) {
    const past = buildQuotaTimeline(samples, { pool: "codex-10080", now, cycleKey: `reset:${resets[index]}` });
    assert.equal(past.cycle.startAt, starts[index]);
    assert.equal(past.cycle.endAt, starts[index + 1]);
    assert.equal(past.cycle.scheduledEndAt, resets[index]);
    assert.equal(past.cycle.interrupted, true);
    assert.match(past.cycle.label, /提前重置/);
    assert.deepEqual(past.cycle.reference, { startAt: starts[index], endAt: starts[index + 1], estimated: true });
    assert.equal(past.cycle.endRemaining, 80 - index * 10);
    assert.equal(past.series.at(-1).at, starts[index + 1]);
    assert.equal(past.series.at(-1).projected, true);
    assert.ok(past.series.every((point) => point.at >= starts[index] && point.at <= starts[index + 1]));
  }
  assert.equal(JSON.stringify(samples), before);
});

test("the next deadline identifies an early reset even if its first sample arrives late", () => {
  const start = Date.UTC(2026, 8, 7);
  const grant = start + 2 * DAY_MS;
  const now = grant + DAY_MS;
  const samples = [weeklySample(start + 1000, start + 7 * DAY_MS, 20),
    weeklySample(now, grant + 7 * DAY_MS, 10)];
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.equal(timeline.cycles[1].endAt, grant);
  assert.equal(timeline.cycles[0].startAt, grant);
  assert.notEqual(timeline.cycles[1].endAt, now);
});

test("natural resets and inactive gaps retain their original ends", () => {
  const start = Date.UTC(2026, 8, 1);
  const second = start + 7 * DAY_MS;
  const third = second + 10 * DAY_MS;
  const now = third + DAY_MS;
  const samples = [start, second, third].map((at) => weeklySample(at + 1000, at + 7 * DAY_MS));
  const timeline = buildQuotaTimeline(samples, { pool: "codex-10080", now });
  assert.ok(timeline.cycles.every((cycle) => !cycle.interrupted));
  assert.equal(timeline.cycles[2].endAt, second);
  assert.equal(timeline.cycles[1].endAt, second + 7 * DAY_MS);
  assert.equal(timeline.cycles[0].startAt, third);
});

test("5-hour allowances also close at early reset boundaries", () => {
  const start = Date.UTC(2026, 8, 12);
  const grant = start + 2 * 3_600_000;
  const now = grant + 60_000;
  const samples = [start, grant].map((at) => ({ source: "codex", pool: "primary-300",
    windowMinutes: 300, timestamp: at + 1000, resetsAt: at + 5 * 3_600_000, usedPercent: 10 }));
  const timeline = buildQuotaTimeline(samples, { pool: "codex-300", now });
  assert.equal(timeline.cycles[1].endAt, grant);
  assert.equal(timeline.cycles[1].interrupted, true);
  assert.equal(timeline.cycles[0].startAt, grant);
});

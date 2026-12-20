const test = require("node:test");
const assert = require("node:assert/strict");
const { UsageHistory } = require("../src/history.cjs");
const { range, build, weeks } = require("../src/renderer/activity-calendar.js");

class FixtureHistory extends UsageHistory {
  migrateLegacyHistory() {}
}

function localDay(year, month, day, hour = 0) {
  return new Date(year, month - 1, day, hour).getTime();
}

test("contribution weeks start on Monday and color only days with usage", () => {
  const now = localDay(2026, 10, 30, 15);
  assert.equal(new Date(now).getDay(), 5);
  const calendar = build([
    { start: now, total: 10, count: 1 },
    { start: localDay(2026, 10, 30, 18), total: 3, count: 2 },
    { day: "2026-10-01", total: 80, count: 4 },
    { day: "2026-02-31", total: 50, count: 1 },
    { start: localDay(2020, 1, 1, 12), total: 999, count: 9 },
    { start: localDay(2026, 10, 8, 12), total: 20, count: 1 },
    { start: localDay(2026, 10, 9, 12), total: 30, count: 1 },
    { start: localDay(2026, 10, 12, 12), total: 40, count: 1 },
    { start: localDay(2026, 10, 13, 12), total: 50, count: 1 },
    { start: localDay(2026, 10, 14, 12), total: 60, count: 1 },
    { start: localDay(2026, 10, 15, 12), total: 70, count: 1 },
  ], now);
  assert.equal(weeks, 53);
  assert.equal(calendar.weeks.length, 53);
  const days = calendar.weeks.flatMap((week) => week.days);
  assert.equal(days.length, 53 * 7);
  for (const week of calendar.weeks) {
    assert.equal(week.days.length, 7);
    assert.equal(new Date(week.days[0].start).getDay(), 1);
    assert.equal(new Date(week.days[6].start).getDay(), 0);
  }
  for (let index = 1; index < days.length; index += 1) {
    const next = new Date(days[index - 1].start);
    next.setDate(next.getDate() + 1);
    assert.equal(days[index].start, next.getTime());
    assert.equal(new Date(days[index].start).getHours(), 0);
  }
  const today = days.find((day) => day.today);
  assert.equal(today.total, 13);
  assert.equal(today.count, 3);
  assert.equal(today.level, 1);
  assert.equal(days.filter((day) => day.future).length, 2);
  assert.ok(days.filter((day) => day.future).every((day) => day.total === 0 && day.level === 0));
  assert.equal(days.find((day) => day.total === 80).level, 4);
  assert.equal(calendar.total, 13 + 80 + 20 + 30 + 40 + 50 + 60 + 70);
  assert.equal(calendar.peak, 80);
  assert.equal(calendar.activeDays, 8);
  assert.ok(!days.some((day) => day.total === 999 || day.total === 50 && day.count === 1 && new Date(day.start).getMonth() === 1));
  assert.ok(calendar.weeks.some((week) => week.label === "10月"));
  assert.ok(calendar.weeks[0].label);
  const flat = build([
    { start: localDay(2026, 10, 2, 12), total: 5, count: 1 },
    { start: localDay(2026, 10, 3, 12), total: 5, count: 1 },
  ], now);
  assert.ok(flat.weeks.flatMap((week) => week.days).filter((day) => day.total === 5).every((day) => day.level === 4));
  const contrast = build([
    { start: localDay(2026, 10, 2, 12), total: 10, count: 1 },
    { start: localDay(2026, 10, 3, 12), total: 100, count: 1 },
  ], now);
  const colored = Object.fromEntries(contrast.weeks.flatMap((week) => week.days).filter((day) => day.total).map((day) => [day.total, day.level]));
  assert.deepEqual(colored, { 10: 1, 100: 4 });
  const bounds = range(now);
  assert.equal(new Date(bounds.start).getDay(), 1);
  assert.ok(bounds.tomorrow > bounds.today);
});

test("daily totals follow local midnights, sum every source, and refresh after new events", () => {
  const history = new FixtureHistory(":memory:");
  try {
    const midnight = localDay(2026, 10, 30);
    const event = (eventKey, timestamp, input, count = 1, source = "codex") => ({
      source, eventKey, timestamp, model: "demo", input, output: 1, cacheRead: 2, cacheWrite: 3, count,
    });
    history.upsertEvents([
      event("before", midnight - 1, 4),
      event("on", midnight, 6),
      event("cursor", midnight + 1000, 7, 2, "cursor"),
      event("codex:review-turn:review", midnight + 2000, 8, 9),
      event("outside", midnight - 400 * 86_400_000, 999),
    ]);
    const bounds = range(midnight + 60_000);
    const first = history.dailyTokenTotals(bounds.start, bounds.tomorrow);
    const on = first.find((row) => row.day === "2026-10-30");
    const before = first.find((row) => row.day === "2026-10-29");
    assert.equal(before.total, 4 + 1 + 2 + 3);
    assert.equal(before.count, 1);
    assert.equal(on.total, (6 + 1 + 2 + 3) + (7 + 1 + 2 + 3) + (8 + 1 + 2 + 3));
    assert.equal(on.count, 1 + 2);
    assert.deepEqual(on.models.map((row) => row.source).sort(), ["codex", "cursor"]);
    assert.equal(on.models.find((row) => row.source === "cursor").model, "demo");
    assert.equal(first.some((row) => row.total >= 999), false);
    history.upsertEvents([event("later", midnight + 3000, 5)]);
    const second = history.dailyTokenTotals(bounds.start, bounds.tomorrow).find((row) => row.day === "2026-10-30");
    assert.equal(second.total, on.total + 5 + 1 + 2 + 3);
    assert.equal(second.count, on.count + 1);
    const calendar = build(history.dailyTokenTotals(0, bounds.tomorrow), midnight + 60_000);
    assert.equal(calendar.weeks.flatMap((week) => week.days).find((day) => day.today).total, second.total);
  } finally {
    history.close();
  }
});

// Monday-start year of daily token totals, shaped like a contribution graph.
// Levels compare days that actually have usage; empty days stay at zero.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ActivityCalendar = api;
})(typeof window === "object" ? window : globalThis, function () {
  const WEEKS = 53;
  const LABEL_GAP = 4;

  function startOfLocalDay(timestamp) {
    const date = new Date(timestamp);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  function addLocalDays(timestamp, days) {
    const date = new Date(timestamp);
    date.setDate(date.getDate() + days);
    return date.getTime();
  }

  function mondayOnOrBefore(dayStart) {
    const date = new Date(dayStart);
    const weekday = date.getDay();
    date.setDate(date.getDate() - (weekday === 0 ? 6 : weekday - 1));
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  }

  function range(now = Date.now()) {
    const today = startOfLocalDay(now);
    const start = addLocalDays(mondayOnOrBefore(today), -(WEEKS - 1) * 7);
    return { start, today, tomorrow: addLocalDays(today, 1), weeks: WEEKS };
  }

  function dayKey(row) {
    if (!row || typeof row !== "object") return null;
    if (typeof row.day === "string") {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(row.day);
      if (!match) return null;
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);
      const date = new Date(year, month - 1, day);
      if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
      date.setHours(0, 0, 0, 0);
      return date.getTime();
    }
    const start = Number(row.start);
    return Number.isFinite(start) ? startOfLocalDay(start) : null;
  }

  function levelScale(totals) {
    const positive = totals.filter((value) => value > 0).sort((a, b) => a - b);
    if (!positive.length) return () => 0;
    if (positive[0] === positive[positive.length - 1]) return (total) => (total > 0 ? 4 : 0);
    const span = positive.length - 1;
    return (total) => {
      if (!(total > 0)) return 0;
      let below = 0;
      for (const value of positive) if (value < total) below += 1;
      const rank = below / span;
      if (rank <= 0.25) return 1;
      if (rank <= 0.5) return 2;
      if (rank <= 0.75) return 3;
      return 4;
    };
  }

  function labelWeeks(weeks) {
    let previous = -LABEL_GAP;
    for (let column = 0; column < weeks.length; column += 1) {
      const week = weeks[column];
      const visible = week.days.filter((day) => !day.future);
      const firstOfMonth = visible.find((day) => new Date(day.start).getDate() === 1);
      const anchor = firstOfMonth || (column === 0 ? visible[0] : null);
      if (!anchor || column - previous < LABEL_GAP) {
        week.label = "";
        continue;
      }
      week.label = `${new Date(anchor.start).getMonth() + 1}月`;
      previous = column;
    }
  }

  function build(rows, now = Date.now()) {
    const bounds = range(now);
    const totals = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const key = dayKey(row);
      if (key == null || key < bounds.start || key > bounds.today) continue;
      const current = totals.get(key) || { total: 0, count: 0, models: [] };
      const total = Number(row.total);
      const count = Number(row.count);
      const tokens = Number.isFinite(total) && total > 0 ? total : 0;
      const requests = Number.isFinite(count) && count > 0 ? count : 0;
      current.total += tokens;
      current.count += requests;
      const nested = Array.isArray(row.models) ? row.models : row.model ? [row] : [];
      for (const model of nested) {
        const modelTotal = Number(model.total);
        const modelCount = Number(model.count);
        current.models.push({
          source: model.source || row.source || "unknown",
          model: String(model.model),
          total: Number.isFinite(modelTotal) && modelTotal > 0 ? modelTotal : 0,
          count: Number.isFinite(modelCount) && modelCount > 0 ? modelCount : 0,
          costCents: model.costCents == null || !Number.isFinite(Number(model.costCents)) ? null : Number(model.costCents),
          unpriced: Math.max(0, Number(model.unpriced) || 0),
        });
      }
      totals.set(key, current);
    }
    const weeks = [];
    const sunday = addLocalDays(mondayOnOrBefore(bounds.today), 6);
    for (let cursor = new Date(bounds.start); cursor.getTime() <= sunday; cursor.setDate(cursor.getDate() + 1)) {
      const start = cursor.getTime();
      if (!weeks.length || cursor.getDay() === 1) weeks.push({ label: "", days: [] });
      const future = start > bounds.today;
      const usage = future ? null : totals.get(start);
      weeks[weeks.length - 1].days.push({
        start,
        total: usage ? usage.total : 0,
        count: usage ? usage.count : 0,
        models: usage?.models || [],
        level: 0,
        future,
        today: start === bounds.today,
      });
    }
    const scale = levelScale(weeks.flatMap((week) => week.days).filter((day) => !day.future).map((day) => day.total));
    let total = 0;
    let peak = 0;
    let activeDays = 0;
    for (const week of weeks) {
      for (const day of week.days) {
        if (day.future) continue;
        day.level = scale(day.total);
        total += day.total;
        if (day.total > peak) peak = day.total;
        if (day.total > 0) activeDays += 1;
      }
    }
    labelWeeks(weeks);
    return { start: bounds.start, today: bounds.today, total, peak, activeDays, weeks };
  }

  return { range, build, weeks: WEEKS };
});

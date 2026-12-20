function localDate(at) {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function periodBounds(at, period) {
  const date = new Date(at);
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  if (period === "week") start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  else if (period === "month") start.setDate(1);
  else if (period === "year") start.setMonth(0, 1);
  const end = new Date(start);
  if (period === "year") end.setFullYear(end.getFullYear() + 1);
  else if (period === "month") end.setMonth(end.getMonth() + 1);
  else end.setDate(end.getDate() + (period === "week" ? 7 : 1));
  return { key: localDate(start), startAt: start.getTime(), endAt: end.getTime(),
    label: `${localDate(start)} – ${localDate(end.getTime() - 1)}` };
}
function rememberCycle(groups, at, period) {
  if (!Number.isFinite(at)) return;
  const bounds = periodBounds(at, period);
  if (!groups.has(bounds.key)) groups.set(bounds.key, bounds);
}
function cyclesFromTimestamps(timestamps, period, now) {
  const groups = new Map();
  rememberCycle(groups, now, period);
  for (const at of timestamps) rememberCycle(groups, at, period);
  return [...groups.values()].sort((a, b) => b.startAt - a.startAt);
}
function cyclesCovering(minAt, maxAt, period, now) {
  const groups = new Map();
  rememberCycle(groups, now, period);
  if (Number.isFinite(minAt) && Number.isFinite(maxAt)) {
    let at = periodBounds(Math.min(minAt, now), period).startAt;
    const last = periodBounds(Math.max(maxAt, now), period).startAt;
    for (let guard = 0; at <= last && guard < 4000; guard += 1) {
      const bounds = periodBounds(at, period);
      if (!groups.has(bounds.key)) groups.set(bounds.key, bounds);
      at = bounds.endAt;
    }
  }
  return [...groups.values()].sort((a, b) => b.startAt - a.startAt);
}
function buildBalanceTimeline(samples, { currency = "CNY", range = "day", cycleKey, now = Date.now(), cycles: presetCycles = null } = {}) {
  samples = samples.filter((sample) => sample.currency === currency && Number.isFinite(sample.at) && Number.isFinite(sample.balance))
    .sort((a, b) => a.at - b.at);
  const period = ["day", "week", "month", "year"].includes(range) ? range : "day";
  const cycles = presetCycles || cyclesFromTimestamps(samples.map((sample) => sample.at), period, now);
  const cycle = cycles.find((entry) => entry.key === cycleKey) || cycles[0];
  if (!cycle) {
    return { kind: "balance", currency, range: period, cycles, cycle: null, series: [], sampleCount: 0,
      reconstructedCount: 0, change: null };
  }
  const actual = samples.filter((sample) => sample.at >= cycle.startAt && sample.at < cycle.endAt);
  // Keep every observation in SQLite. Limit drawing density while retaining
  // each time bucket's endpoints and extrema (including top-ups).
  let series = actual;
  if (actual.length > 1200) {
    const buckets = new Map();
    const span = Math.max(1, actual.at(-1).at - actual[0].at);
    for (const sample of actual) {
      const key = Math.min(299, Math.floor((sample.at - actual[0].at) / span * 300));
      const bucket = buckets.get(key) || { first: sample, last: sample, min: sample, max: sample };
      bucket.last = sample;
      if (sample.balance < bucket.min.balance) bucket.min = sample;
      if (sample.balance > bucket.max.balance) bucket.max = sample;
      buckets.set(key, bucket);
    }
    series = [...new Map([...buckets.values()].flatMap((bucket) => [bucket.first, bucket.min, bucket.max, bucket.last])
      .map((sample) => [sample.at, sample])).values()].sort((a, b) => a.at - b.at);
  }
  cycle.startRemaining = series[0]?.balance ?? null;
  cycle.endRemaining = series.at(-1)?.balance ?? null;
  return { kind: "balance", currency, range: period, cycles, cycle, series, sampleCount: actual.length,
    reconstructedCount: actual.filter((sample) => sample.origin === "platform-ledger-daily").length,
    change: series.length > 1 ? series.at(-1).balance - series[0].balance : null };
}
module.exports = { buildBalanceTimeline, cyclesCovering, cyclesFromTimestamps, localDate };

const { createHash } = require("node:crypto");
const { isKimiMonthlyPool, kimiMonthlyReference } = require("./kimi-quota-cycle.cjs");
const { remaining: officialRemaining } = require("./renderer/official-quota.js");
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
// Session records and reset-after response headers can disagree by seconds.
const CODEX_RESET_TOLERANCE_MS = 60_000;
// Isolated response deadlines can differ from the repeatedly observed one.
const CODEX_OUTLIER_RESET_DISTANCE_MS = 3 * CODEX_RESET_TOLERANCE_MS;
const CODEX_OUTLIER_NEIGHBOR_MS = 5 * 60_000;
// Claude resets are inferred from 15-minute samples.
const CLAUDE_RESET_TOLERANCE_MS = 20 * 60_000;
const ANTIGRAVITY_RESET_TOLERANCE_MS = 2 * 60_000;

const isRetiredGeminiDesktopPool = id => String(id || "").startsWith("antigravity-gemini-desktop-");

const QUOTA_POOLS = [
  { id: "zcode-300", source: "zcode", label: "ZCode 5 小时", typicalMs: 5 * HOUR_MS },
  { id: "zcode-10080", source: "zcode", label: "ZCode 每周", typicalMs: 7 * DAY_MS },
  { id: "zcode-month", source: "zcode", label: "ZCode 月度工具", typicalMs: null },
  { id: "kimi-300", source: "kimi", label: "Kimi Code 5 小时", typicalMs: 5 * HOUR_MS },
  { id: "kimi-10080", source: "kimi", label: "Kimi Code 每周", typicalMs: 7 * DAY_MS },
  { id: "kimi-month-total", source: "kimi", label: "Kimi Code 月度总额度", typicalMs: null },
  { id: "kimi-month-code", source: "kimi", label: "Kimi Code 月度 Code", typicalMs: null },
  { id: "cursor-models", source: "cursor", label: "Cursor 模型池", typicalMs: 30 * DAY_MS },
  { id: "cursor-weekly", source: "cursor", label: "X 共享周额度", typicalMs: 7 * DAY_MS },
  { id: "other-models", source: "cursor", label: "Cursor 三方模型池", typicalMs: 30 * DAY_MS },
  { id: "codex-300", source: "codex", label: "Codex 5 小时", typicalMs: 5 * HOUR_MS },
  { id: "codex-10080", source: "codex", label: "Codex 每周", typicalMs: 7 * DAY_MS },
  { id: "claude-300", source: "claude", label: "Claude 5 小时", typicalMs: 5 * HOUR_MS },
  { id: "claude-10080", source: "claude", label: "Claude 每周", typicalMs: 7 * DAY_MS },
  { id: "devin-1440", source: "devin", label: "Devin 每日", typicalMs: DAY_MS },
  { id: "devin-10080", source: "devin", label: "Devin 每周", typicalMs: 7 * DAY_MS },
];

function finite(value) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function clampPercent(value) {
  const number = finite(value);
  return number == null ? null : Math.min(100, Math.max(0, number));
}

function remainingOf(usedPercent) {
  const used = clampPercent(usedPercent);
  return used == null ? null : Math.round((100 - used) * 100) / 100;
}

function windowMinutesOf(sample) {
  if (sample?.source === 'antigravity') return finite(sample?.windowMinutes);
  if (sample?.source === 'zcode' && String(sample.pool).startsWith('zcode-bucket-')) return null;
  const listed = finite(sample?.windowMinutes);
  if (listed != null) return listed;
  const match = String(sample?.pool || "").match(/(\d+)$/);
  return match ? Number(match[1]) : null;
}

function poolIdOf(sample) {
  if (sample?.source === "cursor") {
    if (String(sample.pool).startsWith("cursor-weekly")) return "cursor-weekly";
    return String(sample.pool).startsWith("cursor-models") ? "cursor-models" : "other-models";
  }
  if (["kimi", "zcode", "antigravity"].includes(sample?.source)) return String(sample.pool || sample.id || `${sample.source}-unknown`).split(":")[0];
  const minutes = windowMinutesOf(sample);
  if (sample?.source === "devin") return `devin-${minutes}`;
  const prefix = sample?.source === "claude" ? "claude" : "codex";
  if (minutes != null && minutes <= 360) return `${prefix}-300`;
  if (minutes != null && minutes >= 6 * 24 * 60) return `${prefix}-10080`;
  if (minutes != null) return `${prefix}-${minutes}`;
  return String(sample?.pool || "unknown");
}

function poolMeta(poolId) {
  if (String(poolId).startsWith("antigravity-")) return { id: poolId, source: "antigravity", label: poolId, typicalMs: null };
  return QUOTA_POOLS.find((item) => item.id === poolId) || {
    id: poolId,
    source: String(poolId).startsWith('zcode-') ? 'zcode' : String(poolId).startsWith("kimi") ? "kimi" : String(poolId).startsWith("devin") ? "devin" : String(poolId).startsWith("codex") ? "codex" : String(poolId).startsWith("claude") ? "claude" : "cursor",
    label: poolId,
    typicalMs: DAY_MS,
  };
}

function formatCycleRange(startAt, endAt, typicalMs, includeTime = false) {
  const start = finite(startAt);
  const end = finite(endAt);
  if (start == null && end == null) return "未知周期";
  const short = includeTime || typicalMs <= 12 * HOUR_MS
    || (start != null && end != null && new Date(start).toDateString() === new Date(end).toDateString());
  const stamp = (value) => {
    const date = new Date(value);
    const month = `${date.getMonth() + 1}月${date.getDate()}日`;
    if (!short) return month;
    return `${month} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  };
  if (start != null && end != null) return `${stamp(start)} – ${stamp(end)}`;
  if (end != null) return `至 ${stamp(end)}`;
  return `${stamp(start)} 起`;
}

function normalizeSample(raw) {
  const timestamp = finite(raw?.timestamp) ?? finite(raw?.bucket);
  if (timestamp == null) return null;
  const usedPercent = clampPercent(raw.usedPercent ?? raw.used_percent);
  return {
    source: String(raw.source || ""),
    pool: String(raw.pool || ""),
    timestamp,
    usedPercent,
    remainingPercent: remainingOf(usedPercent),
    windowMinutes: windowMinutesOf(raw),
    resetsAt: finite(raw.resetsAt ?? raw.resets_at),
    startsAt: finite(raw.startsAt),
  };
}

function livePointsFromSnapshot(data, now = Date.now()) {
  if (!data) return [];
  const at = finite(data.fetchedAt) || now;
  const observed = (pool) => {
    const left = officialRemaining(pool, at);
    return left == null ? null : 100 - left;
  };
  const points = [];
  if (data.cursorModels) {
    points.push({
      source: "cursor",
      pool: data.cursorModels.samplePool || data.cursorModels.quotaPool || "cursor-models",
      timestamp: data.cursorModels.sampledAt ?? at,
      usedPercent: observed(data.cursorModels),
      windowMinutes: data.cursorModels.windowMinutes,
      resetsAt: data.cursorModels.resetsAt ?? (data.subscriptionKind === "x-subscription" ? null : data.billingCycleEnd),
      startsAt: data.cursorModels.startsEstimated ? null : data.cursorModels.startsAt ?? (data.subscriptionKind === "x-subscription" ? null : data.billingCycleStart),
    });
  }
  if (data.otherModels) {
    points.push({
      source: "cursor",
      pool: data.otherModels.samplePool || "other-models",
      timestamp: data.otherModels.sampledAt ?? at,
      usedPercent: observed(data.otherModels),
      resetsAt: data.otherModels.resetsAt ?? data.billingCycleEnd,
      startsAt: data.otherModels.startsAt ?? data.billingCycleStart,
    });
  }
  const windows = Array.isArray(data.codex?.quota?.windows) && data.codex.quota.windows.length
    ? data.codex.quota.windows
    : [data.codex?.quota?.primary, data.codex?.quota?.secondary].filter(Boolean);
  for (const window of windows) {
    if (window.expired) continue;
    points.push({
      source: "codex",
      pool: `${window.slot || "window"}-${window.windowMinutes}`,
      timestamp: window.sampledAt ?? at,
      usedPercent: observed(window),
      windowMinutes: window.windowMinutes,
      resetsAt: window.resetsAt,
    });
  }
  for (const window of data.claude?.quota?.windows || []) {
    if (window.expired) continue;
    points.push({
      source: "claude",
      pool: window.pool,
      timestamp: window.sampledAt ?? at,
      usedPercent: observed(window),
      windowMinutes: window.windowMinutes,
      resetsAt: window.resetsAt,
    });
  }
  for (const window of data.devin?.quota?.windows || []) {
    if (window.expired || data.devin.subscription?.cached) continue;
    points.push({ source: "devin", ...window, timestamp: window.sampledAt });
  }
  for (const window of data.kimi?.quota?.windows || []) {
    if (window.expired || data.kimi.subscription?.cached) continue;
    points.push({ source: "kimi", ...window, timestamp: window.sampledAt });
  }
  for (const window of data.zcode?.quota?.windows || []) {
    if (window.expired || window.notStarted || window.inactive || window.cached || data.zcode.subscription?.cached) continue;
    points.push({ source: "zcode", ...window, timestamp: window.sampledAt });
  }
  for (const window of data.antigravity?.quota?.windows || []) {
    if (window.expired || window.inactive || data.antigravity.subscription?.cached) continue;
    points.push({ source: 'antigravity', ...window, timestamp: window.sampledAt });
  }
  return points.map(normalizeSample).filter(Boolean);
}

function assignCycleKey(sample, previous, typicalMs) {
  if (sample.resetsAt != null) return `reset:${sample.resetsAt}`;
  if (!previous) return `open:${sample.timestamp}`;
  const drop = (previous.usedPercent ?? 0) - (sample.usedPercent ?? 0);
  const gap = sample.timestamp - previous.timestamp;
  if (drop >= 12 || (typicalMs > 0 && gap > typicalMs * 1.25)) return `open:${sample.timestamp}`;
  return previous.cycleKey;
}

function resetMatches(key, resetAt, poolId) {
  if (resetAt == null || !key.startsWith("reset:")) return false;
  const tolerance = poolId.startsWith("codex") ? CODEX_RESET_TOLERANCE_MS
    : poolId.startsWith("claude") ? CLAUDE_RESET_TOLERANCE_MS
      : poolId.startsWith("antigravity-quota-") ? ANTIGRAVITY_RESET_TOLERANCE_MS : 0;
  return Math.abs(Number(key.slice(6)) - resetAt) <= tolerance;
}

function groupCycles(samples, poolId, now = Date.now()) {
  return groupNormalizedCycles(samples.map(normalizeSample).filter(Boolean), poolId, now);
}

function resetMode(points) {
  const counts = new Map();
  let best = null, max = 0;
  for (const point of points) {
    if (point.resetsAt == null) continue;
    const count = (counts.get(point.resetsAt) || 0) + 1;
    counts.set(point.resetsAt, count);
    if (count > max) { best = point.resetsAt; max = count; }
  }
  return best;
}

function matchingNearbyReading(points, sample) {
  let low = 0, high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid].timestamp < sample.timestamp) low = mid + 1;
    else high = mid;
  }
  const neighbors = [points[low - 1], points[low]].filter(Boolean)
    .sort((a, b) => Math.abs(a.timestamp - sample.timestamp) - Math.abs(b.timestamp - sample.timestamp));
  const closest = neighbors[0];
  return closest && Math.abs(closest.timestamp - sample.timestamp) <= CODEX_OUTLIER_NEIGHBOR_MS
    && closest.usedPercent != null && sample.usedPercent != null
    && Math.abs(closest.usedPercent - sample.usedPercent) <= 2;
}

function mergeOverlappingCodexOutliers(groups) {
  // Only reconcile a sparse group surrounded by much more numerous observations
  // with nearby deadlines and matching water levels. Clear resets and isolated
  // ambiguous readings remain separate cycles.
  const entries = [...groups.entries()].filter(([key]) => key.startsWith("reset:"))
    .sort((a, b) => a[1].length - b[1].length);
  for (const [key] of entries) {
    const points = groups.get(key);
    if (!points) continue;
    const mode = resetMode(points);
    const candidates = [...groups.entries()].filter(([otherKey, other]) => otherKey !== key
      && otherKey.startsWith("reset:") && other.length >= Math.max(3, points.length * 5)
      && other[0].timestamp <= points[0].timestamp
      && other.at(-1).timestamp >= points.at(-1).timestamp)
      .sort((a, b) => b[1].length - a[1].length);
    for (const [otherKey, other] of candidates) {
      if (Math.abs(resetMode(other) - mode) > CODEX_OUTLIER_RESET_DISTANCE_MS) continue;
      if (!points.every((point) => matchingNearbyReading(other, point))) continue;
      const merged = [...other, ...points].sort((a, b) => a.timestamp - b.timestamp || a.order - b.order)
        .map((point) => ({ ...point, cycleKey: otherKey }));
      groups.set(otherKey, merged);
      groups.delete(key);
      break;
    }
  }
}

function groupNormalizedCycles(samples, poolId, now, meta = poolMeta(poolId)) {
  const filtered = samples
    .filter((sample) => poolIdOf(sample) === poolId && sample.timestamp <= now)
    .sort((a, b) => a.timestamp - b.timestamp);
  const groups = new Map();
  let previous = null;
  let order = 0;
  const antigravity = meta.source === "antigravity";
  for (const sample of filtered) {
    // At full capacity the Hub can send a fresh now-plus-window deadline on
    // every poll. Anchor a used allowance to a deadline observed with usage.
    if (antigravity && (!(sample.usedPercent > 0) || sample.resetsAt == null)) continue;
    // Compare to a fixed group anchor, not the preceding sample, so small
    // successive changes cannot chain unrelated reset dates into one cycle.
    let cycleKey;
    for (const key of groups.keys()) {
      if (resetMatches(key, sample.resetsAt, poolId)) { cycleKey = key; break; }
    }
    cycleKey ||= assignCycleKey(sample, previous, meta.typicalMs);
    const tagged = { ...sample, cycleKey, order: order++ };
    if (!groups.has(cycleKey)) groups.set(cycleKey, []);
    groups.get(cycleKey).push(tagged);
    previous = tagged;
  }
  if (poolId.startsWith("codex")) mergeOverlappingCodexOutliers(groups);

  const cycles = [...groups.entries()].map(([key, observations]) => {
    // Live data supersedes a stored observation at the same timestamp.
    const points = [...new Map(observations.map((point) => [point.timestamp, point])).values()];
    const first = points[0];
    const last = points[points.length - 1];
    const endAt = (antigravity ? resetMode(points) : last.resetsAt) || last.timestamp;
    const startAt = last.resetsAt != null
      ? last.startsAt ?? Math.min(first.timestamp, last.resetsAt - meta.typicalMs)
      : first.timestamp;
    // Early resets can leave several old deadlines in the future. Only the
    // cycle from the latest observation can still be active.
    const current = key === previous?.cycleKey
      && (last.resetsAt != null ? last.resetsAt > now : meta.typicalMs == null || now - last.timestamp < meta.typicalMs);
    return {
      key,
      pool: poolId,
      label: formatCycleRange(startAt, endAt, meta.typicalMs),
      startAt,
      endAt,
      firstObservedAt: first.timestamp,
      windowMinutes: points.findLast((point) => point.windowMinutes > 0)?.windowMinutes ?? null,
      current,
      sampleCount: points.length,
      startRemaining: first.remainingPercent,
      endRemaining: last.remainingPercent,
      points: points.map((point) => ({
        at: point.timestamp,
        usedPercent: point.usedPercent,
        remainingPercent: point.remainingPercent,
      })),
    };
  });
  if (["codex", "claude", "devin", "kimi", "zcode", "antigravity"].includes(meta.source)) closeCodexCycles(cycles, now);
  if (antigravity) addAntigravityFullReadings(cycles, filtered, poolId, now);
  return cycles.sort((a, b) => (b.endAt || 0) - (a.endAt || 0));
}

function closeCodexCycles(cycles, now) {
  // First appearances establish the sequence of allowances. Later cached
  // observations of an old reset date must not reopen a superseded cycle.
  cycles.sort((a, b) => a.firstObservedAt - b.firstObservedAt);
  for (let i = 0; i < cycles.length; i += 1) {
    const cycle = cycles[i];
    cycle.scheduledEndAt = cycle.endAt;
    if (cycle.key.startsWith("reset:")) {
      const duration = cycle.windowMinutes > 0 ? cycle.windowMinutes * 60_000 : poolMeta(cycle.pool).typicalMs;
      cycle.startAt = duration > 0 ? Math.min(cycle.firstObservedAt, cycle.scheduledEndAt - duration) : cycle.firstObservedAt;
    }
    if (i && cycle.startAt <= cycles[i - 1].startAt) {
      // A corrected deadline can move backwards. In that case it cannot
      // establish an earlier new allowance; use its first observation.
      cycle.startAt = cycle.firstObservedAt;
    }
  }
  for (let i = 0; i < cycles.length; i += 1) {
    const cycle = cycles[i];
    const next = cycles[i + 1];
    cycle.endAt = Math.min(cycle.scheduledEndAt, next?.startAt ?? Infinity);
    cycle.interrupted = cycle.endAt < cycle.scheduledEndAt
      - (cycle.pool.startsWith("claude") ? CLAUDE_RESET_TOLERANCE_MS : CODEX_RESET_TOLERANCE_MS);
    cycle.current = !next && cycle.current;
    // Keep only observations inside the actual allowance. In particular,
    // cached old-window snapshots after an early reset are not old usage.
    cycle.points = cycle.points.filter((point) => point.at >= cycle.startAt && point.at <= cycle.endAt
      && (!next || point.at < next.startAt));
    cycle.sampleCount = cycle.points.length;
    cycle.startRemaining = cycle.points[0]?.remainingPercent ?? null;
    cycle.endRemaining = cycle.points.at(-1)?.remainingPercent ?? null;
    // Unlike an old cached record, the last newly observed window owns the
    // current state even when an earlier window was sampled more recently.
    if (!next && cycle.key.startsWith("reset:")) cycle.current = cycle.endAt > now;
    cycle.label = formatCycleRange(cycle.startAt, cycle.endAt, poolMeta(cycle.pool).typicalMs);
  }
}

function addAntigravityFullReadings(cycles, samples, poolId, now) {
  const point = (sample) => ({ at: sample.timestamp, usedPercent: sample.usedPercent, remainingPercent: sample.remainingPercent });
  for (const cycle of cycles) {
    const lastUse = cycle.points.at(-1)?.at;
    if (lastUse == null) continue;
    const firstFull = samples.findIndex((sample) => sample.timestamp > lastUse && sample.usedPercent != null);
    const full = samples[firstFull];
    const confirmation = full && samples.find((sample) => sample.timestamp > full.timestamp && sample.usedPercent != null);
    // A single full reading followed by the same active deadline is not a new
    // cycle. Close early only on a persistent recovery or a new used window.
    if (full?.usedPercent === 0 && full.timestamp < cycle.endAt
      && !resetMatches(cycle.key, full.resetsAt, poolId)
      && confirmation && (confirmation.usedPercent === 0 || confirmation.usedPercent > 0
        && confirmation.resetsAt != null && !resetMatches(cycle.key, confirmation.resetsAt, poolId))) {
      cycle.endAt = full.timestamp;
      cycle.current = false;
      cycle.interrupted = cycle.scheduledEndAt - cycle.endAt > ANTIGRAVITY_RESET_TOLERANCE_MS;
      cycle.label = formatCycleRange(cycle.startAt, cycle.endAt, poolMeta(poolId).typicalMs, cycle.windowMinutes <= 720);
    }
  }

  for (const [index, cycle] of cycles.entries()) {
    const first = cycle.points[0];
    if (!first) continue;
    const prior = samples.findLast((sample) => sample.timestamp < first.at && sample.usedPercent != null);
    // Retain a real full reading before the first use, at its own timestamp.
    // A full reading from inside the preceding allowance cannot open this one.
    if (prior?.usedPercent === 0 && prior.timestamp >= (cycles[index - 1]?.endAt ?? -Infinity)
      && (prior.timestamp <= cycle.startAt || resetMatches(cycle.key, prior.resetsAt, poolId))) {
      cycle.openingFullSample = point(prior);
    }
  }

  const latest = samples.findLast((sample) => sample.usedPercent != null);
  const active = cycles.find((cycle) => cycle.current);
  if (!latest) return;
  if (active && latest.timestamp < active.endAt) {
    if (latest.timestamp > active.points.at(-1)?.at) {
      active.points.push(point(latest));
      active.endRemaining = latest.remainingPercent;
      active.sampleCount = active.points.length;
    }
    return;
  }

  const lastEnd = cycles.at(-1)?.endAt ?? -Infinity;
  const unanchored = samples.filter((sample) => sample.timestamp >= lastEnd && sample.usedPercent != null);
  if (!unanchored.length) return;
  const startAt = unanchored[0].timestamp;
  // Unused buckets have no established deadline. Preserve their latest
  // official percentage as one open interval while they wait for use.
  cycles.push({ key: `open:${startAt}`, pool: poolId, startAt, endAt: now, current: true,
    open: true, label: latest.usedPercent === 0 ? "满额待使用" : "周期待确认", sampleCount: unanchored.length,
    startRemaining: unanchored[0].remainingPercent, endRemaining: latest.remainingPercent, points: unanchored.map(point) });
}

function downsample(points, maxPoints = 200) {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const picked = [];
  let lastIndex = -1;
  for (let i = 0; i < maxPoints; i += 1) {
    const index = Math.round(i * step);
    if (index === lastIndex) continue;
    picked.push(points[index]);
    lastIndex = index;
  }
  return picked;
}

function extendCompletedCycle(cycle, points, now) {
  // A superseded cycle may retain a future scheduled deadline. Do not draw
  // its old water level into the future as though it were still active.
  if (!cycle || cycle.current || cycle.endAt > now || !points.length) return points;
  const last = points[points.length - 1];
  if (!Number.isFinite(cycle.endAt) || cycle.endAt <= last.at) return points;
  return [...points, {
    at: cycle.endAt,
    usedPercent: last.usedPercent,
    remainingPercent: last.remainingPercent,
    projected: true,
  }];
}

function cycleReference(cycle, points, poolId) {
  if (!cycle?.key.startsWith("reset:")) return null;
  if (poolId.startsWith("zcode-")) return null;
  const endAt = cycle.endAt;
  if (!Number.isFinite(endAt)) return null;
  if (poolId.startsWith("antigravity-")) {
    return cycle.windowMinutes > 0 && Number.isFinite(cycle.startAt) && cycle.startAt < endAt
      ? { startAt: cycle.startAt, endAt, estimated: true }
      : null;
  }
  const matching = points.filter((point) => resetMatches(cycle.key, point.resetsAt, poolId));
  if (isKimiMonthlyPool(poolId)) {
    const first = matching.find(point => point.timestamp === cycle.firstObservedAt);
    return first ? kimiMonthlyReference({ ...first, pool: first.samplePool }, points) : null;
  }
  if (poolId.startsWith("codex") || poolId.startsWith("claude") || poolId.startsWith("devin") || poolId.startsWith("kimi")) {
    // The start is derived from a reset and duration rather than returned as an
    // explicit cycle start, even when the duration itself is known.
    return { startAt: cycle.startAt, endAt, estimated: true };
  }
  const explicit = matching.findLast((point) => point.startsAt != null && point.startsAt < endAt);
  if (explicit) return { startAt: explicit.startsAt, endAt, estimated: false };
  const previousEnd = points.reduce((latest, point) => point.resetsAt < endAt && point.resetsAt <= cycle.points[0]?.at ? Math.max(latest, point.resetsAt || 0) : latest, 0);
  const duration = endAt - previousEnd;
  if (poolId.startsWith("cursor") || poolId === "other-models") {
    if (previousEnd && duration >= 27 * DAY_MS && duration <= 32 * DAY_MS) return { startAt: previousEnd, endAt, estimated: false };
  }
  return { startAt: endAt - poolMeta(poolId).typicalMs, endAt, estimated: true };
}

function collapseSameNameZcodePools(registry) {
  const groups = new Map();
  for (const item of registry) {
    if (item.source !== "zcode" || !/^zcode-bucket-[a-f0-9]{24}$/.test(item.id)) continue;
    const label = item.label || item.id;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item);
  }
  const memberOf = new Map();
  const collapsed = [];
  const emitted = new Set();
  for (const item of registry) {
    const siblings = groups.get(item.label || item.id);
    if (!siblings || siblings.length < 2) {
      collapsed.push(item);
      continue;
    }
    if (emitted.has(item.label)) continue;
    emitted.add(item.label);
    const id = `zcode-kind-${createHash("sha256").update(item.label).digest("hex").slice(0, 24)}`;
    collapsed.push({ id, source: "zcode", label: item.label, typicalMs: null });
    for (const member of siblings) memberOf.set(member.id, id);
  }
  return { registry: collapsed, memberOf };
}

function cyclesForPool(points, poolId, now) {
  const instances = [...new Set(points.map((point) => point.instance || poolId))];
  if (instances.length <= 1) return groupNormalizedCycles(points, poolId, now, poolMeta(poolId));
  // Same-named grants run side by side. Each grant keeps its own reset sequence
  // instead of being treated as one allowance replacing the previous one.
  const cycles = [];
  for (const instance of instances) {
    const rows = points.filter((point) => point.instance === instance).map((point) => ({ ...point, pool: instance }));
    for (const cycle of groupNormalizedCycles(rows, instance, now, poolMeta(instance))) {
      cycles.push({ ...cycle, pool: poolId, key: `${instance}:${cycle.key}`, instance });
    }
  }
  return cycles.sort((a, b) => (b.endAt || 0) - (a.endAt || 0) || String(a.key).localeCompare(String(b.key)));
}

function buildQuotaTimeline(samples, {
  pool = "cursor-models",
  cycleKey = null,
  now = Date.now(),
  live = [],
  definitions = [],
  presenceOnly = false,
} = {}) {
  if (isRetiredGeminiDesktopPool(pool)) pool = "cursor-models";
  // Include live data before grouping: an early reset may not be persisted yet.
  // Normalize once and partition once. Keep input order for cycle references;
  // grouping sorts its own filtered array and live points still win ties.
  const listed = [...new Map([...QUOTA_POOLS, ...(Array.isArray(definitions) ? definitions : []).filter(p =>
    p?.source === 'zcode' && /^zcode-bucket-[a-f0-9]{24}$/.test(p.id)
    || p?.source === 'antigravity' && /^antigravity-quota-[a-f0-9]{24}$/.test(p.id),
  )].map(p => [p.id, p])).values()];
  const { registry, memberOf } = collapseSameNameZcodePools(listed);
  const byPool = new Map(registry.map((item) => [item.id, []]));
  if (presenceOnly) {
    const seen = new Set();
    for (const raw of [...samples, ...live]) {
      const instance = poolIdOf(raw);
      const display = memberOf.get(instance) || instance;
      if (!byPool.has(display)) continue;
      const timestamp = finite(raw?.timestamp) ?? finite(raw?.bucket);
      if (timestamp != null && timestamp <= now) seen.add(display);
    }
    return { pools: registry.map((item) => ({ ...item, hasData: seen.has(item.id) })) };
  }
  for (const [rows, isLive] of [[samples, false], [live, true]]) {
    for (const raw of rows) {
      if (isRetiredGeminiDesktopPool(raw?.pool)) continue;
      const point = normalizeSample(raw);
      if (!point || (isLive && point.remainingPercent == null)) continue;
      const instance = poolIdOf(point);
      const display = memberOf.get(instance) || instance;
      if (!byPool.has(display)) continue;
      byPool.get(display).push({ ...point, pool: display, instance, samplePool: point.pool });
    }
  }
  const available = registry.filter((item) => (byPool.get(item.id) || []).some((point) => point.timestamp <= now));
  const requested = memberOf.get(String(pool)) || pool;
  const poolId = (String(requested).startsWith('zcode-') || String(requested).startsWith('antigravity-')) || available.some((item) => item.id === requested) ? requested : (available[0]?.id || requested);
  const preferred = memberOf.get(String(pool)) ? String(pool) : null;
  const cycles = cyclesForPool(byPool.get(poolId) || [], poolId, now).map((cycle) => {
    if (cycle.open) return { ...cycle, reference: null };
    const reference = cycleReference(cycle, byPool.get(poolId) || [], poolId);
    const startAt = reference?.startAt ?? cycle.startAt;
    return { ...cycle, startAt, reference,
      label: formatCycleRange(startAt, cycle.endAt, poolMeta(poolId).typicalMs) };
  });
  // Real resets on the same date remain separate, with times to tell them apart.
  const labelCounts = new Map();
  for (const cycle of cycles) labelCounts.set(cycle.label, (labelCounts.get(cycle.label) || 0) + 1);
  for (const cycle of cycles) {
    if (labelCounts.get(cycle.label) > 1) {
      cycle.label = formatCycleRange(cycle.startAt, cycle.endAt, poolMeta(poolId).typicalMs, true);
    }
  }
  const requestedReset = String(cycleKey).startsWith("reset:") ? Number(cycleKey.slice(6)) : null;
  const selected = cycles.find((cycle) => cycle.key === cycleKey)
    || cycles.find((cycle) => resetMatches(cycle.key, requestedReset, poolId))
    || (preferred && cycles.find((cycle) => cycle.instance === preferred && cycle.current))
    || (preferred && cycles.find((cycle) => cycle.instance === preferred))
    || cycles.find((cycle) => cycle.current) || cycles[0] || null;
  const reference = selected?.reference;
  const cycleLabel = (cycle) => cycle.current ? `当前 · ${cycle.label}`
    : `${cycle.label}${cycle.interrupted ? "（提前重置）" : ""}`;
  const sampled = downsample((selected?.points || []).filter((point) => point.remainingPercent != null));
  const series = extendCompletedCycle(selected, sampled, now);
  return {
    pools: registry.map((item) => ({
      ...item,
      hasData: available.some((entry) => entry.id === item.id),
    })),
    pool: poolId,
    cycles: cycles.map((cycle) => ({
      key: cycle.key,
      label: cycleLabel(cycle),
      startAt: cycle.startAt,
      endAt: cycle.endAt,
      scheduledEndAt: cycle.scheduledEndAt,
      interrupted: Boolean(cycle.interrupted),
      current: cycle.current,
      sampleCount: cycle.sampleCount,
    })),
    cycle: selected ? {
      key: selected.key,
      label: cycleLabel(selected),
      startAt: reference?.startAt ?? selected.startAt,
      endAt: selected.endAt,
      scheduledEndAt: selected.scheduledEndAt,
      interrupted: Boolean(selected.interrupted),
      current: selected.current,
      windowMinutes: selected.windowMinutes,
      startRemaining: selected.startRemaining,
      endRemaining: selected.endRemaining,
      ...(selected.openingFullSample ? { openingFullSample: selected.openingFullSample } : {}),
      reference,
    } : null,
    series,
  };
}

module.exports = {
  QUOTA_POOLS,
  assignCycleKey,
  buildQuotaTimeline,
  downsample,
  groupCycles,
  isRetiredGeminiDesktopPool,
  livePointsFromSnapshot,
  poolIdOf,
  remainingOf,
};

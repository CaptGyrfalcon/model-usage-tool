const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { buildTaskbar } = require('../scripts/build-taskbar.cjs');
const { remaining: percent, dollarQuota, isFreeOrInactivePlan } = require('./renderer/official-quota.js');

function finite(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isCurrentQuotaWindow(pool, now) {
  return pool && !pool.expired && !pool.inactive && !pool.notStarted
    && (pool.resetsAt == null || pool.resetsAt > now);
}

function cycleStart(pool, explicitStart, typicalMs, explicitEnd) {
  const start = finite(explicitStart);
  if (start != null) return start;
  const end = finite(explicitEnd ?? pool?.resetsAt);
  const duration = finite(pool?.windowMinutes) != null ? pool.windowMinutes * 60_000 : finite(typicalMs);
  return end != null && duration != null ? end - duration : null;
}

function paceRemaining(startAt, resetsAt, now) {
  const start = finite(startAt);
  const end = finite(resetsAt);
  if (start == null || end == null || end <= start) return null;
  if (now >= end) return null;
  if (now <= start) return 100;
  return Math.max(0, Math.min(100, 100 * (end - now) / (end - start)));
}

function quotaPace(pool, value, now, cycle = {}) {
  if (value == null) return null;
  const end = cycle.resetsAt ?? pool?.resetsAt;
  return paceRemaining(cycleStart(pool, cycle.startAt ?? pool?.paceStartAt ?? pool?.startsAt, cycle.typicalMs, end), end, now);
}

function antigravityPace(pool, value, now) {
  if (value == null) return null;
  const minutes = pool?.window === 'weekly' ? 10080 : pool?.window === '5h' ? 300 : pool?.windowMinutes;
  const end = finite(pool?.resetsAt);
  if (end == null || (minutes !== 300 && minutes !== 10080)) return null;
  return paceRemaining(end - minutes * 60_000, end, now);
}

function cursorBillingCycle(data, pool, shared = false) {
  return {
    startAt: pool?.startsAt ?? (shared ? null : data?.billingCycleStart),
    resetsAt: pool?.resetsAt ?? (shared ? null : data?.billingCycleEnd),
    typicalMs: 30 * 86_400_000,
  };
}

function showProviderQuota(provider, now) {
  if (!provider || isFreeOrInactivePlan(provider.planName) || isFreeOrInactivePlan(provider.subscription?.planName)) return false;
  const planEnd = finite(provider.subscription?.planEnd);
  return !(planEnd > 0 && planEnd <= now);
}

function showCursorQuota(data) {
  // With no Cursor data, the top-level name may belong to another provider.
  const hasCursor = data?.subscriptionKind || data?.cursorModels || data?.otherModels;
  return hasCursor && !isFreeOrInactivePlan(data.planName, 'cursor');
}

function meter(label, pool, now, cycle = {}) {
  const value = percent(pool, now);
  const pace = quotaPace(pool, value, now, cycle);
  return {
    label,
    value,
    remainingCents: value == null ? null : dollarQuota(pool).remaining,
    pace,
    ...(pace != null && pool?.paceStartAt != null ? { paceEstimated: true } : {}),
  };
}

function zcodeBucketGroups(windows, now) {
  const groups = new Map();
  for (const w of windows || []) {
    if (w.kind !== 'token-bucket' || !isCurrentQuotaWindow(w, now)) continue;
    const key = (w.models || []).slice().sort().join(' / ') || 'Token';
    if (!groups.has(key)) groups.set(key, { total: 0, remaining: 0, known: true, windows: [] });
    const g = groups.get(key);
    g.windows.push(w);
    if (!(w.totalTokens > 0) || w.remainingTokens == null || w.remainingTokens > w.totalTokens) g.known = false;
    else { g.total += w.totalTokens; g.remaining += w.remainingTokens; }
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

function zcodeBucketLabel(key, prefix = '') {
  const short = key === 'glm-5.3' ? '5.3' : key === 'glm-5.3-flash' ? 'Flash' : key.replace(/^glm-/, '').slice(0, 12);
  return prefix ? `${prefix}·${short}` : short;
}

function zcodeBucketMeters(windows, now) {
  return zcodeBucketGroups(windows, now).slice(0, 2).map(([key, g]) => ({
    label: zcodeBucketLabel(key),
    value: g.known && g.total > 0 ? 100 * g.remaining / g.total : null,
    remainingCents: null, pace: null,
  }));
}

function isExcludedZcodeGrant(name) {
  return isFreeOrInactivePlan(name) || /^(?:zcode )?(?:start plan|1024 dev day|weekend plan)$/i.test(String(name ?? '').trim());
}

function zcodeCodingUnavailable(subscription) {
  if (subscription?.coding?.noPaidPlan === true) return true;
  // The combined display name can summarize the grant ledger alone.
  return isFreeOrInactivePlan(subscription?.coding ? subscription.coding.planName : subscription?.planName);
}

function taskbarZcodeWindows(zcode) {
  const codingUnavailable = zcodeCodingUnavailable(zcode?.subscription ?? zcode);
  return (zcode?.quota?.windows || []).filter(w => w.kind === 'token-bucket' ? !isExcludedZcodeGrant(w.planName) : !codingUnavailable);
}

function zcodeHasNoDisplayableEntitlement(zcode, now) {
  // Paid subscriptions and trial/token-card grants are independent ledgers.
  const subscription = zcode?.subscription ?? zcode;
  const plans = subscription?.startPlan?.plans;
  return zcodeCodingUnavailable(subscription) && (!Array.isArray(plans) || plans.every(plan =>
    isExcludedZcodeGrant(plan.name) || plan.status === 'expired' || plan.status === 'pending'
    || (plan.expiresAt != null && plan.expiresAt <= now)));
}

function antigravityMeters(windows, now) {
  return (windows || []).slice().sort((a,b) => (percent(a, now) ?? Infinity) - (percent(b, now) ?? Infinity)).slice(0,2).map(w => {
    const group = w.group === 'Gemini Models' ? 'G' : w.group === 'Claude and GPT models' ? 'C/G' : w.group === 'Gemini 4 Argon' ? 'Argon' : String(w.group || 'AGY').slice(0,8);
    const period = w.window === 'weekly' ? '周' : w.window === '5h' ? '5h' : '额度';
    return { ...meter(`${group} ${period}`, w.inactive ? null : w, now), pace: null };
  });
}

function maxFinite(...values) {
  let best = null;
  for (const raw of values) {
    const num = finite(raw);
    if (num != null && (best == null || num > best)) best = num;
  }
  return best;
}

function quotaWindowMinutesOf(sample) {
  const listed = finite(sample?.windowMinutes);
  if (listed != null) return listed;
  const match = String(sample?.pool || '').match(/(\d+)$/);
  return match ? Number(match[1]) : null;
}

function canonicalQuotaPoolKeys(sample) {
  const source = String(sample?.source || '');
  const rawPool = String(sample?.pool || '');
  const basePool = rawPool.split(':')[0];
  const keys = [];
  if (source === 'cursor') {
    if (rawPool.startsWith('cursor-weekly')) keys.push('cursor-weekly');
    else if (rawPool.startsWith('cursor-models')) keys.push('cursor-models');
    else if (rawPool.startsWith('other-models')) keys.push('other-models');
    else if (basePool) keys.push(`cursor-${basePool}`);
  } else if (['kimi', 'zcode', 'antigravity'].includes(source)) {
    if (basePool) {
      keys.push(basePool);
      keys.push(`${source}:${basePool}`);
    }
  } else if (source === 'devin') {
    const minutes = quotaWindowMinutesOf(sample);
    if (minutes != null) keys.push(`devin-${minutes}`);
    if (basePool) keys.push(`devin:${basePool}`);
  } else if (source === 'claude' || source === 'codex') {
    const minutes = quotaWindowMinutesOf(sample);
    if (minutes != null) {
      const normalized = minutes <= 360 ? 300 : minutes >= 6 * 24 * 60 ? 10080 : minutes;
      keys.push(`${source}-${normalized}`);
      if (normalized !== minutes) keys.push(`${source}-${minutes}`);
    }
    if (basePool) keys.push(`${source}:${basePool}`);
  } else if (basePool) {
    keys.push(`${source}:${basePool}`);
  }
  return [...new Set(keys)];
}

/** Compute the timestamp when each quota pool's percentage last changed, keyed without account identity. */
function computeQuotaLastChangedAt(samples) {
  if (!Array.isArray(samples) || !samples.length) return {};
  const bySeries = new Map();
  for (const sample of samples) {
    if (!sample || (sample.quality && sample.quality !== 'valid')) continue;
    const timestamp = finite(sample.timestamp ?? sample.bucket);
    const usedPercent = finite(sample.usedPercent ?? sample.used_percent);
    if (timestamp == null || usedPercent == null) continue;
    const seriesKey = `${sample.source || ''}\0${sample.pool || ''}`;
    if (!bySeries.has(seriesKey)) bySeries.set(seriesKey, []);
    bySeries.get(seriesKey).push({
      source: sample.source,
      pool: sample.pool,
      windowMinutes: sample.windowMinutes,
      timestamp,
      usedPercent,
      resetsAt: finite(sample.resetsAt ?? sample.resets_at),
    });
  }
  const result = {};
  for (const series of bySeries.values()) {
    series.sort((a, b) => a.timestamp - b.timestamp);
    let prev = null;
    let lastChanged = null;
    for (const point of series) {
      if (prev == null) {
        if (point.usedPercent > 0) lastChanged = point.timestamp;
      } else if (
        Math.abs(point.usedPercent - prev.usedPercent) >= 0.001 ||
        (point.resetsAt != null && prev.resetsAt != null && Math.abs(point.resetsAt - prev.resetsAt) > 60_000
          && (prev.usedPercent > 0 || point.usedPercent > 0))
      ) {
        lastChanged = point.timestamp;
      }
      prev = point;
    }
    if (lastChanged == null) continue;
    for (const key of canonicalQuotaPoolKeys(series[series.length - 1])) {
      result[key] = maxFinite(result[key], lastChanged);
    }
  }
  return result;
}

function isStaleSnapshot(snapshot) {
  const data = snapshot?.data;
  return Boolean(snapshot?.error || data?.sourceStatus?.cursor?.error || data?.sourceStatus?.codex?.error
    || (data?.antigravity && data?.sourceStatus?.antigravity?.error)
    || (data?.devin && data?.sourceStatus?.devin?.error)
    || (data?.kimi && data?.sourceStatus?.kimi?.error)
    || (data?.zcode && (data?.sourceStatus?.zcode?.error || data.zcode.subscription?.warnings?.length)));
}

function singleWindowRing(id, label, pool, now, lastChangedAt, cycle) {
  const value = percent(pool, now);
  return { id, label, value, hasShort: false, shortValue: null, pace: quotaPace(pool, value, now, cycle), lastChangedAt };
}

function dualWindowRing(id, label, primary, short, now, lastChangedMap, fallbackKeys, paceForWindow = quotaPace) {
  const primaryVal = percent(primary, now);
  const shortVal = percent(short, now);
  const value = primaryVal ?? shortVal;
  const hasDual = primaryVal != null && shortVal != null;
  const keyValues = fallbackKeys.map(k => lastChangedMap?.[k]);
  return {
    id,
    label,
    value,
    hasShort: hasDual,
    shortValue: hasDual ? shortVal : null,
    pace: paceForWindow?.(primaryVal != null ? primary : short, value, now) ?? null,
    shortPace: hasDual ? paceForWindow?.(short, shortVal, now) ?? null : null,
    lastChangedAt: maxFinite(primary?.lastChangedAt, short?.lastChangedAt, ...keyValues),
  };
}

const KIMI_TASKBAR_WINDOWS = [
  { id: 'kimi-month-total', label: '月度总额度', slot: '月' },
  { id: 'kimi-month-code', label: '月度 Code', slot: '月Code' },
  { id: 'kimi-10080', label: '周额度', slot: '周', minutes: 10080 },
  { id: 'kimi-300', label: '5h', slot: '5h', minutes: 300 },
];

function kimiTaskbarWindows(kimi, now) {
  if (!showProviderQuota(kimi, now)) return [];
  const windows = kimi?.quota?.windows || [];
  const periods = KIMI_TASKBAR_WINDOWS.flatMap(period => {
    const pool = windows.find(w => w.id === period.id || String(w.pool ?? '').split(':', 1)[0] === period.id
      || (period.minutes != null && w.windowMinutes === period.minutes));
    return pool ? [{ ...period, pool }] : [];
  });
  return periods.some(({ pool }) => isCurrentQuotaWindow(pool, now)) ? periods : [];
}

function kimiTaskbarRing(windows, now, lastChangedMap) {
  const primary = windows.find(w => percent(w.pool, now) != null) ?? windows[0];
  const short = windows.find(w => w.id === 'kimi-300' && w !== primary);
  const keys = windows.flatMap(w => [w.id, `kimi:${w.id}`]);
  const ring = dualWindowRing('kimi', `Kimi·${primary.slot}`, primary.pool, short?.pool, now, lastChangedMap, keys);
  const details = windows.filter(w => w !== primary && (w !== short || !ring.hasShort))
    .map(w => meter(w.label, w.pool, now));
  const paceEstimated = ring.pace != null && primary.pool.paceStartAt != null;
  return { ...ring, periodLabel: primary.label, details,
    ...(paceEstimated ? { paceEstimated, shortPaceEstimated: false } : {}) };
}

function antigravityGroupLabel(group) {
  if (group === 'Gemini Models') return 'AGY·Gemini';
  if (group === 'Claude and GPT models') return 'AGY·C/G';
  if (group === 'Gemini 4 Argon') return 'AGY·Argon';
  return `AGY·${String(group || 'AGY').slice(0, 6)}`;
}

function antigravityGroupRings(windows, now, lastChangedMap) {
  const groups = new Map();
  for (const w of windows || []) {
    const group = String(w.group || w.pool || 'AGY');
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(w);
  }
  const items = [];
  for (const [group, list] of groups.entries()) {
    const shortRaw = list.find(w => w.window === '5h' || w.windowMinutes === 300) || null;
    const weekRaw = list.find(w => w.window === 'weekly' || w.windowMinutes === 10080) || null;
    const primary = weekRaw || (shortRaw ? null : list[0]);
    const week = primary && !primary.inactive ? primary : null;
    const short = shortRaw && !shortRaw.inactive ? shortRaw : null;
    const keys = [];
    for (const w of list) {
      const basePool = String(w.pool || w.id || '').split(':')[0];
      if (basePool) { keys.push(basePool, `antigravity:${basePool}`); }
    }
    const id = `agy:${group.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'group'}`;
    const ring = dualWindowRing(id, antigravityGroupLabel(group), week, short, now, lastChangedMap, keys, antigravityPace);
    items.push({ ...ring, paceEstimated: ring.pace != null || ring.shortPace != null });
  }
  return items;
}

/** Build wheel-switchable ring descriptors sorted by most-recent quota change. */
function meterRings(snapshot, now = Date.now(), tracker = null) {
  const data = snapshot?.data;
  const lastChangedMap = data?.quotaLastChangedAt || {};
  const shared = data?.subscriptionKind === 'x-subscription';
  const showCursor = showCursorQuota(data);
  const cursorPool = data?.cursorModels;
  const items = [];

  if (showCursor) items.push(singleWindowRing('cursor', 'Cursor', cursorPool, now,
    maxFinite(
      cursorPool?.lastChangedAt,
      lastChangedMap[shared ? 'cursor-weekly' : 'cursor-models'],
      lastChangedMap['cursor-models'],
      lastChangedMap['cursor-weekly'],
    ),
    cursorBillingCycle(data, cursorPool, shared),
  ));

  if (showCursor && !shared && (data?.otherModels || !data?.antigravity)) {
    const otherPool = data?.otherModels;
    items.push(singleWindowRing('cursor-other', 'Cursor·三方', otherPool, now,
      maxFinite(otherPool?.lastChangedAt, lastChangedMap['other-models']), cursorBillingCycle(data, otherPool),
    ));
  }

  const codexQuota = data?.codex?.quota;
  const codexWindows = codexQuota?.windows?.length ? codexQuota.windows : [codexQuota?.primary, codexQuota?.secondary].filter(Boolean);
  const codexWeek = codexWindows.find(w => w.windowMinutes === 10080) || null;
  const codexShort = codexQuota?.shortLimit === 'absent' ? null : (codexWindows.find(w => w.windowMinutes === 300) || null);
  if (showProviderQuota(data?.codex, now)) {
    items.push(dualWindowRing('codex', 'Codex', codexWeek, codexShort, now, lastChangedMap, ['codex-10080', 'codex-300']));
  }

  const claudeWindows = data?.claude?.quota?.windows || [];
  if (claudeWindows.length && showProviderQuota(data.claude, now)) {
    const claudeWeek = claudeWindows.find(w => w.windowMinutes === 10080 || w.pool === 'seven_day') || null;
    const claudeShort = claudeWindows.find(w => w.windowMinutes === 300 || w.pool === 'five_hour') || null;
    if (claudeWeek || claudeShort) {
      items.push(dualWindowRing('claude', 'Claude', claudeWeek, claudeShort, now, lastChangedMap, ['claude-10080', 'claude-300', 'claude:seven_day', 'claude:five_hour']));
    }
  }

  if (showProviderQuota(data?.antigravity, now)) {
    items.push(...antigravityGroupRings(data.antigravity.quota?.windows, now, lastChangedMap));
  }

  if (data?.zcode) {
    const zWindows = taskbarZcodeWindows(data.zcode);
    const zWeek = zWindows.find(w => w.windowMinutes === 10080 && percent(w, now) != null) || null;
    const zShort = zWindows.find(w => w.windowMinutes === 300 && percent(w, now) != null) || null;
    const bucketGroups = zcodeBucketGroups(zWindows, now);
    if (zWeek || zShort) {
      items.push(dualWindowRing('zcode', 'ZCode', zWeek, zShort, now, lastChangedMap, ['zcode-10080', 'zcode-300', 'zcode:zcode-10080', 'zcode:zcode-300'], null));
    } else if (bucketGroups.length) {
      for (const [key, g] of bucketGroups) {
        const poolKeys = g.windows.flatMap(w => {
          const base = String(w.pool || '').split(':')[0];
          return base ? [base, `zcode:${base}`] : [];
        });
        items.push({
          id: `zcode:${key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'bucket'}`,
          label: zcodeBucketLabel(key, 'ZCode'),
          value: g.known && g.total > 0 ? Math.max(0, Math.min(100, 100 * g.remaining / g.total)) : null,
          hasShort: false,
          shortValue: null,
          lastChangedAt: maxFinite(...g.windows.map(w => w.lastChangedAt), ...poolKeys.map(k => lastChangedMap[k])),
        });
      }
    } else if (!zcodeHasNoDisplayableEntitlement(data.zcode, now)) {
      items.push({ id: 'zcode', label: 'ZCode', value: null, hasShort: false, shortValue: null, lastChangedAt: null });
    }
  }

  const kimiWindows = kimiTaskbarWindows(data?.kimi, now);
  if (kimiWindows.length) items.push(kimiTaskbarRing(kimiWindows, now, lastChangedMap));

  if (showProviderQuota(data?.devin, now)) {
    const dWindows = data.devin.quota?.windows || [];
    for (const w of dWindows) {
      const period = w.windowMinutes === 1440 ? '日' : '周';
      const basePool = String(w.pool || '').split(':')[0];
      items.push(singleWindowRing(`devin-${w.windowMinutes || period}`, dWindows.length > 1 ? `Devin·${period}` : 'Devin', w, now,
        maxFinite(w.lastChangedAt, lastChangedMap[`devin-${w.windowMinutes}`], basePool ? lastChangedMap[`devin:${basePool}`] : null),
      ));
    }
  }

  if (tracker) {
    for (const item of items) {
      const prev = tracker.get(item.id);
      const changed = prev && (
        (prev.value != null && item.value != null && Math.abs(item.value - prev.value) >= 0.001) ||
        (prev.shortValue != null && item.shortValue != null && Math.abs(item.shortValue - prev.shortValue) >= 0.001) ||
        (prev.shortValue == null && item.shortValue != null && item.shortValue < 100)
      );
      const nextChangedAt = changed
        ? Math.max(now, item.lastChangedAt ?? -Infinity)
        : maxFinite(item.lastChangedAt, prev?.changedAt);
      tracker.set(item.id, { value: item.value, shortValue: item.shortValue, changedAt: nextChangedAt });
      item.lastChangedAt = nextChangedAt;
    }
  }

  const ordered = items.map((item, index) => ({ item, index }));
  ordered.sort((a, b) => {
    const aTime = a.item.lastChangedAt;
    const bTime = b.item.lastChangedAt;
    if (aTime != null && bTime != null && aTime !== bTime) return bTime - aTime;
    if (aTime != null && bTime == null) return -1;
    if (aTime == null && bTime != null) return 1;
    const aKnown = a.item.value != null ? 1 : 0;
    const bKnown = b.item.value != null ? 1 : 0;
    if (aKnown !== bKnown) return bKnown - aKnown;
    return a.index - b.index;
  });

  return {
    stale: isStaleSnapshot(snapshot),
    sampledAt: codexQuota?.sampledAt,
    rings: ordered.map(({ item }) => item),
  };
}

function meterRows(snapshot, now = Date.now()) {
  const data = snapshot?.data;
  const quota = data?.codex?.quota;
  const windows = quota?.windows?.length ? quota.windows : [quota?.primary, quota?.secondary].filter(Boolean);
  const week = windows.find(w => w.windowMinutes === 10080);
  const short = quota?.shortLimit === 'absent' ? null : windows.find(w => w.windowMinutes === 300);
  const shared = data?.subscriptionKind === 'x-subscription';
  const showCursor = showCursorQuota(data);
  const showOther = showCursor && !shared;
  const cursorDisplayPool = shared && data?.cursorModels ? { ...data.cursorModels,
    equivalentQuota: data.cursorModels.equivalentQuota || { inferredTotalCents: null, usedCents: null } } : data?.cursorModels;
  const cursorCycle = cursorBillingCycle(data, data?.cursorModels, shared);
  const otherCycle = cursorBillingCycle(data, data?.otherModels);
  const zWindows = taskbarZcodeWindows(data?.zcode);
  const zcodePaid = zWindows.filter(w => [300, 10080].includes(w.windowMinutes) && percent(w, now) != null);
  const zcodeBuckets = zcodeBucketMeters(zWindows, now);
  const showZcode = data?.zcode && (zcodePaid.length || zcodeBuckets.length || !zcodeHasNoDisplayableEntitlement(data.zcode, now));
  return {
    stale: isStaleSnapshot(snapshot),
    sampledAt: quota?.sampledAt,
    rows: [
      ...(showCursor ? [{ label: 'Cursor', meters: [meter(shared ? '共享周' : '模型', cursorDisplayPool, now, cursorCycle),
        ...(data?.antigravity && showOther ? [meter('三方', data?.otherModels, now, otherCycle)] : [])] }] : []),
      ...(showOther && !data?.antigravity ? [{ label: '三方', meters: [meter('三方', data?.otherModels, now, otherCycle)] }] : []),
      ...(showProviderQuota(data?.codex, now) ? [{ label: 'Codex', meters: [meter('周', week, now), ...(short ? [meter('5h', short, now)] : [])] }] : []),
      ...(showProviderQuota(data?.antigravity, now) ? [{ label: 'AGY', meters: antigravityMeters(data.antigravity.quota?.windows, now) }] : []),
      ...(showZcode ? [{ label: "ZCode", meters: zcodePaid.length
        ? zcodePaid.map(w => ({ ...meter(w.windowMinutes === 300 ? "5h" : "周", w, now, { startAt: w.startsAt }), pace: null }))
        : zcodeBuckets.length ? zcodeBuckets : [meter('额度', null, now)] }] : []),
      { label: 'Kimi', meters: kimiTaskbarWindows(data?.kimi, now).map(w => meter(w.label, w.pool, now)) },
      ...(showProviderQuota(data?.devin, now) ? [{ label: 'Devin', meters: (data.devin.quota?.windows || []).map(w => meter(w.windowMinutes === 1440 ? '日' : '周', w, now, { startAt: w.startsAt })) }] : []),
    ].filter(row => row.meters.length).slice(0, 6),
  };
}


function secondaryTaskbars(settings) {
  return settings?.taskbarMetersSecondary !== false;
}

// Send only quota rows, ring descriptors, and the secondary-bar flag, never credentials or identity.
function createMeterPublisher(getSnapshot, getSettings) {
  let previous = null;
  const tracker = new Map();
  return (send, connected) => {
    if (!connected) { previous = null; return; }
    const snapshot = getSnapshot();
    const now = Date.now();
    const value = JSON.stringify({
      ...meterRows(snapshot, now),
      rings: meterRings(snapshot, now, tracker).rings,
      secondary: secondaryTaskbars(getSettings?.()),
    });
    if (value !== previous) { send(value + '\n'); previous = value; }
  };
}

function createRunningTaskbarMeters({ getSnapshot, getSettings, showWindow, showMenu = () => {}, nativeDirectory, onStatus = () => {} }, dependencies = {}) {
  const compile = dependencies.buildTaskbar || buildTaskbar;
  const launch = dependencies.spawn || spawn;
  let child, retry, expiry, stopped = false, failures = 0;
  const publish = createMeterPublisher(getSnapshot, getSettings);
  const update = () => publish(line => child.stdin.write(line), Boolean(child && !child.killed && child.stdin.writable));
  const start = async () => {
    try {
      const executable = await compile(nativeDirectory);
      if (stopped) return;
      const helper = launch(executable, [String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child = helper;
      let ended = false;
      const finish = () => {
        if (ended) return;
        ended = true;
        if (child === helper) child = null;
        publish(null, false);
        if (!stopped) retry = setTimeout(start, Math.min(30000, 1000 * 2 ** Math.min(failures++, 5)));
      };
      helper.stdin.on('error', () => helper.kill());
      helper.stderr.on('data', chunk => console.warn('Native taskbar:', String(chunk).slice(0, 1000)));
      const lines = createInterface({ input: helper.stdout });
      lines.on('line', line => {
        try {
          const message = JSON.parse(line);
          if (message.type === 'open' && !stopped) showWindow();
          else if (message.type === 'menu' && !stopped) showMenu(message);
          else if (message.type === 'status') { failures = 0; onStatus(message); }
          else if (message.type === 'error') console.warn('Native taskbar:', message.message);
        } catch { /* Ignore unrelated compiler/runtime output. */ }
      });
      helper.once('error', error => { console.warn('Native taskbar:', error.message); finish(); });
      helper.once('exit', () => { lines.close(); finish(); });
      update();
    } catch (error) {
      console.warn(error.message);
      if (!stopped) retry = setTimeout(start, 30000);
    }
  };
  if (process.platform === 'win32' || dependencies.spawn) {
    start();
    // Re-evaluate expiration even if no new network snapshot arrives.
    expiry = setInterval(update, 5000);
    expiry.unref?.();
  }
  return { update, dispose() {
    if (stopped) return;
    stopped = true; clearTimeout(retry); clearInterval(expiry);
    const helper = child; child = null;
    if (helper && !helper.killed) {
      // EOF closes the native message loop and destroys the child control.
      helper.stdin.end();
      const kill = setTimeout(() => helper.kill(), 2000);
      kill.unref?.();
      helper.once('exit', () => clearTimeout(kill));
    }
  } };
}

// Disabling releases the native process, hooks and drawing surface.
function createTaskbarMeters(options, startSession = createRunningTaskbarMeters) {
  let session = null, disposed = false;
  const update = () => {
    if (disposed) return;
    if (options.getSettings().taskbarMeters === false) {
      session?.dispose(); session = null;
    } else if (!session) session = startSession(options);
    else session.update();
  };
  update();
  return { update, dispose() {
    disposed = true; session?.dispose(); session = null;
  } };
}
// Electron Menu.popup x/y are relative to the owner window, not the screen.
function menuPopupAnchor(screenPoint, windowBounds) {
  const x = Number(screenPoint?.x), y = Number(screenPoint?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const originX = Number(windowBounds?.x), originY = Number(windowBounds?.y);
  if (!Number.isFinite(originX) || !Number.isFinite(originY)) return { x: Math.round(x), y: Math.round(y) };
  return { x: Math.round(x - originX), y: Math.round(y - originY) };
}

module.exports = { meterRows, meterRings, computeQuotaLastChangedAt, zcodeBucketMeters, secondaryTaskbars, menuPopupAnchor, createMeterPublisher, createRunningTaskbarMeters, createTaskbarMeters };

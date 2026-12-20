const { shiftMonths } = require('./renderer/trend-range.js');

function isKimiMonthlyPool(pool) {
  return /^kimi-month-(?:total|code)(?::|$)/.test(pool);
}

function kimiMonthlyReference({ pool, resetsAt: endAt, timestamp }, samples) {
  if (!isKimiMonthlyPool(pool) || !Number.isFinite(timestamp) || !Number.isFinite(endAt) || endAt <= timestamp) return null;

  let firstObservedAt = timestamp;
  for (const sample of samples) {
    if ((sample.samplePool ?? sample.pool) === pool && sample.resetsAt === endAt) firstObservedAt = Math.min(firstObservedAt, sample.timestamp);
  }
  let previous;
  for (const sample of samples) {
    if ((sample.samplePool ?? sample.pool) !== pool || !Number.isFinite(sample.resetsAt) || sample.resetsAt <= sample.timestamp
      || sample.timestamp >= firstObservedAt || (previous && sample.timestamp < previous.timestamp)) continue;
    previous = sample;
  }

  const estimatedStart = shiftMonths(endAt, -1);
  if (previous) {
    const previousReset = previous.resetsAt;
    if (previousReset > firstObservedAt) return null; // The new deadline appeared before its predecessor expired.
    if (previousReset === estimatedStart || shiftMonths(previousReset, 1) === endAt) {
      return { startAt: previousReset, endAt, estimated: true, basis: 'previous-reset' };
    }
    // A recent, incompatible reset can indicate a change of subscription.
    if (previousReset > shiftMonths(endAt, -2)) return null;
  }

  if (estimatedStart > firstObservedAt) return null;
  const laterStart = new Date(estimatedStart);
  laterStart.setDate(laterStart.getDate() + 1);
  // A short month's last day can represent several different renewal dates.
  if (shiftMonths(laterStart.getTime(), 1) === endAt) return null;
  return { startAt: estimatedStart, endAt, estimated: true, basis: 'subscription-month' };
}

module.exports = { isKimiMonthlyPool, kimiMonthlyReference };

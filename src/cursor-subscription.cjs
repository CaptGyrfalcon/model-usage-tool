const { createHash } = require('node:crypto');

const WEEK_MINUTES = 10080;
function number(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function timestamp(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  const result = Number.isFinite(n) ? n : Date.parse(value);
  return Number.isFinite(result) && result > 0 ? result : null;
}
function accountKey(subject) {
  const id = String(subject || '').split('|').pop();
  if (!id) throw new Error('Cursor 登录身份不可用');
  return createHash('sha256').update(`cursor-account:${id}`).digest('hex').slice(0, 24);
}
function isMergedPlan(plan) {
  return plan?.isMerged === true || plan?.planInfo?.includedUsagePeriod === 'INCLUDED_USAGE_PERIOD_WEEKLY';
}
function quotaFromStatus(status) {
  if (!status || (status.availability && status.availability !== 'available')
    || (status.weeklyIncludedStatus && status.weeklyIncludedStatus.status !== 'metered')) return null;
  const week = status.weeklyIncludedUsage;
  const used = number(week?.usedCents);
  const budget = number(week?.budgetCents);
  const startsAt = timestamp(week?.periodStart);
  const resetsAt = timestamp(week?.resetsAt);
  if (used == null || !(budget > 0) || startsAt == null || resetsAt == null || resetsAt <= startsAt) return null;
  return {
    usedPercent: used / budget * 100, startsAt, resetsAt, windowMinutes: WEEK_MINUTES,
    quotaEstimate: {
      usedCents: used, inferredTotalCents: budget, packageTotalCents: budget,
      inferredRemainingCents: Math.max(0, budget - used),
      packageTotalSource: 'cursor-api', estimateStatus: 'server-weekly-credit',
    },
  };
}
function subscriptionWindow(plan, summary, period, status) {
  const merged = isMergedPlan(plan);
  const billingCycleStart = timestamp(summary?.billingCycleStart || period?.billingCycleStart);
  const billingCycleEnd = timestamp(plan?.planInfo?.billingCycleEnd || summary?.billingCycleEnd || period?.billingCycleEnd);
  if (!merged) return { kind: 'legacy', merged: false, pool: 'cursor-models', billingCycleStart,
    billingCycleEnd, startsAt: billingCycleStart, resetsAt: billingCycleEnd, windowMinutes: null, startsEstimated: false };
  const quota = quotaFromStatus(status);
  const resetsAt = quota?.resetsAt ?? timestamp(plan?.planInfo?.includedUsageResetsAt);
  // Weekly cadence is explicitly returned by GetPlanInfo. Only the start is
  // inferred in this fallback; never substitute the monthly invoice deadline.
  const startsAt = quota?.startsAt ?? (resetsAt == null ? null : resetsAt - WEEK_MINUTES * 60000);
  return { kind: 'x-subscription', merged: true, pool: 'cursor-weekly', billingCycleStart,
    billingCycleEnd, startsAt, resetsAt, windowMinutes: WEEK_MINUTES, startsEstimated: !quota,
    officialQuota: quota };
}
function modelName(value) {
  return String(value || 'unknown').replace(/^grok-(\d+)-(\d+)(?=-|$)/, 'grok-$1.$2');
}
function billingItemEvent(item, key) {
  if (item?.product !== 'cursor' || item.chargeCategory !== 'usage') return null;
  const at = timestamp(item.eventTime);
  if (!item.billingItemId || at == null) throw new Error('Cursor 新账单请求标识或时间无效');
  if (item.hasTokenMeters === false) throw new Error('Cursor 新账单含未支持的非 Token 计费项');
  const meters = item.usage || {};
  const readMeter = name => {
    const n = number(meters[name] ?? 0);
    return Number.isSafeInteger(n) ? n : null;
  };
  const tokens = {
    input: readMeter('prompt-text-tokens'), output: readMeter('completion-text-tokens'),
    cacheRead: readMeter('cached-prompt-text-tokens'), cacheWrite: readMeter('cache-write-text-tokens'),
  };
  if (Object.values(tokens).some(n => n == null)) throw new Error('Cursor 新账单 Token 字段无效');
  const total = number(item.totalTokens);
  if (total == null || total !== Object.values(tokens).reduce((a, b) => a + b, 0)) {
    throw new Error('Cursor 新账单含未支持的 Token 计量');
  }
  const model = modelName(item.displayExtras?.model);
  const fastKnown = /-fast$/i.test(model);
  const amount = item.pricing?.currency === 'USD' ? number(item.pricing.contracted) : null;
  const amountText = amount == null ? null : String(item.pricing.contracted);
  // The ID and account are hashed; principal, displayLabel, email and raw
  // responses never reach persistence or IPC. Contracted is actual billing,
  // including explicit zero for included requests, never API-equivalent cost.
  return {
    source: 'cursor', accountKey: key,
    eventKey: `cursor:v3:${createHash('sha256').update(`${key}:${item.billingItemId}`).digest('hex')}`,
    timestamp: at, model, ...tokens, reasoning: 0, count: 1,
    fast: fastKnown, fastKnown, tierSource: fastKnown ? 'response' : null,
    costCents: amount == null ? null : amount * 100,
    billingCurrency: amount == null ? null : 'USD', billingAmount: amountText,
    billingDate: new Date(at).toISOString().slice(0, 10), billingKind: amount == null ? null : 'official',
    billingBasis: { source: 'cursor-dashboard-v2', usageType: item.usageType },
  };
}
async function fetchBillingItems(auth, fetcher, { start, end, accountKey: key, quotaStart = start }) {
  const rows = new Map();
  let hasOtherIncludedUsage = false;
  const cursors = new Set();
  let cursor;
  for (let page = 0; page < 50; page++) {
    const params = new URLSearchParams({ scope: 'user', startTime: new Date(start).toISOString(),
      endTime: new Date(end).toISOString(), pageSize: '100' });
    if (cursor) params.set('cursor', cursor);
    const data = await fetcher(auth, 'GET', `https://cursor.com/api/dashboard/v2/query-billing-items?${params}`);
    if (!Array.isArray(data?.data) || typeof data.pagination?.hasMore !== 'boolean') {
      throw new Error('Cursor 新账单暂不可用');
    }
    for (const item of data.data) {
      if (item?.product !== 'cursor' && item?.chargeCategory === 'usage' && item?.usageType === 'included'
        && timestamp(item.eventTime) >= quotaStart) hasOtherIncludedUsage = true;
      const event = billingItemEvent(item, key);
      if (event) rows.set(event.eventKey, event);
    }
    if (!data.pagination.hasMore) return { events: [...rows.values()], total: rows.size, truncated: false, hasOtherIncludedUsage };
    cursor = data.pagination.nextCursor;
    if (!cursor || cursors.has(cursor)) throw new Error('Cursor 新账单分页不完整');
    cursors.add(cursor);
  }
  throw new Error('Cursor 新账单超过安全分页上限');
}
function unknownQuota(percent) {
  const used = number(percent);
  return { usedCents: null, inferredTotalCents: null, inferredRemainingCents: null,
    packageTotalCents: null, packageTotalSource: 'unknown', percentUsed: used,
    percentRemaining: used == null ? null : Math.max(0, 100 - used), estimateStatus: 'server-percent-only' };
}
function cachedSnapshot(history, key) {
  if (!key) return null;
  const cached = history.loadCache(`cursor-snapshot:${key}`);
  return cached?.value?.accountKey === key ? cached : null;
}
function equivalentQuota(events, percent, { startsAt, resetsAt, sampledAt, hasOtherIncludedUsage = false } = {}) {
  const rows = (events || []).filter(e => e.source === 'cursor' && e.eventKey?.startsWith('cursor:v3:')
    && e.billingBasis?.usageType === 'included' && e.pool === 'cursor-models'
    && e.timestamp >= startsAt && e.timestamp <= sampledAt);
  const allPriced = rows.every(e=>number(e.equivalentCostCents) != null);
  const used = allPriced ? rows.reduce((sum,e)=>sum+Number(e.equivalentCostCents),0) : null;
  const result = { usedCents: used, inferredTotalCents: null, inferredRemainingCents: null,
    packageTotalCents: null, packageTotalSource: 'model-equivalent-inferred', basis: 'model-equivalent',
    estimateStatus: 'insufficient-data', sampledAt, startsAt, resetsAt,
    referencePercentUsed: number(percent), requestCount: rows.length,
    unknownFastCount: rows.filter(e=>e.fastKnown === false).length, stale: false };
  if (startsAt == null || resetsAt == null || sampledAt == null || !Number.isFinite(startsAt)
    || !Number.isFinite(resetsAt) || !(resetsAt > startsAt) || resetsAt <= sampledAt) return { ...result, estimateStatus: 'window-unknown-or-expired' };
  if (hasOtherIncludedUsage) return { ...result, estimateStatus: 'other-shared-product-usage' };
  if (!allPriced) return { ...result, estimateStatus: 'unpriced-events' };
  const p = number(percent);
  if (!(p > 0) || p > 100 || !(used > 0)) return result;
  const total = used * 100 / p;
  if (!Number.isFinite(total)) return result;
  return { ...result, inferredTotalCents: total, packageTotalCents: total,
    inferredRemainingCents: Math.max(0, total-used), estimateStatus: 'conditional-model-equivalent' };
}
module.exports = { accountKey, isMergedPlan, subscriptionWindow, quotaFromStatus,
  billingItemEvent, fetchBillingItems, unknownQuota, cachedSnapshot, equivalentQuota, number, timestamp, modelName };

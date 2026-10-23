const test = require('node:test');
const assert = require('node:assert/strict');
const { accountKey, subscriptionWindow, quotaFromStatus, billingItemEvent, fetchBillingItems, cachedSnapshot, equivalentQuota } = require('../src/cursor-subscription.cjs');
const { priceEvent, builtInSnapshot } = require('../src/pricing.cjs');
const { groupCycles, livePointsFromSnapshot } = require('../src/quota-timeline.cjs');
const { meterRows } = require('../src/taskbar-meters.cjs');
const { buildQuotaInsights } = require('../src/quota-insights.cjs');
const { combinedTank, sizeScales } = require('../src/renderer/liquid-pool.js');
const start = Date.UTC(2026, 9, 1), end = start + 7 * 86400000;
function status(used = 125, budget = 5000) {
  return { availability: 'available', weeklyIncludedStatus: { status: 'metered' },
    weeklyIncludedUsage: { usedCents: used, budgetCents: budget, periodStart: new Date(start).toISOString(), resetsAt: new Date(end).toISOString() } };
}
function item(id = 'synthetic-bill-a', model = 'grok-4-7') {
  return { billingItemId: id, eventTime: new Date(start + 1000).toISOString(), product: 'cursor', chargeCategory: 'usage',
    usageType: 'included', usage: { 'prompt-text-tokens': '1000000', 'completion-text-tokens': '100',
      'cached-prompt-text-tokens': '200000', 'cache-write-text-tokens': '0' }, totalTokens: '1200100',
    pricing: { currency: 'USD', contracted: '0.0000000000' },
    displayExtras: { model, userEmail: 'secret@example.invalid', displayLabel: 'private label' },
    principal: { type: 'user', id: 'private-user-id' }, body: 'must not persist' };
}
test('new weekly subscription uses the ledger dates and capacity, legacy keeps monthly windows', () => {
  const monthlyEnd = end + 20 * 86400000;
  const plan = { isMerged: true, planInfo: { billingCycleEnd: monthlyEnd, includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY', includedUsageResetsAt: end } };
  const result = subscriptionWindow(plan, { billingCycleStart: start, billingCycleEnd: monthlyEnd }, {}, status());
  assert.equal(result.resetsAt, end); assert.equal(result.billingCycleEnd, monthlyEnd);
  assert.equal(result.officialQuota.usedPercent, 2.5); assert.equal(result.officialQuota.quotaEstimate.packageTotalCents, 5000);
  const legacy = subscriptionWindow({ isMerged: false }, { billingCycleStart: start, billingCycleEnd: monthlyEnd }, {});
  assert.equal(legacy.kind, 'legacy'); assert.equal(legacy.resetsAt, monthlyEnd); assert.equal(legacy.windowMinutes, null);
  const fallback = subscriptionWindow(plan, {}, {}, null);
  assert.equal(fallback.startsAt, start); assert.equal(fallback.startsEstimated, true);
  const absent = subscriptionWindow({ isMerged: true, planInfo: { billingCycleEnd: monthlyEnd } }, {}, {});
  assert.equal(absent.resetsAt, null); assert.equal(absent.startsAt, null);
});
test('zero, exhaustion, sentinels and unavailable quota remain distinct', () => {
  assert.equal(quotaFromStatus(status(0)).usedPercent, 0);
  assert.equal(quotaFromStatus(status(5000)).usedPercent, 100);
  assert.equal(quotaFromStatus(status(5200)).usedPercent, 104);
  assert.equal(quotaFromStatus(status(-1)), null); assert.equal(quotaFromStatus(status(10, -1)), null);
  assert.equal(quotaFromStatus(status(10, 0)), null);
  assert.equal(quotaFromStatus({ ...status(), availability: 'identity_unlinked' }), null);
  assert.equal(quotaFromStatus({ ...status(), weeklyIncludedStatus: { status: 'unavailable' } }), null);
});
test('billing imports four token components, actual zero billing and safe stable account keys', () => {
  const key = accountKey('auth0|synthetic-a');
  const event = billingItemEvent(item(), key);
  assert.equal(event.input, 1000000); assert.equal(event.cacheRead, 200000); assert.equal(event.output, 100);
  assert.equal(event.model, 'grok-4.7'); assert.equal(event.fastKnown, false);
  assert.equal(event.billingAmount, '0.0000000000'); assert.equal(event.costCents, 0);
  const priced = priceEvent(event, builtInSnapshot(1));
  assert.ok(priced.equivalentCostCents > 0);
  assert.equal(event.eventKey, billingItemEvent({ ...item(), usage: { ...item().usage } }, key).eventKey);
  assert.notEqual(event.eventKey, billingItemEvent(item(), accountKey('auth0|synthetic-b')).eventKey);
  assert.equal(accountKey('auth0|synthetic-a'), accountKey('synthetic-a'));
  assert.doesNotMatch(JSON.stringify(event), /private|secret@example|must not persist|synthetic-bill-a/);
  assert.equal(billingItemEvent({ ...item(), product: 'grok' }, key), null);
  assert.equal(billingItemEvent({ ...item(), chargeCategory: 'credit' }, key), null);
  assert.throws(() => billingItemEvent({ ...item(), totalTokens: '1200101' }, key), /未支持/);
  assert.throws(() => billingItemEvent({ ...item(), usage: { ...item().usage, 'prompt-text-tokens': '-1' } }, key), /无效/);
});
test('explicit Fast Grok 4.7 uses 2x official rates, never its zero contracted price', () => {
  const a = billingItemEvent(item('a', 'grok-4-7-high-fast'), 'account');
  const b = billingItemEvent(item('b', 'grok-4-7'), 'account');
  assert.equal(a.fastKnown, true); assert.equal(a.fast, true);
  const prices = [a, b].map(e => priceEvent(e, builtInSnapshot(1)).equivalentCostCents);
  assert.equal(prices[0], prices[1] * 2);
  assert.equal(quotaFromStatus(status()).quotaEstimate.usedCents, 125);
});
test('paged billing deduplicates replay, filters Grok, and fails on incomplete pagination', async () => {
  const calls = [];
  const rows = await fetchBillingItems({}, async (_auth, method, url) => {
    calls.push({ method, url });
    return calls.length === 1 ? { data: [item('a')], pagination: { hasMore: true, nextCursor: 'page2' } }
      : { data: [item('a'), item('b'), { ...item('c'), product: 'grok' }], pagination: { hasMore: false } };
  }, { start, end, accountKey: 'account' });
  assert.equal(rows.events.length, 2); assert.equal(calls[0].method, 'GET');
  assert.equal(new URL(calls[1].url).searchParams.get('cursor'), 'page2');
  await assert.rejects(fetchBillingItems({}, async () => ({ data: [item()], pagination: { hasMore: true } }), { start, end, accountKey: 'a' }), /分页不完整/);
  await assert.rejects(fetchBillingItems({}, async () => ({ availability: 'identity_unlinked' }), { start, end, accountKey: 'a' }), /暂不可用/);
});
test('weekly date flows to history, forecast and native meters rather than invoice date', () => {
  const now = start + 2 * 86400000;
  const data = { fetchedAt: now, subscriptionKind: 'x-subscription', billingCycleStart: start - 20 * 86400000,
    billingCycleEnd: end + 20 * 86400000, cursorModels: { name: 'X 共享周额度', percentUsed: 2.5, officialPercentUsed: 2.5,
      percentRemaining: 97.5, startsAt: start, resetsAt: end, windowMinutes: 10080,
      samplePool: 'cursor-weekly:account', quotaEstimate: quotaFromStatus(status()).quotaEstimate,
      equivalentQuota: { usedCents: 500, inferredTotalCents: 20000, inferredRemainingCents: 19500 } } };
  const points = livePointsFromSnapshot(data, now);
  assert.equal(points[0].pool, 'cursor-weekly:account'); assert.equal(points[0].resetsAt, end);
  const cycle = groupCycles(points, 'cursor-weekly', now)[0]; assert.equal(cycle.startAt, start); assert.equal(cycle.endAt, end);
  const insights = buildQuotaInsights(data, now); assert.equal(insights[0].resetsAt, end); assert.equal(insights[0].label, 'X 共享周额度');
  const meter = meterRows({ data }, now).rows[0].meters[0];
  assert.equal(meter.value, 97.5); assert.equal(meter.remainingCents, 19500); assert.equal(meter.amountEstimated,true); assert.equal(meter.pace, 5 / 7 * 100);
  assert.ok(!meterRows({ data }, now).rows.some(row => row.label === '三方'));
  assert.equal(meterRows({ data }, end).rows[0].meters[0].value, null);
  assert.equal(buildQuotaInsights(data, end)[0].remainingPercent, null);
  const noReset = { ...data, cursorModels: { ...data.cursorModels, resetsAt: null, startsAt: null } };
  assert.equal(buildQuotaInsights(noReset, now)[0].resetsAt, null);
  assert.equal(livePointsFromSnapshot(noReset, now)[0].resetsAt, null);
  assert.equal(meterRows({ data: noReset }, now).rows[0].meters[0].pace, null);
  const tank = combinedTank([{ id: 'shared', capacityBasis: 'subscription-credit', capacityCents: 5000, remaining: 97.5 },
    { id: 'cursor-models', capacityCents: 1000, remaining: 50 }]);
  assert.equal(tank.capacityCents, 1000);
  assert.deepEqual(sizeScales([{ capacityBasis: 'subscription-credit', capacityCents: 5000 }, { capacityCents: 200000 }]), [1, 1]);
});

test('equivalent quota uses Included first-party model values and exact server percent, never the ledger amount',()=>{
  const row={...billingItemEvent(item(),'a'),pool:'cursor-models',equivalentCostCents:125};
  const args={startsAt:start,resetsAt:end,sampledAt:start+5000};
  const q=equivalentQuota([row,{...row,eventKey:'cursor:v3:credit',billingBasis:{usageType:'credits'},equivalentCostCents:10000},
    {...row,eventKey:'cursor:v3:third',pool:'other-models',equivalentCostCents:10000},
    {...row,eventKey:'cursor:v3:expired',timestamp:start-1,equivalentCostCents:10000}],2.5,args);
  assert.equal(q.usedCents,125);assert.equal(q.inferredTotalCents,5000);assert.equal(q.inferredRemainingCents,4875);
  assert.equal(q.estimateStatus,'conditional-model-equivalent');assert.equal(q.packageTotalSource,'model-equivalent-inferred');
  assert.equal(q.unknownFastCount,1);assert.equal(q.requestCount,1);
  assert.equal(equivalentQuota([row],0,args).inferredTotalCents,null);
  assert.equal(equivalentQuota([],10,args).inferredTotalCents,null);
  assert.equal(equivalentQuota([row],100,args).inferredRemainingCents,0);
  assert.equal(equivalentQuota([row],101,args).inferredTotalCents,null);
  assert.equal(equivalentQuota([row],-1,args).inferredTotalCents,null);
  assert.equal(equivalentQuota([row],null,args).inferredTotalCents,null);
  assert.equal(equivalentQuota([row],2.5,{...args,startsAt:null}).inferredTotalCents,null);
  assert.equal(equivalentQuota([row],2.5,{...args,sampledAt:end}).inferredTotalCents,null);
  assert.equal(equivalentQuota([{...row,equivalentCostCents:null}],2.5,args).estimateStatus,'unpriced-events');
  assert.equal(equivalentQuota([row],2.5,{...args,hasOtherIncludedUsage:true}).estimateStatus,'other-shared-product-usage');
});
test('failed refresh replays only matching accounts and retains the quota sampling time', () => {
  const history = { loadCache: key => key === 'cursor-snapshot:a' ? { value: { accountKey: 'a', fetchedAt: start } }
    : { value: { accountKey: 'a', fetchedAt: start } } };
  assert.equal(cachedSnapshot(history, 'a').value.fetchedAt, start);
  assert.equal(cachedSnapshot(history, 'b'), null); assert.equal(cachedSnapshot(history, null), null);
  const live = livePointsFromSnapshot({ fetchedAt: start + 300000,
    cursorModels: { sampledAt: start, samplePool: 'cursor-weekly:a', percentUsed: 2, startsAt: start-1000, resetsAt: end } });
  assert.equal(live[0].timestamp, start);
});

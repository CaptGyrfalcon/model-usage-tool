const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

test('live collection switches old/new/old, preserves history and never replays another account', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-account-test-'));
  const originalHome = os.homedir, originalAppData = process.env.APPDATA, originalFetch = global.fetch;
  os.homedir = () => temp;
  process.env.APPDATA = path.join(temp, 'AppData/Roaming');
  const statePath = path.join(process.env.APPDATA, 'Cursor/User/globalStorage/state.vscdb');
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const state = new DatabaseSync(statePath);
  state.exec('CREATE TABLE ItemTable(key TEXT PRIMARY KEY, value TEXT)');
  const set = (key, value) => state.prepare('INSERT OR REPLACE INTO ItemTable VALUES(?,?)').run(key, value);
  function jwt(id, expired = false) {
    return `header.${Buffer.from(JSON.stringify({ sub: `auth0|synthetic-${id}`, exp: Math.floor(Date.now()/1000) + (expired ? -3600 : 3600) })).toString('base64url')}.signature`;
  }
  let account = 'old', billsFail = false, statusFail = false, resetOffset = 0;
  function switchAccount(id, expired = false) {
    account = id; set('cursorAuth/accessToken', jwt(id, expired)); set('cursorAuth/cachedEmail', `${id}@example.invalid`);
    set('cursorAuth/stripeMembershipType', 'pro'); set('cursorAuth/refreshToken', 'synthetic-refresh');
  }
  switchAccount('old');
  const now = Date.now(), day = 86400000, weekStart = now - day, weekEnd = now + 6*day;
  global.fetch = async (url, options) => {
    const u = new URL(url);
    assert.equal(options.redirect, 'error'); assert.ok(options.signal);
    let data;
    if (u.pathname === '/oauth/token') throw new Error('synthetic network failure');
    if (u.pathname === '/api/auth/me') data = { id: 1, email: `${account}@example.invalid` };
    else if (u.pathname === '/api/usage-summary') data = { membershipType: 'pro', billingCycleStart: now-10*day, billingCycleEnd: now+20*day,
      individualUsage: { plan: { autoPercentUsed: account === 'old' ? 25 : 0, apiPercentUsed: 10, limit: 1000, used: 100 } } };
    else if (u.pathname.endsWith('/GetPlanInfo')) data = { isMerged: account === 'new', planInfo: { planName: account === 'new' ? 'X Premium' : 'Pro',
      billingCycleEnd: now+20*day, ...(account === 'new' ? { includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY', includedUsageResetsAt: weekEnd+resetOffset } : {}) } };
    else if (u.pathname.endsWith('/GetCurrentPeriodUsage')) data = { billingCycleStart: now-10*day, billingCycleEnd: now+20*day,
      planUsage: { autoPercentUsed: account === 'new' ? 10 : 25, apiPercentUsed: 10 } };
    else if (u.pathname.endsWith('/usage-status')) {
      if (statusFail) throw new Error('synthetic network failure');
      data = { availability: 'available', weeklyIncludedStatus: { status: 'metered' }, weeklyIncludedUsage: { usedCents: 120, budgetCents: 1200,
        periodStart: new Date(weekStart+resetOffset).toISOString(), resetsAt: new Date(weekEnd+resetOffset).toISOString() },
        monthlyUsage: { usedCents: 0, limitCents: null, creditsUsedCents: 0 } };
    } else if (u.pathname.endsWith('/query-billing-items')) {
      if (billsFail) throw new Error('synthetic network failure');
      data = { data: [{ billingItemId: 'synthetic-new-request', eventTime: new Date(now-30000).toISOString(), product: 'cursor',
        chargeCategory: 'usage', usageType: 'included', displayExtras: { model: 'grok-4-7', userEmail: 'must-not-leak', displayLabel: 'private' },
        totalTokens: '1230', usage: { 'prompt-text-tokens': '1000', 'cached-prompt-text-tokens': '200', 'completion-text-tokens': '30', 'cache-write-text-tokens': '0' },
        pricing: { currency: 'USD', contracted: '0.0000000000' } }], pagination: { hasMore: false } };
    } else if (u.pathname.endsWith('/get-filtered-usage-events')) data = { totalUsageEventsCount: 1,
      usageEventsDisplay: [{ timestamp: now-60000, model: 'cursor-grok-4.6-high-fast', conversationId: 'synthetic-old-request',
        tokenUsage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, chargedCents: 0 }] };
    else if (u.pathname.endsWith('/get-aggregated-usage-events')) data = { totalInputTokens: 100, totalOutputTokens: 10, aggregations: [] };
    else throw new Error('unexpected endpoint');
    return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let history;
  try {
    const { fetchCursorSnapshot, getQuotaTimeline, resolveAuth, cursorFetch, withCursorHistoryTotals } = require('../src/lib.cjs');
    const { getHistory } = require('../src/history.cjs');
    const { builtInSnapshot } = require('../src/pricing.cjs');
    history = getHistory();
    const catalog = history.pricingSnapshot(history.savePricingSnapshot(builtInSnapshot(1)));
    const old = await fetchCursorSnapshot(catalog);
    const oldHistoryBefore = history.getEvents({sources:'cursor'});
    assert.equal(old.subscriptionKind, 'legacy'); assert.equal(old.cursorModels.quotaEstimate.inferredTotalCents, 45000);
    assert.equal(old.eventCount, 1); assert.equal(old.tokens.today.total, 110);
    switchAccount('new');
    const fresh = await fetchCursorSnapshot(catalog);
    assert.equal(fresh.subscriptionKind, 'x-subscription'); assert.equal(fresh.quotaCycleEnd, weekEnd);
    assert.equal(fresh.billingCycleEnd, now+20*day); assert.equal(fresh.cursorModels.quotaEstimate.usedCents, 120);
    assert.equal(fresh.cursorModels.quotaEstimate.inferredTotalCents, 1200); assert.equal(fresh.cursorModels.percentUsed, 10);
    assert.equal(fresh.otherModels, null); assert.equal(fresh.eventCount, 2); assert.equal(fresh.tokens.today.total, 1340);
    assert.equal(fresh.tokens.cycle.total, 1230); assert.equal(fresh.cycleEventCount, 1);
    assert.equal(fresh.tokens.d30.total, 1340);
    assert.equal(fresh.modelBreakdowns.coarse.reduce((sum,row)=>sum+row.total,0), 1340);
    assert.equal(fresh.trends.month.reduce((sum,row)=>sum+row.total,0), 1340);
    const replayedOld = withCursorHistoryTotals(old, history.getEvents({ sources: 'cursor' }), Date.now());
    assert.equal(replayedOld.tokens.today.total, 1340); assert.equal(replayedOld.cursorModels.percentUsed, 25);
    assert.equal(replayedOld.cursorModels.sampledAt, old.cursorModels.sampledAt);
    assert.equal(fresh.costs.cycleCents, 0); assert.ok(fresh.costs.cycleEquivalent.equivalentCostCents > 0);
    assert.doesNotMatch(JSON.stringify(fresh), /must-not-leak|private|synthetic-refresh|signature/);
    const beforeTier = history.getEvents({sources:'cursor'}).find(e=>e.accountKey===fresh.accountKey);
    assert.equal(beforeTier.fastKnown,false);
    assert.equal(fresh.cursorModels.equivalentQuota.usedCents,beforeTier.equivalentCostCents);
    assert.equal(fresh.cursorModels.equivalentQuota.inferredTotalCents,beforeTier.equivalentCostCents*10);
    history.db.prepare(`INSERT INTO cursor_local_turns VALUES(?,?,?,?,?,?,?,?,?)`).run(fresh.accountKey,'synthetic-turn',
      'synthetic-composer',now-31000,'grok-4.7',1,'high','256k',now);
    history.db.prepare('INSERT INTO cursor_local_calls VALUES(?,?,?,?)').run(fresh.accountKey,'synthetic-call','synthetic-turn',now-30000);
    const repeated = await fetchCursorSnapshot(catalog);
    assert.equal(repeated.eventCount, 2); assert.equal(history.getEvents({ sources: 'cursor' }).length, 2);
    const afterTier=history.getEvent('cursor',beforeTier.eventKey);
    assert.equal(afterTier.fast,true);assert.equal(afterTier.fastKnown,true);assert.equal(afterTier.effort,'high');
    assert.equal(afterTier.tierSource,'local-request-observed');
    assert.equal(afterTier.equivalentCostCents,beforeTier.equivalentCostCents*2);
    assert.equal(afterTier.pricingSnapshotId,beforeTier.pricingSnapshotId);
    assert.equal(repeated.costs.cycleCents,0);assert.equal(repeated.cursorModels.percentUsed,10);
    assert.equal(repeated.costs.cycleEquivalent.equivalentCostCents,afterTier.equivalentCostCents);
    assert.equal(repeated.cursorModels.equivalentQuota.usedCents,afterTier.equivalentCostCents);
    assert.equal(repeated.cursorModels.equivalentQuota.inferredTotalCents,afterTier.equivalentCostCents*10);
    assert.equal(repeated.cursorModels.equivalentQuota.unknownFastCount,0);
    history.saveCache(`cursor-snapshot:${fresh.accountKey}`,repeated);
    assert.deepEqual(history.getEvents({sources:'cursor'}).filter(e=>e.accountKey===old.accountKey),oldHistoryBefore);
    const graph = getQuotaTimeline({ pool: 'cursor-weekly', now: Date.now()+1000 });
    assert.equal(graph.pool, 'cursor-weekly'); assert.equal(graph.cycle.endAt, weekEnd);
    assert.equal(graph.pools.find(p => p.id === 'cursor-models').hasData, false);
    billsFail = true;
    const failure = await fetchCursorSnapshot(catalog);
    assert.equal(failure.usageStatus.ok, false); assert.equal(failure.usageStatus.sampledAt, repeated.usageStatus.sampledAt);
    assert.equal(failure.tokens.today.total, 1340); assert.equal(failure.eventCount, 2);
    assert.deepEqual(failure.cursorModels.equivalentQuota,{...repeated.cursorModels.equivalentQuota,stale:true});
    statusFail = true;
    const fallback = await fetchCursorSnapshot(catalog);
    assert.equal(fallback.cursorModels.percentUsed, 10); assert.equal(fallback.cursorModels.quotaEstimate.inferredTotalCents, null);
    assert.equal(fallback.cursorModels.resetsAt, weekEnd);
    statusFail = false; billsFail = false; resetOffset = day;
    const resetSnapshot=await fetchCursorSnapshot(catalog);
    assert.equal(resetSnapshot.cursorModels.equivalentQuota.inferredTotalCents,null);
    const boundaries = history.getQuotaSamples({ source: 'cursor' }).filter(p=>p.pool.startsWith('cursor-weekly:'));
    assert.ok(boundaries.some(p=>p.resetsAt===weekEnd)); assert.ok(boundaries.some(p=>p.resetsAt===weekEnd+day));
    switchAccount('old');
    const returned = await fetchCursorSnapshot(catalog);
    assert.equal('equivalentQuota' in returned.cursorModels,false);
    assert.equal(returned.eventCount, 2); assert.equal(returned.tokens.today.total, 1340);
    assert.equal(returned.tokens.cycle.total, 110); assert.equal(returned.cycleEventCount, 1);
    assert.equal(history.getEvents({ sources: 'cursor' }).length, 2);
    assert.equal(getQuotaTimeline({ pool: 'cursor-models', now: Date.now()+1000 }).pools.find(p=>p.id==='cursor-weekly').hasData, false);
    switchAccount('new', true);
    fs.writeFileSync(path.join(temp,'AppData/Roaming/cursor-usage-widget/session.json'),JSON.stringify({accessToken:jwt('old')}));
    await assert.rejects(resolveAuth(), /刷新失败/);
    await assert.rejects(cursorFetch({},'GET','https://example.invalid/api'), /不受信任/);
  } finally {
    history?.db.close(); state.close(); global.fetch = originalFetch; os.homedir = originalHome;
    if (originalAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = originalAppData;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

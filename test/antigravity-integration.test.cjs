const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
test('Antigravity alone starts, imports real request metadata with locked API prices and account-scoped quota', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'antigravity-integration-'));
  const home = os.homedir, originalFetch = global.fetch;
  const previousEnv = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
  os.homedir = () => temp; process.env.APPDATA = path.join(temp, 'AppData/Roaming'); process.env.LOCALAPPDATA = path.join(temp, 'AppData/Local');
  const a = require('../src/antigravity.cjs'), originalSubscription = a.fetchSubscription;
  let history;
  try {
    const now = Date.now(); let identity = 'account-a';
    const source = path.join(temp, '.gemini/antigravity/conversations'); fs.mkdirSync(source,{recursive:true});
    const db = require('./antigravity-fixture.cjs').database(path.join(source,'conversation.db'),now); db.close();
    fs.copyFileSync(path.join(source,'conversation.db'),path.join(source,'fork.db'));
    a.fetchSubscription = (h, opts) => originalSubscription(h, { ...opts, context: () => identity, discover: () => [{}], validate: async () => true, summaryRequest: async () => require('./antigravity-quota-fixture.cjs')(now),
      request: async () => ({ userStatus: { email: `${identity}@example.invalid`, planStatus: { planInfo: { planName: 'Pro' } },
        cascadeModelConfigData: { clientModelConfigs: [{ modelId: 'gemini-pro', label: 'Gemini Pro', quotaInfo: { remainingFraction: .8, resetTime: new Date(now + 3600000).toISOString() } }] } } }) });
    global.fetch = async () => { throw Error('Synthetic offline'); };
    const lib = require('../src/lib.cjs'); history = require('../src/history.cjs').getHistory();
    const snapshot = await lib.fetchSnapshot();
    assert.equal(snapshot.antigravity.planName, 'Pro'); assert.equal(snapshot.sourceStatus.antigravity.ok, true);
    assert.equal(snapshot.combined.eventCount, 1); assert.equal(snapshot.combined.tokens.today.total, 330);
    assert.equal(snapshot.antigravity.tokenUsageSupported, true); assert.equal(snapshot.antigravity.tokens.today.total, 330);
    assert.equal(snapshot.sources.antigravity.eventCount, 1); assert.ok(snapshot.antigravity.costs.today.equivalentCostCents > 0);
    assert.equal(snapshot.modelUsage.sources.antigravity.eventCount, 1);
    const w = snapshot.antigravity.quota.windows[0];
    const timeline = lib.getQuotaTimeline({ pool: w.id });
    assert.equal(timeline.series.length, 1); assert.equal(timeline.cycle.reference.estimated, true); assert.equal(timeline.cycle.reference.endAt, w.resetsAt);
    const sampledAt = timeline.series[0].at;
    await lib.fetchSnapshot(); assert.equal(history.getQuotaSamples({ source: 'antigravity' }).length, 4);
    assert.equal(lib.getQuotaTimeline({ pool: w.id }).series[0].at, sampledAt);
    const date = new Date(now); const dateKey = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    const receipt = require('../src/receipt.cjs').getReceipt(history, { source: 'antigravity', date: dateKey });
    assert.match(receipt.costNote, /官方 API 价格/);
    for (const kind of ['json', 'csv']) assert.equal(require('../src/event-export.cjs').exportUsageEvents(history, { filePath: path.join(temp, `empty.${kind}`), source: 'antigravity', kind }).count, 1);
    const originalPrice = history.getEvents({sources:'antigravity'})[0].equivalentCostCents;
    const price = history.latestPricingSnapshot();price.modelsBySource.antigravity['gemini-4-hydrogen'].standard.short.input=99;history.savePricingSnapshot(price);
    await lib.fetchSnapshot(); assert.equal(history.getEvents({sources:'antigravity'})[0].equivalentCostCents,originalPrice);
    identity = 'account-b';
    await lib.fetchSnapshot({ network: false });
    assert.equal(lib.getQuotaTimeline({ pool: w.id }).series.length, 0);
    assert.equal(history.getQuotaSamples({ source: 'antigravity' }).length, 4);

    const oldCatalog = history.latestPricingSnapshot();
    delete oldCatalog.modelsBySource.antigravity['gemini-4-neon'];
    oldCatalog.antigravityPricingVersion = 1;
    const oldId = history.savePricingSnapshot(oldCatalog);
    const pending = { source: 'antigravity', timestamp: now, input: 100, output: 30, cacheRead: 200,
      reasoning: 10, fastKnown: false, pricingSnapshotId: oldId, pricingStatus: 'unavailable' };
    history.upsertEvents([{ ...pending, eventKey: 'past-neon', model: 'gemini-4-neon' },
      { ...pending, eventKey: 'unknown-neon', model: 'gemini-4-neon-unverified' }]);
    await lib.fetchSnapshot({ network: false });
    const neon = history.getEvent('antigravity', 'past-neon');
    assert.ok(Math.abs(neon.equivalentCostCents - .078) < 1e-10);
    assert.notEqual(neon.pricingSnapshotId, oldId);
    assert.equal(history.pricingSnapshot(neon.pricingSnapshotId).modelsBySource.antigravity['gemini-4-neon'].standard.short.input, 3);
    assert.equal(neon.quotaEquivalentCostCents, null);
    assert.equal(history.getEvent('antigravity', 'unknown-neon').equivalentCostCents, null);
    const neonReceipt = require('../src/receipt.cjs').getReceipt(history, { source: 'antigravity', date: dateKey });
    assert.ok(neonReceipt.rows.some(row => row.model === 'gemini-4-neon' && row.costCents > 0));

    const opus = 'claude-opus-5-5-medium';
    history.upsertEvents([{ ...pending, eventKey: 'past-opus', model: opus }]);
    const fixture = require('./antigravity-fixture.cjs');
    const opusDb = fixture.database(path.join(source, 'opus.db'), now);
    try {
      opusDb.prepare('UPDATE gen_metadata SET data=? WHERE idx=0').run(fixture.generator({ model: opus, id: 'new-opus' }));
    } finally { opusDb.close(); }
    const refreshed = await lib.fetchSnapshot({ network: false });
    const opusRequests = history.getEvents({ sources: 'antigravity' }).filter(event => event.model === opus);
    assert.equal(opusRequests.length, 2);
    for (const event of opusRequests) {
      assert.ok(Math.abs(event.equivalentCostCents - .104) < 1e-10);
      assert.equal(event.quotaEquivalentCostCents, null);
    }
    assert.match(history.getEvent('antigravity', 'past-opus').pricingStatus, /^first-import-/);
    assert.equal(refreshed.antigravity.costs.today.pricedEvents, 4);
    const opusReceipt = require('../src/receipt.cjs').getReceipt(history, { source: 'antigravity', date: dateKey });
    assert.ok(opusReceipt.rows.some(row => row.model === opus && Math.abs(row.costCents - .208) < 1e-10));

    const poolKey = `antigravity-pools:${snapshot.antigravity.subscription.accountKey}`;
    const pools = history.loadCache(poolKey).value;
    const geminiPool = pools.find(pool => pool.group === 'Gemini Models' && pool.label.endsWith('每周'));
    const partnerPool = pools.find(pool => pool.group === 'Claude and GPT models' && pool.label.endsWith('每周'));
    const checkAt = Math.max(now + 2_000, Date.now());
    history.saveCache('antigravity-active-account', { accountKey: snapshot.antigravity.subscription.accountKey });
    history.saveQuotaSample({ source: 'antigravity', pool: `${partnerPool.id}:${snapshot.antigravity.subscription.accountKey}`,
      usedPercent: 20, timestamp: checkAt, windowMinutes: 10080, resetsAt: now + 3600000 });
    history.saveCache(poolKey, pools.map(({ group, ...legacy }) => legacy));
    const geminiUsage = lib.getQuotaTimeline({ pool: geminiPool.id, now: checkAt }).cycleApiUsage;
    assert.equal(geminiUsage.modelGroup, 'Gemini Models');
    assert.ok(geminiUsage.models.length >= 2 && geminiUsage.models.every(row => row.model.startsWith('gemini-')));
    assert.equal(geminiUsage.usedPercent, 25);
    assert.equal(geminiUsage.theoreticalCents, geminiUsage.cents * 4);
    const partnerUsage = lib.getQuotaTimeline({ pool: partnerPool.id, now: checkAt }).cycleApiUsage;
    assert.equal(partnerUsage.modelGroup, 'Claude and GPT models');
    assert.deepEqual(partnerUsage.models.map(row => row.model), [opus]);
    assert.ok(Math.abs(partnerUsage.cents - .208) < 1e-10);
    assert.ok(Math.abs(partnerUsage.theoreticalCents - 1.04) < 1e-10);

    const beforeHelium = history.latestPricingSnapshot();
    delete beforeHelium.modelsBySource.antigravity['gemini-helium'];
    beforeHelium.antigravityPricingVersion = 3;
    const pricingSnapshotId = history.savePricingSnapshot(beforeHelium);
    const helium = { ...pending, pricingSnapshotId, fastKnown: true, fast: false, model: 'gemini-4-helium' };
    history.upsertEvents([{ ...helium, eventKey: 'past-helium' }]);
    history.db.exec("UPDATE usage_events SET api_price='{}' WHERE event_key='past-helium'");
    const heliumDb = fixture.database(path.join(source, 'helium.db'), now);
    try {
      heliumDb.prepare('UPDATE gen_metadata SET data=? WHERE idx=0').run(fixture.generator({ model: 'gemini-helium', id: 'new-helium' }));
    } finally { heliumDb.close(); }
    await lib.fetchSnapshot({ network: false });
    const again = await lib.fetchSnapshot({ network: false });
    const query = { sources: 'antigravity', query: 'helium', api: true };
    const matches = history.queryEvents(query);
    assert.equal(matches.total, 2);
    assert.ok(matches.events.every(row => Math.abs(row.equivalentCostCents - .039) < 1e-10));
    const backfilled = history.getEvent('antigravity', 'past-helium');
    assert.equal(backfilled.model, helium.model);
    assert.notEqual(backfilled.pricingSnapshotId, pricingSnapshotId);
    assert.equal(backfilled.quotaEquivalentCostCents, null);
    assert.equal(history.pricingSnapshot(pricingSnapshotId).modelsBySource.antigravity['gemini-helium'], undefined);
    const group = again.modelUsage.sources.antigravity.modelBreakdowns.exact.find(row => row.name === 'gemini-helium');
    assert.equal(group.count, 2);
    assert.equal(group.total, 660);
    assert.ok(Math.abs(group.costCents - .078) < 1e-10);
    const trend = lib.buildTrendSeries(matches.events, 'day', now).find(row => row.count);
    assert.deepEqual(Object.keys(trend.models), ['gemini-helium']);
    assert.equal(trend.models['gemini-helium'].total, 660);
    const google = require('../src/renderer/usage-charts.js').providerRows(again.modelUsage.sources,
      { source: 'antigravity' }).find(row => row.key === 'google');
    assert.ok(google.models.some(row => row.label === 'Gemini Helium' && row.total === 660));
    for (const kind of ['csv', 'json']) {
      const filePath = path.join(temp, 'helium.' + kind);
      const result = require('../src/event-export.cjs').exportUsageEvents(history, { filePath, kind, source: 'antigravity', query: 'helium' });
      assert.equal(result.count, 2);
      const data = fs.readFileSync(filePath, 'utf8');
      if (kind === 'csv') assert.match(data, /Gemini Helium,.*0\.000390/);
      else assert.ok(JSON.parse(data).some(row => row.model === helium.model && row.equivalentCostCents > 0));
    }

    const retiredId = 'antigravity-gemini-desktop-10080';
    const retiredPool = `${retiredId}:${snapshot.antigravity.subscription.accountKey}`;
    history.saveQuotaSample({ source: 'antigravity', pool: retiredPool, usedPercent: 10,
      timestamp: now - 1000, windowMinutes: 10080, resetsAt: now + 3600000 });
    const defaults = lib.loadSettings();
    lib.saveSettings({ orbPool: retiredId, quotaLevelPool: retiredId });
    assert.equal(lib.loadSettings().orbPool, defaults.orbPool);
    assert.equal(lib.loadSettings().quotaLevelPool, defaults.quotaLevelPool);
    const upgraded = await lib.fetchSnapshot({ network: false });
    assert.ok(!JSON.stringify(upgraded).includes(retiredId));
    const retiredTimeline = lib.getQuotaTimeline({ pool: retiredId });
    assert.notEqual(retiredTimeline.pool, retiredId);
    assert.ok(retiredTimeline.pools.every(pool => pool.id !== retiredId));
    assert.equal(history.getQuotaSamples({ source: 'antigravity' }).find(sample => sample.pool === retiredPool).usedPercent, 10);
  } finally {
    history?.close(); a.fetchSubscription = originalSubscription; global.fetch = originalFetch; os.homedir = home;
    for (const [key,value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

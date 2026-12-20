const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('Kimi existing unpriced requests fill into the first snapshot overview, models, trends, receipt and export', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-price-integration-'));
  const home = os.homedir, originalFetch = global.fetch;
  os.homedir = () => dir; global.fetch = async () => { throw new Error('fixture-offline'); };
  let h;
  try {
    require('../src/codex.cjs').scanCodexUsage = () => { throw new Error('absent'); };
    require('../src/claude-code.cjs').scanClaudeUsage = () => { throw new Error('absent'); };
    require('../src/deepseek.cjs').scanDeepSeekUsage = () => ({ events: [], files: 0, scanErrors: [] });
    require('../src/deepseek.cjs').fetchBalance = async () => ({ balances: [] });
    require('../src/devin.cjs').scanIncrementalDevinUsage = () => ({ events: [], files: 0, scanErrors: [] });
    require('../src/devin.cjs').fetchSubscription = async () => ({ ok: false });
    require('../src/kimi.cjs').scanIncrementalKimiUsage = async () => ({ events: [], files: 1, scanErrors: [] });
    require('../src/kimi.cjs').fetchSubscription = async () => ({ ok: false });
    require('../src/codex-verification.cjs').getVerification().tick = async () => {};
    const { builtInSnapshot, priceEvent } = require('../src/pricing.cjs');
    h = require('../src/history.cjs').getHistory();
    const now = Date.now(), old = builtInSnapshot(now - 1000); delete old.modelsBySource.kimi;
    old.id = h.savePricingSnapshot(old);
    const rows = [
      { source: 'kimi', eventKey: 'kimi:priced', timestamp: now - 10, model: 'k3-256k', effort: 'max', input: 100, cacheRead: 200, output: 10, cacheWrite: 0, fastKnown: false },
      { source: 'kimi', eventKey: 'kimi:unknown', timestamp: now - 20, model: 'kimi-k2.8', effort: 'max', input: 7, cacheRead: 0, output: 3, cacheWrite: 0, fastKnown: false },
      { source: 'kimi', eventKey: 'kimi:k31', timestamp: now - 30, model: 'k3.1-pro-highspeed', effort: null, input: 100, cacheRead: 200, output: 10, cacheWrite: 0, fast: true, fastKnown: true },
    ];
    h.upsertEvents(rows.map(e => ({ ...e, ...priceEvent(e, old) })));
    const lib = require('../src/lib.cjs');
    const d = await lib.fetchSnapshot({ network: false });
    assert.equal(d.kimi.costs.month.pricedEvents, 2); assert.equal(d.kimi.costs.month.coveragePercent, 2 / 3 * 100);
    assert.ok(Math.abs(d.kimi.costs.month.equivalentCostCents - .115) < 1e-10);
    assert.equal(d.sources.kimi.costs.equivalentCostCents, d.kimi.costs.month.equivalentCostCents);
    assert.equal(d.combined.tokens.today.total, 630); assert.equal(d.kimi.requests.today, 3);
    assert.equal(d.modelUsage.sources.kimi.costCoveragePercent, 2 / 3 * 100);
    assert.ok(Math.abs(d.modelUsage.sources.kimi.modelBreakdowns.coarse.reduce((n, row) => n + row.costCents, 0) - .115) < 1e-10);
    assert.equal(h.pricingSnapshot(old.id).modelsBySource.kimi, undefined);
    const saved = h.getEvents({ sources: 'kimi' });
    assert.ok(saved.every(e => e.costCents === null && e.quotaEquivalentCostCents === null));
    assert.notEqual(saved.find(e => e.model === 'k3-256k').pricingSnapshotId, old.id);
    const highspeed = saved.find(e => e.eventKey === 'kimi:k31');
    assert.equal(highspeed.effort, null); assert.ok(Math.abs(highspeed.equivalentCostCents - .064) < 1e-10);
    const trend = lib.getTrendUsage({ count: 1, unit: 'day' }, now, h).sources.kimi.trends.custom;
    assert.equal(trend.reduce((n, p) => n + p.total, 0), 630);
    const receipt = require('../src/receipt.cjs').getReceipt(h, { source: 'kimi', period: 'day', date: new Date(now).toLocaleDateString('en-CA') });
    assert.equal(receipt.rows.filter(r => r.unpriced === 0).length, 2);
    const filePath = path.join(dir, 'export.json');
    require('../src/event-export.cjs').exportUsageEvents(h, { source: 'kimi', kind: 'json', filePath });
    const exported = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    assert.equal(exported.find(row => row.model === 'k3-256k').equivalentCostCents, .051);
    assert.equal(exported.find(row => row.model === 'k3.1-pro-highspeed').equivalentCostCents, .064);
    const repeat = await lib.fetchSnapshot({ network: false });
    assert.equal(repeat.kimi.costs.month.equivalentCostCents, d.kimi.costs.month.equivalentCostCents);
    assert.equal(repeat.combined.tokens.today.total, 630);
  } finally {
    h?.close(); os.homedir = home; global.fetch = originalFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

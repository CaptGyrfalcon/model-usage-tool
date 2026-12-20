const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { builtInSnapshot, priceEvent, refreshPricing } = require('../src/pricing.cjs');
const { parseKimiK3Pricing, parseKimiPricingTable, parseKimiMembershipPricing, fetchKimiPricing,
  KIMI_PRICING_URL, KIMI_CN_PRICING_URL } = require('../src/kimi-pricing.cjs');
const fixture = require('./fixtures/kimi-pricing.cjs');
const { flattenPricingSnapshot } = require('../src/pricing-table.cjs');
const { UsageHistory } = require('../src/history.cjs');
const { getReceipt } = require('../src/receipt.cjs');
const e = { source: 'kimi', model: 'k3-256k', effort: 'max', input: 1000000,
  cacheRead: 2000000, cacheWrite: 0, output: 100000, fast: false, fastKnown: false };

test('Kimi K3 exact models use official USD components independently of Code quota and context', () => {
  const snapshot = { ...builtInSnapshot(), id: 9 };
  for (const model of ['k3', 'k3-256k', 'kimi-k3']) {
    const p = priceEvent({ ...e, model }, snapshot, { authoritativeTotalCents: 99999 });
    assert.equal(p.inputCostCents, 300); assert.equal(p.cacheReadCostCents, 60);
    assert.equal(p.outputCostCents, 150); assert.equal(p.equivalentCostCents, 510);
    assert.equal(p.quotaEquivalentCostCents, null); assert.equal(p.pricingSnapshotId, 9);
    assert.equal(p.cacheWriteCostCents, 0); assert.match(p.pricingStatus, /official-k3-api-equivalent/);
  }
  const rows = flattenPricingSnapshot(snapshot, { source: 'kimi' });
  assert.equal(rows.length, 10); assert.ok(rows.every(r => r.context === 'default'));
  assert.equal(rows.find(r => r.model === 'kimi-k3').cacheWrite1h, 6);
});

test('Kimi unknown aliases, speed, thinking route and nonzero unknown components stay unpriced', () => {
  const snapshot = builtInSnapshot();
  for (const patch of [
    ...['kimi-k2.8', 'k3.1-pro-fast', 'k3-fast', 'k3-high', 'k3-new', 'cursor-k3', 'agent-loop'].map(model => ({ model })),
    { effort: null }, { effort: 'off' }, { cacheWrite: 1 }, { fast: true },
  ]) {
    const p = priceEvent({ ...e, ...patch }, snapshot);
    assert.equal(p.equivalentCostCents, null, JSON.stringify(patch));
    assert.equal(p.pricingStatus, 'unavailable'); assert.equal(p.quotaEquivalentCostCents, null);
  }
  const missing = structuredClone(snapshot); missing.modelsBySource.kimi.k3.standard.short.cacheRead = null;
  assert.equal(priceEvent({ ...e, model: 'k3' }, missing).equivalentCostCents, null);
  assert.ok(priceEvent({ ...e, model: 'k3', cacheRead: 0 }, missing).equivalentCostCents > 0);
});

test('Kimi official parser requires the exact K3 API pricing statement', () => {
  const text = 'select <code>kimi-k3</code>. Pricing is $0.30/MTok for cache-hit input, $3.00/MTok for cache-miss input, and $15.00/MTok for output.';
  const catalog = parseKimiK3Pricing(text);
  assert.deepEqual(catalog.k3.standard.short, { cacheRead: .3, input: 3, output: 15, cacheWrite: null, cacheWrite1h: null });
  for (const bad of [text.replace('kimi-k3', 'kimi-k2.8'), text.replace('$3.00', 'unknown'), text.replace('$15.00', '$0'), '<html>unavailable</html>'])
    assert.throws(() => parseKimiK3Pricing(bad));
});

test('Kimi catalog migration creates a new snapshot, fills only unpriced history and locks its rates', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-pricing-'));
  const h = new UsageHistory(path.join(dir, 'history.sqlite'));
  t.after(() => { h.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const now = Date.now(), old = builtInSnapshot(now - 1000); delete old.modelsBySource.kimi; delete old.kimiPricingVersion;
  const startup = (await refreshPricing(h, { cachedOnly: true, now: now - 2000 })).snapshot;
  assert.ok(startup.id); assert.ok(h.pricingSnapshot(startup.id).modelsBySource.kimi);
  old.id = h.savePricingSnapshot(old);
  const row = { ...e, eventKey: 'kimi:unpriced', timestamp: now - 10, count: 1 };
  h.upsertEvents([{ ...row, ...priceEvent(row, old) }]);
  const latest = (await refreshPricing(h, { cachedOnly: true, now })).snapshot;
  assert.notEqual(latest.id, old.id); assert.equal(h.pricingSnapshot(old.id).modelsBySource.kimi, undefined);
  const fill = priceEvent(row, h.pricingSnapshot(old.id), { fallbackSnapshot: latest });
  assert.equal(fill.pricingSnapshotId, latest.id); assert.equal(fill.equivalentCostCents, 510);
  h.upsertEvents([{ ...row, ...fill }]);
  const changed = structuredClone(latest); changed.modelsBySource.kimi['k3-256k'].standard.short.input = 30;
  changed.id = h.savePricingSnapshot(changed);
  h.upsertEvents([{ ...row, ...priceEvent(row, changed) }]);
  const saved = h.getEvents({ sources: 'kimi' })[0];
  assert.equal(saved.equivalentCostCents, 510); assert.equal(saved.pricingSnapshotId, latest.id);
  assert.equal(saved.costCents, null); assert.equal(saved.quotaEquivalentCostCents, null);
  const receipt = getReceipt(h, { period: 'day', source: 'kimi', date: new Date(now).toLocaleDateString('en-CA') });
  assert.equal(receipt.rows[0].costCents, 510); assert.match(receipt.costNote, /仅汇总已计价请求/);
});

test('Kimi K3.1 and K2 catalog use separate official highspeed rates, not subscription multipliers', () => {
  const snapshot = builtInSnapshot();
  for (const [model, expected] of [['k3.1-pro', 340], ['k3.1-pro-highspeed', 640],
    ['kimi-k2.7-code', 173], ['kimi-for-coding', 173], ['kimi-k2.7-code-highspeed', 346], ['kimi-for-coding-highspeed', 346], ['kimi-k2.6', 167]]) {
    const price = priceEvent({ ...e, model, fast: model.endsWith('-highspeed') }, snapshot);
    assert.equal(price.equivalentCostCents, expected, model); assert.equal(price.quotaEquivalentCostCents, null);
  }
  for (const [model, fast, expected] of [['k3.1-pro', false, 340], ['k3.1-pro-highspeed', true, 640]]) {
    const call = { ...e, model, fast };
    const priced = priceEvent({ ...call, effort: null }, snapshot);
    assert.equal(priced.equivalentCostCents, expected);
    assert.equal(priced.pricingStatus, 'official-k31-api-equivalent');
    for (const effort of ['off', 'none', 'disabled'])
      assert.equal(priceEvent({ ...call, effort }, snapshot).equivalentCostCents, null);
    assert.equal(priceEvent({ ...call, effort: null, cacheWrite: 1 }, snapshot).equivalentCostCents, null);
  }
});

test('Kimi cache writes require evidence of TTL and use separate 5min / 1h rates', () => {
  const snapshot = builtInSnapshot(), write = { ...e, cacheWrite: 1000000, cacheWrite1h: 250000 };
  assert.equal(priceEvent(write, snapshot).cacheWriteCostCents, 375);
  assert.equal(priceEvent({ ...write, cacheWrite1h: null }, snapshot).equivalentCostCents, null);
  assert.equal(priceEvent({ ...write, model: 'k3.1-pro' }, snapshot).equivalentCostCents, null);
  assert.equal(priceEvent({ ...write, model: 'k3.1-pro', cacheWrite1h: 0 }, snapshot).cacheWriteCostCents, 200);
  assert.equal(priceEvent({ ...write, model: 'kimi-k2.7-code', cacheWrite1h: 0 }, snapshot).equivalentCostCents, null);
});

test('K3.1 cache hits are charged once at $0.20/M for both normal and Highspeed', () => {
  const snapshot = builtInSnapshot();
  const sample = { ...e, input: 1000, cacheRead: 9000, output: 500 };
  const normal = priceEvent({ ...sample, model: 'k3.1-pro' }, snapshot);
  const highspeed = priceEvent({ ...sample, model: 'k3.1-pro-highspeed', fast: true }, snapshot);
  for (const p of [normal, highspeed]) {
    assert.equal(p.cacheReadCostCents, .18);
    assert.equal(p.cacheCostCents, .18);
    assert.equal(p.cacheWriteCostCents, 0);
    assert.equal(p.quotaEquivalentCostCents, null);
  }
  assert.equal(normal.inputCostCents, .2); assert.equal(normal.outputCostCents, .5);
  assert.ok(Math.abs(normal.equivalentCostCents - .88) < 1e-12);
  assert.equal(highspeed.inputCostCents, .4); assert.equal(highspeed.outputCostCents, 1);
  assert.ok(Math.abs(highspeed.equivalentCostCents - 1.58) < 1e-12);
});

test('Kimi MDX table and live membership literals are parsed without evaluating remote code', () => {
  const wrapped = fixture.table.replaceAll(/`\$([\d.]+)`/g, (_m, n) => '_jsxs(_Fragment,{children:[`$`,`' + n + '`]})');
  const table = parseKimiPricingTable(wrapped), membership = parseKimiMembershipPricing(fixture.membership);
  assert.equal(table['kimi-k2.7-code-highspeed'].standard.short.cacheRead, .38);
  assert.equal(membership['k3.1-pro'].standard.short.input, 2);
  assert.equal(membership['k3.1-pro-highspeed'].standard.short.cacheRead, .2);
  assert.ok(!membership['kimi-for-coding']);
  for (const s of [fixture.table.replace('1M tokens', '1K tokens'), fixture.table.replace('Cached Input Price', 'Wrong Column'),
    fixture.table.replaceAll('$', '¥'), fixture.table.replace('kimi-k2.6', 'unknown')]) assert.throws(() => parseKimiPricingTable(s));
  assert.throws(() => parseKimiMembershipPricing(fixture.membership.replaceAll('$', '¥')));
});

test('Kimi price asset discovery is restricted to official hosts and partial updates remain useful', async () => {
  const texts = { [KIMI_PRICING_URL]: fixture.table,
    [KIMI_CN_PRICING_URL]: '<script src="https://statics.moonshot.cn/kimi-web-seo/assets/router.js"></script>',
    'https://statics.moonshot.cn/kimi-web-seo/assets/router.js': 'path:`/membership/pricing`,name:X,component:()=>import(`./prices.js`)',
    'https://statics.moonshot.cn/kimi-web-seo/assets/prices.js': fixture.membership };
  const full = await fetchKimiPricing(async url => { assert.ok(Object.hasOwn(texts, url)); return texts[url]; });
  assert.equal(full.warnings.length, 0); assert.equal(full.models['k3.1-pro'].standard.short.input, 2);
  assert.equal(full.models.k3.standard.short.cacheWrite1h, 6);
  const partial = await fetchKimiPricing(async url => { if (url !== KIMI_PRICING_URL) throw Error('offline'); return fixture.table; });
  assert.equal(partial.warnings.length, 1); assert.ok(partial.models['kimi-k2.6']);
  const restricted = await fetchKimiPricing(async url => { if (url === KIMI_PRICING_URL) return fixture.table;
    assert.equal(url, KIMI_CN_PRICING_URL); return '<script src="https://example.invalid/private.js"></script>'; });
  assert.equal(restricted.warnings.length, 1);
});

test('Kimi automatic refresh parses official rates and preserves the previous catalog on failure', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-refresh-'));
  const h = new UsageHistory(path.join(dir, 'history.sqlite')), original = global.fetch;
  t.after(() => { global.fetch = original; h.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  global.fetch = async url => ({ ok: true, text: async () => url === KIMI_PRICING_URL
    ? fixture.table.replaceAll('$3.00', '$4.00') : '' });
  const a = await refreshPricing(h, { force: true });
  assert.equal(a.snapshot.modelsBySource.kimi.k3.standard.short.input, 4);
  global.fetch = async () => { throw new Error('offline'); };
  const b = await refreshPricing(h, { force: true });
  assert.equal(b.snapshot.id, a.snapshot.id); assert.equal(b.snapshot.modelsBySource.kimi.k3.standard.short.input, 4);
  assert.ok(b.snapshot.sourceUrls.includes(KIMI_PRICING_URL));
});

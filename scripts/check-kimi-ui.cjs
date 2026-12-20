// Synthetic preview only; never touches account files or production history.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const output = process.env.WIDGET_TEST_OUTPUT || path.join(root, 'out/kimi-ui');
app.setPath('userData', process.env.WIDGET_TEST_OUTPUT ? path.join(output, 'profile') : path.join(root, 'out/kimi-ui-profile'));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 620, height: 960, show: false,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  await win.loadFile(path.join(root, 'src/renderer/index.html'), { query: { preview: '1', tab: 'overview' } });
  await new Promise(resolve => setTimeout(resolve, 500));
  fs.mkdirSync(output, { recursive: true });
  const checks = await win.webContents.executeJavaScript(`(async () => {
    const result = {}, d = snapshot.data;
    settings.orbMode=false;settings.compact=false;overviewExpanded.add('kimi');render();
    result.card = document.getElementById('kimiPool').innerText.includes('未计价');
    const expectedIcon = window.ReceiptBrandIcons.kimi;
    const brandImages = [...document.querySelectorAll('[data-brand="kimi"] img, #kimiPool .ov-logo img')];
    await Promise.all(brandImages.map(img => img.decode()));
    result.kimiIcons = brandImages.length === 5 && brandImages.every(img => img.src === expectedIcon && img.naturalWidth > 0)
      && expectedIcon !== window.ReceiptBrandIcons.moonshot;
    const originalWindows = d.kimi.quota.windows;
    d.kimi.quota.windows = originalWindows.filter(w => w.id !== 'kimi-10080');render();
    result.newPlanNoWeekly = document.querySelectorAll('#kimiPool .ov-window .ov-ring').length === 3
      && !document.getElementById('kimiPool').textContent.includes('每周');
    d.kimi.quota.windows = originalWindows;render();
    result.windows = document.querySelectorAll('#kimiPool .ov-window .ov-ring').length === 4;
    result.sources = document.querySelectorAll('[data-source="kimi"]').length === 2
      && !!document.querySelector('[data-event-source="kimi"]') && !!document.querySelector('[data-pricing-source="kimi"]');
    result.noOverflow = document.body.scrollWidth <= innerWidth;
    result.unknownDollars = usagePools(d).filter(p => p.source === 'kimi').every(p => !p.capacityCents);
    settings.dataSource='kimi';settings.modelView='list';settings.activeTab='models';render();
    result.models = document.getElementById('modelList').textContent.toLowerCase().includes('kimi');
    result.modelIcon = document.querySelector('#modelList .md-logo img')?.src === expectedIcon;
    settings.modelView='donut';render(); result.donut = document.getElementById('modelDonutContent').innerText.toLowerCase().includes('kimi');
    settings.activeTab='trends';render(); result.trends = !!document.querySelector('#trendChart svg');
    settings.activeTab='events';settings.eventSource='kimi';await loadEventPage();render();
    result.events = document.getElementById('eventList').textContent.includes('Kimi');
    settings.activeTab='pricing';settings.pricingSource='kimi';await loadPricingCatalog();render();
    result.pricingUnknown = document.getElementById('pricingNote').innerText.includes('未计价');
    const kimiRates = document.querySelector('#pricingList .pr-tier');
    result.pricingRates = !!kimiRates && kimiRates.textContent.includes('$3') && kimiRates.textContent.includes('$15')
      && kimiRates.textContent.includes('$0.3') && kimiRates.textContent.includes('1h $6');
    result.pricingK31 = document.getElementById('pricingList').textContent.includes('$2')
      && document.getElementById('pricingList').textContent.includes('$20')
      && document.getElementById('pricingList').textContent.includes('HighSpeed')
      && document.getElementById('pricingList').textContent.includes('—') && document.body.scrollWidth <= innerWidth;
    result.cardPriced = (() => {
      const original = d.kimi.costs;
      d.kimi.costs = {month: {equivalentCostCents: 51, pricedEvents: 1, coveragePercent: 50}};
      settings.activeTab='overview';render();
      const okay = document.getElementById('kimiPool').textContent.includes('$0.51')
        && !!document.querySelector('#kimiPool [title="仅统计已计价记录"]');
      d.kimi.costs = original;return okay;
    })();
    settings.activeTab='levels';settings.quotaLevelPool='kimi-300';await loadQuotaTimeline();render();
    result.level = quotaTimeline.pool === 'kimi-300';
    settings.quotaLevelPool='kimi-month-total';await loadQuotaTimeline();render();
    result.monthPace = quotaTimeline.cycle.reference?.basis === 'previous-reset'
      && document.getElementById('uniformNote').textContent.includes('上一次重置时间')
      && document.getElementById('levelPace').textContent !== '—';
    settings.activeTab='overview';settings.compact=true;render();
    result.compact = document.body.classList.contains('compact') && document.body.scrollWidth <= innerWidth;
    settings.compact=false;await window.widget.toggleFullscreen(true);render();
    result.fullscreen = document.body.classList.contains('fullscreen') && document.body.scrollWidth <= innerWidth;
    await window.widget.toggleFullscreen(false);
    settings.orbMode=true;settings.orbDisplayMode='quota';settings.orbPool='kimi-300';render();
    result.orb = document.getElementById('orbPoolName').innerText.includes('Kimi');
    settings.orbDisplayMode='pool';settings.orbPoolCombined=false;render();
    result.pools = document.querySelectorAll('[data-usage-pool^="kimi-"]').length === 4;
    document.getElementById('receiptSource').value='kimi';document.getElementById('receiptSource').dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 300));
    result.receipt = document.getElementById('receiptCanvas').width > 0 && !document.getElementById('receiptSave').disabled;
    settings.orbMode=false;settings.activeTab='overview';settings.modelView='list';render();
    document.getElementById('kimiPool').scrollIntoView({block:'center'});
    return result;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 200));
  fs.writeFileSync(path.join(output, 'overview.png'), (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript("settings.activeTab='pricing';settings.pricingSource='kimi';render();");
  fs.writeFileSync(path.join(output, 'pricing.png'), (await win.webContents.capturePage()).toPNG());
  console.log(JSON.stringify({ checks, errors }, null, 2));
  for (const [key, value] of Object.entries(checks)) assert.equal(value, true, key);
  assert.deepEqual(errors, []);
  win.destroy(); app.exit(0);
}).catch(error => { console.error(error.message); app.exit(1); });

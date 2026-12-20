// Synthetic data only; all profiles, logs and screenshots use the supplied G: directory.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { windowMetrics } = require('../src/window-layout.cjs');
const output = process.env.WIDGET_TEST_OUTPUT;
if (!output) throw Error('Set WIDGET_TEST_OUTPUT to the diagnostic workspace');
app.setPath('userData', path.join(output, 'profile')); app.setPath('sessionData', path.join(output, 'session'));
app.setPath('logs', path.join(output, 'logs')); app.setPath('crashDumps', path.join(output, 'crashes'));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const win = new BrowserWindow({ width: 620, height: 960, show: false, webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  const errors = []; win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
  await win.loadURL('http://127.0.0.1:4173/?preview=1&tab=overview');
  const checks = await win.webContents.executeJavaScript(`(async()=>{
    const r = {}, d = snapshot.data, w = d.antigravity.quota.windows[0];
    overviewExpanded.add('antigravity'); settings.orbMode=false; settings.compact=false; render();
    const share = document.querySelector('.ov-hero .ov-share rect.antigravity');
    const dot = document.querySelector('.ov-hero .ov-share-legend .antigravity i');
    r.todaySourceColor = !!share && !!dot && getComputedStyle(share).fill === 'rgb(228, 154, 235)'
      && getComputedStyle(dot).backgroundColor === getComputedStyle(share).fill;
    r.card = document.getElementById('antigravityPool').innerText.includes('Pro');
    r.windows = document.querySelectorAll('#antigravityPool .ov-ring').length === 5;
    r.groups=JSON.stringify([...document.querySelectorAll('#antigravityPool .ov-quota-group > h4')].map(n=>n.textContent))===JSON.stringify(['Gemini Models','Claude and GPT models','Gemini 4 Argon']);
    r.groupWindows=JSON.stringify([...document.querySelectorAll('#antigravityPool .ov-quota-group')].map(n=>n.querySelectorAll('.ov-ring').length))===JSON.stringify([2,2,1]);
    r.tokensAndDollars = document.getElementById('antigravityPool').innerText.includes('520.0K') && document.getElementById('antigravityPool').innerText.includes('$0.33');
    r.sources = document.querySelectorAll('[data-source="antigravity"]').length === 2 && !!document.querySelector('[data-event-source="antigravity"]') && !!document.querySelector('[data-pricing-source="antigravity"]');
    const imgs = [...document.querySelectorAll('[data-brand="antigravity"] img, #antigravityPool .ov-logo img')]; await Promise.all(imgs.map(i=>i.decode()));
    r.icons = imgs.length === 5 && imgs.every(i=>i.naturalWidth>0);
    const agyPools = usagePools(d).filter(p=>p.source==='antigravity');
    r.pools = agyPools.length===3 && agyPools.filter(pool=>pool.shortId).length===2
      && officialCombinedPools(agyPools).length===0;
    const bothGeminiModels = id => ['Gemini Helium', 'Gemini 4 Hydrogen'].every(name => document.getElementById(id).textContent.includes(name));
    settings.dataSource='antigravity';settings.activeTab='models';render();r.models=bothGeminiModels('modelList') && document.getElementById('precisionNote').textContent.includes('API');
    settings.modelView='donut';render();r.donut=bothGeminiModels('modelDonutContent');
    settings.activeTab='trends';render();r.trends=document.getElementById('trendTotal').textContent!=='—' && !!document.querySelector('#trendChart svg');
    settings.activeTab='events';settings.eventSource='antigravity';await loadEventPage();render();r.events=document.getElementById('eventCount').textContent!=='未知' && document.getElementById('eventList').textContent.includes('Antigravity');
    r.heliumRequest=document.getElementById('eventList').textContent.includes('Gemini 4 Helium');
    settings.activeTab='pricing';settings.pricingSource='antigravity';await loadPricingCatalog();render();r.pricing=document.getElementById('pricingNote').textContent.includes('官方 API 价格') && document.getElementById('pricingList').textContent.includes('$1.5');
    r.heliumPrice=bothGeminiModels('pricingList');
    settings.activeTab='levels';settings.quotaLevelPool=w.id;await loadQuotaTimeline();render();r.level=quotaTimeline.pool===w.id && !quotaTimeline.cycle.reference && document.getElementById('levelProviderSwitch').textContent.includes('Antigravity');
    settings.activeTab='overview';settings.compact=true;render();r.compact=document.body.scrollWidth<=innerWidth;
    settings.compact=false;await window.widget.toggleFullscreen(true);render();r.fullscreen=document.body.classList.contains('fullscreen') && document.body.scrollWidth<=innerWidth;await window.widget.toggleFullscreen(false);
    settings.orbMode=true;settings.orbDisplayMode='quota';settings.orbPool=w.id;render();r.orb=document.getElementById('orbPoolName').textContent.includes('Antigravity');
    const ring=document.getElementById('orbRing'), orbCapacity=document.getElementById('orbCapacity');
    const short=d.antigravity.quota.windows.find(window=>window.group===w.group && window.windowMinutes===300);
    settings.orbPool=short.id;render();
    r.pairedOrb=ring.classList.contains('dual-quota') &&
      document.getElementById('orbPercent').textContent==='97.00%' && orbCapacity.textContent==='5h 剩余 92.00%' &&
      getComputedStyle(ring).backgroundImage.includes('rgb(101, 108, 204)') &&
      getComputedStyle(ring).backgroundImage.includes('rgb(8, 126, 104)') &&
      getComputedStyle(ring).backgroundImage.includes('from 180deg');
    short.expired=true;render();r.expiredShort=ring.classList.contains('unknown-split') && orbCapacity.textContent==='5h 剩余 —';delete short.expired;
    settings.orbPool=d.antigravity.quota.windows.find(window=>window.group==='Gemini 4 Argon').id;render();
    r.singleWindowOrb=!ring.classList.contains('dual-quota') && document.getElementById('orbPoolName').textContent.includes('Argon');
    const devin=d.devin;
    d.devin={...devin,planName:'Free',quota:{windows:devin.quota.windows.map(window=>({...window,resetsAt:null}))}};
    settings.orbPool='devin-window-1440';render();
    r.freeWithoutResetHidden=!orbPools(d,'quota').some(pool=>pool.source==='devin') && !document.getElementById('orbPoolName').textContent.includes('Devin');
    d.devin={...devin,planName:'Free'};render();
    r.freeWithResetHidden=d.devin.quota.windows.every(window=>window.resetsAt>Date.now())
      && !orbPools(d,'quota').some(pool=>pool.source==='devin')
      && !document.getElementById('orbPoolName').textContent.includes('Devin')
      && !document.getElementById('orbResetList').textContent.includes('Devin');
    settings.orbDisplayMode='pool';render();r.freeWithResetPoolsHidden=!document.querySelector('[data-usage-pool^="devin-"]');
    d.devin=devin;render();r.paidPoolsVisible=document.querySelectorAll('[data-usage-pool^="devin-"]').length===2;
    const geminiPoolCard=()=>document.querySelector('[data-usage-pool="'+w.id+'"]');
    const periodValue=(period)=>geminiPoolCard().querySelector('[data-period="'+period+'"] strong').textContent;
    r.dualPool=document.querySelectorAll('[data-usage-pool^="antigravity-"]').length===3 &&
      geminiPoolCard().querySelectorAll('canvas').length===1 && periodValue('week')==='97%' && periodValue('short')==='92%' &&
      geminiPoolCard().querySelector('.usage-pool-layer-key').textContent==='当前可用待 5h 重置';
    short.expired=true;render();r.expiredPoolWindow=periodValue('week')==='97%' && periodValue('short')==='—';delete short.expired;
    settings.orbDisplayMode='quota';
    settings.orbPool='antigravity-model-'+'e'.repeat(24);render();r.retiredModelSelection=document.getElementById('orbPoolDetail').textContent.includes('旧逐模型额度已停用');settings.orbPool=w.id;
    const windows=d.antigravity.quota.windows;d.antigravity.quota.windows=[];render();r.unknownOrb=document.getElementById('orbPoolName').textContent==='Antigravity';d.antigravity.quota.windows=windows;
    settings.orbMode=false;settings.activeTab='receipt';render();
    document.getElementById('receiptSource').value='antigravity';document.getElementById('receiptSource').dispatchEvent(new Event('change'));
    for(let i=0;i<50 && document.getElementById('receiptSave').disabled;i++) await new Promise(resolve=>setTimeout(resolve,100));
    r.receipt=bothGeminiModels('receiptText') && document.getElementById('receiptText').textContent.includes('0.33') && !document.getElementById('receiptSave').disabled;
    window.widget.saveReceipt=async payload=>{window.syntheticReceiptPng=payload.image;return {path:'synthetic.png'};};
    document.getElementById('receiptSave').click();
    for(let i=0;i<30 && !window.syntheticReceiptPng;i++) await new Promise(resolve=>setTimeout(resolve,100));
    r.receiptPng=!!window.syntheticReceiptPng?.startsWith('data:image/png;base64,');
    settings.orbMode=false;settings.activeTab='overview';settings.compact=false;render();document.getElementById('antigravityPool').scrollIntoView({block:'center'});
    return r;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 250));
  const receiptPng = await win.webContents.executeJavaScript('window.syntheticReceiptPng || null');
  if (receiptPng) fs.writeFileSync(path.join(output, 'antigravity-receipt.png'), Buffer.from(receiptPng.split(',')[1], 'base64'));
  fs.writeFileSync(path.join(output, 'overview.png'), (await win.webContents.capturePage()).toPNG());
  const orbSize = windowMetrics({ orbMode: true, orbDisplayMode: 'quota' });
  win.setContentSize(orbSize.width, orbSize.height);
  await win.webContents.executeJavaScript(`settings.orbMode=true;settings.orbDisplayMode='quota';
    settings.orbPool=snapshot.data.antigravity.quota.windows[0].id;render();`);
  await new Promise(resolve => setTimeout(resolve, 500));
  fs.writeFileSync(path.join(output, 'quota-orb.png'), (await win.webContents.capturePage()).toPNG());
  const poolSize = windowMetrics({ orbMode: true, orbDisplayMode: 'pool' });
  win.setContentSize(poolSize.width, poolSize.height);
  checks.dualPoolColors = await win.webContents.executeJavaScript(`(async()=>{
    settings.orbDisplayMode='pool';settings.motionPreference='reduce';render();
    const card=document.querySelector('[data-usage-pool^="antigravity-"][data-short-pool]');
    card.scrollIntoView({block:'nearest',inline:'start'});
    await new Promise(requestAnimationFrame);
    drawLiquid(0);
    const canvas=card.querySelector('canvas'), ctx=canvas.getContext('2d');
    const pixel=(fraction)=>ctx.getImageData(Math.floor(canvas.width*0.5),Math.floor(canvas.height*fraction),1,1).data;
    const week=pixel(0.4), short=pixel(0.82);
    return document.body.classList.contains('orb-pool-layout') &&
      week[3]>0 && short[3]>0 && week[2]-week[1]>35 && short[1]-short[0]>50 && short[2]-short[1]<20;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 250));
  fs.writeFileSync(path.join(output, 'usage-pools.png'), (await win.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(output, "checks.json"), JSON.stringify({ checks, errors }, null, 2));
  console.log(JSON.stringify({ checks, errors }, null, 2));
  for (const [name, passed] of Object.entries(checks)) assert.equal(passed, true, name);
  assert.deepEqual(errors, []); win.destroy(); app.exit(0);
}).catch(error => { fs.mkdirSync(output,{recursive:true}); fs.writeFileSync(path.join(output,'failure.txt'),error.message); console.error(error.message); app.exit(1); });

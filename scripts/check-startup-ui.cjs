// Run against `npm run preview`; only synthetic browser data is used.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 620, height: 960, show: false,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  try {
    await win.loadURL(`http://127.0.0.1:${Number(process.env.PORT) || 4173}/?preview=1&tab=overview&subscription=x`);
    await new Promise(resolve => setTimeout(resolve, 250));
    const checks = await win.webContents.executeJavaScript(`(async () => {
      const original = structuredClone(snapshot.data), cached = structuredClone(original);
      cached.fetchedAt = Date.now() - 120000;
      window.previewSnapshot({ok:true,loading:false,refreshing:true,cached:true,phase:'cache',data:cached,fetchedAt:cached.fetchedAt});
      await new Promise(requestAnimationFrame);
      const checks = {
        visible: document.getElementById('bootstrapState').hidden,
        cacheStatus: document.getElementById('statusText').textContent.includes('本地缓存'),
        background: document.getElementById('statusText').textContent.includes('后台同步'),
        originalTime: document.getElementById('syncCountdown').textContent.includes('前'),
        overview: !!document.getElementById('cursorPool'),
      };
      settings.activeTab='models'; settings.modelView='list'; render();
      checks.modelsInteractive=!!document.querySelector('#modelList .md-row');
      settings.activeTab='overview'; render();
      window.previewSnapshot({ok:false,loading:false,data:cached,error:'合成离线测试',fetchedAt:cached.fetchedAt});
      await new Promise(requestAnimationFrame);
      checks.offlineRetainsData=document.getElementById('bootstrapState').hidden && !!document.getElementById('cursorPool');
      checks.offlineStatus=document.getElementById('statusText').textContent.includes('离线数据');
      window.previewSnapshot({ok:true,loading:false,refreshing:true,cached:true,data:cached,fetchedAt:cached.fetchedAt});
      await new Promise(requestAnimationFrame);
      return checks;
    })()`);
    const output = path.join(__dirname, '../out/startup-ui'); fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'cached-startup.png'), (await win.webContents.capturePage()).toPNG());
    const completed = await win.webContents.executeJavaScript(`(async () => {
      const data=structuredClone(snapshot.data);data.fetchedAt=Date.now();
      window.previewSnapshot({ok:true,loading:false,refreshing:false,data,fetchedAt:data.fetchedAt});
      await new Promise(requestAnimationFrame);
      return !document.getElementById('refreshBtn').disabled && !document.getElementById('statusText').textContent.includes('后台同步');
    })()`);
    checks.networkCompletes = completed;
    console.log(JSON.stringify({ checks, errors }));
    app.exit(Object.values(checks).every(Boolean) && !errors.length ? 0 : 1);
  } catch (error) { console.error(error.message); app.exit(1); }
});

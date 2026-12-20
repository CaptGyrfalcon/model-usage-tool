// Synthetic data only; no account files, history or production process access.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
app.setPath('userData', path.join(root, 'out/titlebar-ui-profile'));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const output = path.join(root, 'out/titlebar-ui');
  fs.mkdirSync(output, { recursive: true });
  const win = new BrowserWindow({ width: 456, height: 700, show: false,
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message); });
  await win.loadURL('http://127.0.0.1:4173/?preview=1');
  await win.webContents.executeJavaScript(`new Promise(resolve => {
    const check = () => snapshot.data ? resolve() : setTimeout(check, 20); check();
  })`);
  for (const [width, height, fullscreen, long] of [[456, 700, false, false], [1280, 800, true, false],
    [1920, 1080, true, false], [3840, 2160, true, false], [1280, 800, true, true]]) {
    win.setContentSize(width, height);
    const result = await win.webContents.executeJavaScript(`(async () => {
      settings.orbMode=false;settings.compact=false;settings.privacyMode=true;
      snapshot.data.devin.planName = ${JSON.stringify(long ? 'Devin Pro ' + 'Long subscription name '.repeat(10) : 'Pro')};
      await window.widget.toggleFullscreen(${fullscreen}); render();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const line=document.getElementById('planLine'), rect=line.getBoundingClientRect();
      const copy=document.querySelector('.brand-copy').getBoundingClientRect();
      const actions=document.querySelector('.window-actions').getBoundingClientRect();
      return {plans:line.textContent.includes('Devin Pro') && line.textContent.includes('Kimi Code（套餐未知）'),
        tooltip:line.title===line.textContent && !line.title.includes('@'),
        noOverflow:document.body.scrollWidth<=innerWidth,
        noClipping:line.scrollWidth<=line.clientWidth+1,
        fullWidth:Math.abs(rect.width-copy.width)<2,
        controls:copy.right<=actions.left && actions.right<=innerWidth,
        allText:line.scrollHeight<=line.clientHeight+1,
        wraps:getComputedStyle(line).whiteSpace==='normal', height:rect.height};
    })()`);
    for (const key of ['plans', 'tooltip', 'fullWidth', 'controls', 'allText', 'noOverflow']) assert.equal(result[key], true, `${width}/${long}: ${key}`);
    if (fullscreen) {
      assert.equal(result.noClipping, true, `${width}/${long}: clipped plans`);
      assert.equal(result.wraps, true);
    }
    if (long) assert.ok(result.height > 40, 'long plans wrap into multiple lines');
    fs.writeFileSync(path.join(output, `${width}${long ? '-long' : ''}.png`), (await win.webContents.capturePage()).toPNG());
    console.log(JSON.stringify({ width, fullscreen, long, ...result }));
  }
  assert.deepEqual(errors, []);
  win.destroy();app.exit(0);
}).catch(error => {console.error(error);app.exit(1);});

// Synthetic archive only. Verify the exact filesystem behavior of the shipped
// Electron main process and data-worker runtime without reading account files.
const { app } = require('electron');
const fs = require('original-fs'), path = require('node:path'), assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'out/zcode-runtime');
app.setPath('userData', path.join(output, 'profile'));
app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const file = path.join(output, 'fixture.asar'), body = Buffer.from(JSON.stringify({ version: '3.16.3' }));
  const header = Buffer.from(JSON.stringify({ files: { 'package.json': { offset: '0', size: body.length } } }));
  const prefix = Buffer.alloc(16); prefix.writeUInt32LE(header.length, 12); prefix.writeUInt32LE(header.length + 8, 4);
  fs.writeFileSync(file, Buffer.concat([prefix, header, body]));
  const helper = path.join(root, 'src/zcode-buckets.cjs');
  assert.equal(require(helper).desktopVersion({ ZCODE_APP_ASAR: file }), '3.16.3');
  const worker = new Worker(`const {parentPort}=require('node:worker_threads');parentPort.postMessage(require(${JSON.stringify(helper)}).desktopVersion({ZCODE_APP_ASAR:${JSON.stringify(file)}}));`, { eval: true });
  const version = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
  await worker.terminate(); assert.equal(version, '3.16.3');
  console.log('ZCode archive version detection passed in Electron main and data worker.');
  app.exit(0);
}).catch(error => { console.error(error.message); app.exit(1); });

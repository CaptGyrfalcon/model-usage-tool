const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { ParameterObserver, createFrameReader } = require('./cursor-local-parameters.cjs');

if (!parentPort) throw new Error('Cursor 参数线程须由 Worker 启动');
// The data worker completes schema migration before starting this connection.
// This thread only writes parameter evidence, never usage, billing or prices.
const db = new DatabaseSync(workerData.historyPath);
db.exec('PRAGMA busy_timeout=100');
const frames = createFrameReader(workerData.statePath);
const observer = new ParameterObserver({ db }, { reader: frames.read });
process.once('exit', () => { frames.close(); db.close(); });
const health = new BigInt64Array(workerData.health);
let previous = null;
function sample() {
  const now = Date.now();
  if (previous != null) {
    const gap = now - previous;
    Atomics.store(health, 2, BigInt(Math.max(Number(Atomics.load(health, 2)), gap)));
    if (gap > 2000) Atomics.add(health, 4, 1n);
  }
  previous = now;
  let ok = false;
  try { ok = observer.tick(); } catch { observer.reset(); }
  Atomics.store(health, 0, ok ? 1n : 0n);
  if (ok) Atomics.store(health, 1, BigInt(observer.lastAt));
  else Atomics.add(health, 3, 1n);
}
sample();
setInterval(sample, 500);

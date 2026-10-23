const path = require('node:path');
const { Worker } = require('node:worker_threads');

function startParameterSampler({ historyPath, statePath } = {}) {
  const health = new SharedArrayBuffer(5 * BigInt64Array.BYTES_PER_ELEMENT);
  const values = new BigInt64Array(health);
  const worker = new Worker(path.join(__dirname, 'cursor-parameter-worker.cjs'), {
    workerData: { historyPath, statePath, health },
  });
  const inactive = () => Atomics.store(values, 0, 0n);
  worker.on('error', inactive);
  worker.on('exit', inactive);
  return {
    worker,
    status: () => ({
      active: Atomics.load(values, 0) === 1n,
      lastSampleAt: Number(Atomics.load(values, 1)) || null,
      maxGapMs: Number(Atomics.load(values, 2)),
      failures: Number(Atomics.load(values, 3)),
      gaps: Number(Atomics.load(values, 4)),
      independentThread: true,
    }),
  };
}
module.exports = { startParameterSampler };

const { parentPort } = require("node:worker_threads");
if (process.env.WIDGET_CPU_PROFILE_DIR) require('../scripts/worker-cpu-profile.cjs');
const { APP_DIR, currentCursorAccountKey, fetchSnapshot, getModelUsage, getTrendUsage, getQuotaTimeline, queryUsageEvents, getPricingCatalog } = require("./lib.cjs");
const path = require('node:path');
const { SnapshotCache, accountContext } = require('./snapshot-cache.cjs');
const { localFirstRefresh } = require('./local-first-refresh.cjs');
const snapshotCache = new SnapshotCache(path.join(APP_DIR, 'last-snapshot.json'));
let bootstrapRead = false;
let verificationPolling = false;
let lastContext;
const { getHistory } = require("./history.cjs");
const { exportUsageEvents } = require("./event-export.cjs");
const { getVerification } = require("./codex-verification.cjs");
const { startParameterSampler } = require('./cursor-parameter-sampler.cjs');

if (!parentPort) throw new Error("data-worker 必须由 worker_threads 启动");
// Sampling remains active even when the UI is hidden or its normal refresh is slow.
setInterval(() => { if (verificationPolling) getVerification().tick().catch(() => {}); }, 1000).unref();
// Synchronous history scans can occupy this worker for many seconds. Sampling
// uses its own thread and SQLite connection so those scans cannot lose a turn.
let cursorParameters;
function ensureParameterSampler() {
  return cursorParameters ||= startParameterSampler({ historyPath: getHistory().dbPath });
}

parentPort.on("message", async ({ id, task, payload } = {}) => {
  if (!task) return; // Native Kimi renewal replies are handled by its broker.
  try {
    let data;
    if (task === "verification") {
      const v=getVerification();
      if(payload?.action === "start") data=await v.start();
      else if(payload?.action === "stop") data=await v.stop();
      else if(payload?.action === "sample") data=await v.sample();
      else if(payload?.action === "export") {
        require("node:fs").writeFileSync(payload.filePath,JSON.stringify(v.export(getHistory()),null,2));
        data={filePath:payload.filePath};
      } else data=v.status();
    } else if (task === "fetch-snapshot") {
      data = await localFirstRefresh({
        context: () => accountContext(currentCursorAccountKey()),
        load: context => {
          if (lastContext !== undefined && lastContext !== context) parentPort.postMessage({ id, progress: true, data: null, phase: 'account-change' });
          lastContext = context;
          if (bootstrapRead) return null;
          bootstrapRead = true;
          return snapshotCache.load(context);
        },
        local: () => {
          ensureParameterSampler();
          return fetchSnapshot({ ...payload, network: false });
        },
        remote: () => {
          verificationPolling = true;
          return fetchSnapshot({ ...payload, network: true });
        },
        publish: (data, phase) => parentPort.postMessage({ id, progress: true, data, phase }),
        invalidate: () => parentPort.postMessage({ id, progress: true, data: null, phase: 'account-change' }),
        save: (data, context) => snapshotCache.save(data, context),
        retryOnAccountChange: 1,
      });
    } else if (task === "get-receipt") {
      data = require("./receipt.cjs").getReceipt(getHistory(), payload);
    } else if (task === "get-model-usage") {
      data = getModelUsage(payload?.range);
    } else if (task === "get-trend-usage") {
      data = getTrendUsage(payload);
    } else if (task === "get-quota-timeline") {
      data = getQuotaTimeline(payload || {});
    } else if (task === "query-usage-events") {
      data = queryUsageEvents(payload || {});
    } else if (task === "get-pricing-catalog") {
      data = getPricingCatalog(payload || {});
    } else if (task === "export-usage-events") {
      data = exportUsageEvents(getHistory(), payload);
    } else if (task === "health") {
      data = { ready: true, cursorParameterSampling: ensureParameterSampler().status() };
    } else {
      throw new Error(`未知后台任务：${task || "(空)"}`);
    }
    parentPort.postMessage({ id, ok: true, data });
  } catch (error) {
    parentPort.postMessage({
      id,
      ok: false,
      error: error?.message || String(error),
      stack: error?.stack || null,
    });
  }
});

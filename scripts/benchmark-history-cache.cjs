// Synthetic data only. Run with --expose-gc; optionally compare another src tree.
// node --expose-gc scripts/benchmark-history-cache.cjs <scenario> [source-directory]
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const source = path.resolve(process.argv[3] || path.join(__dirname, '../src'));
const scenario = process.argv[2] || 'invalidation';
const { UsageHistory } = require(path.join(source, 'history.cjs'));
class FixtureHistory extends UsageHistory { migrateLegacyHistory() {} }
if (!global.gc) throw new Error('Run with --expose-gc');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'widget-cache-benchmark-'));
let history, writer;
const memory = () => { global.gc(); return process.memoryUsage(); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const cpuMs = used => (used.user + used.system) / 1000;
const populate = count => {
  const started = process.cpuUsage();
  history.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<${count})
    INSERT INTO usage_events(source,event_key,timestamp,model,input_tokens,pricing_status,equivalent_cost_cents)
    SELECT 'codex','synthetic:'||x,x*60000,'synthetic-model',100,'synthetic',0.1 FROM n`);
  return cpuMs(process.cpuUsage(started));
};
try {
  history = new FixtureHistory(path.join(dir, 'synthetic.sqlite'));
  let decodedReads = 0, decodedRows = 0;
  const read = history.readEvents.bind(history);
  history.readEvents = (...args) => { const rows = read(...args); decodedReads++; decodedRows += rows.length; return rows; };
  let run;
  let importCpuMs = 0;
  if (scenario === 'dashboard') {
    // Inject the synthetic history before lib captures getHistory. Exercise the
    // same public entry point on both revisions without opening a user profile.
    require(path.join(source, 'history.cjs')).getHistory = () => history;
    const { getModelUsage } = require(path.join(source, 'lib.cjs'));
    const now = Date.UTC(2026, 11, 12, 6), started = process.cpuUsage();
    history.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<199500)
      INSERT INTO usage_events(source,event_key,timestamp,model,input_tokens,output_tokens,fast,api_price)
      SELECT CASE WHEN x%5=0 THEN 'cursor' ELSE 'codex' END, 'synthetic:'||x,
        ${now}-(199500-x)*34560, 'synthetic-'||(x%4), x%1000, 20, x%3=0,
        CASE WHEN x%23=0 THEN '{}' ELSE '{"equivalentCostCents":0.125,"inputCostCents":0.125}' END FROM n`);
    importCpuMs = cpuMs(process.cpuUsage(started));
    run = () => {
      const refresh = () => {
        history.getApiEvents({ start: now - 30 * 86400000, end: now + 60000 });
        return [getModelUsage('all', now), history.dailyTokenTotals(now - 365 * 86400000, now + 60000, { api: true })];
      };
      const cold = performance.now();
      refresh();
      const coldMs = performance.now() - cold, warm = performance.now();
      for (let i = 0; i < 3; i++) refresh();
      const warmMs = (performance.now() - warm) / 3, changing = performance.now();
      let result;
      for (let i = 1; i <= 3; i++) {
        history.db.prepare("INSERT INTO usage_events(source,event_key,timestamp,model,api_price) VALUES ('codex',?,?, 'synthetic-0','{}')")
          .run('append:' + i, now + i);
        result = refresh();
      }
      return { coldMs, warmMs, appendMs: (performance.now() - changing) / 3, hash: digest(result) };
    };
  } else if (scenario === 'range') {
    importCpuMs = populate(100000);
    run = () => {
      const options = { start: 5999400000, end: Number.MAX_SAFE_INTEGER, copy: false };
      const one = history.getEvents({ ...options, sources: 'codex' });
      const all = history.getEvents(options);
      for (let i = 0; i < 100; i++) history.getEvents({ ...options, sources: 'codex' });
      return { hash: digest(all), count: all.length, matches: digest(one) === digest(all) };
    };
  } else if (scenario === 'invalidation' || scenario === 'corrections') {
    importCpuMs = populate(10000);
    writer = new DatabaseSync(history.dbPath);
    const { buildModelBreakdowns } = require(path.join(source, 'lib.cjs'));
    run = () => {
      let result = buildModelBreakdowns(history.getEvents({ copy: false }));
      const interval = writer.prepare(`INSERT INTO cursor_local_call_intervals VALUES ('synthetic','call','turn',1,?)
        ON CONFLICT(account_key,call_key,start_timestamp) DO UPDATE SET end_timestamp=excluded.end_timestamp`);
      const update = history.db.prepare("UPDATE usage_events SET input_tokens=? WHERE event_key='synthetic:10000'");
      for (let i = 0; i < 32; i++) {
        if (scenario === 'corrections') update.run(101 + i);
        else interval.run(i + 2);
        result = buildModelBreakdowns(history.getEvents({ copy: false }));
      }
      return { hash: digest(result), total: result.coarse[0].total };
    };
  } else if (scenario === 'large-range') {
    importCpuMs = populate(60000);
    run = () => {
      let result;
      for (let i = 0; i < 4; i++) result = history.getEvents({ copy: false });
      return { count: result.length, hash: digest(result) };
    };
  } else if (scenario === 'checkpoint') {
    const { CodexUsageScanner } = require(path.join(source, 'codex.cjs'));
    const checkpoints = require(path.join(source, 'scan-checkpoint.cjs'));
    const scanner = new CodexUsageScanner(dir);
    const now = 1800000000000;
    for (let i = 0; i < 30000; i++) scanner.collectSessionSnapshot({ timestamp: now - i * 1000,
      sessionId: 'synthetic-session', recordKey: 'synthetic:' + i, recordFingerprint: 'f'.repeat(64) + i,
      origin: 'session', originPath: 'synthetic-path', windows: [{ slot: 'primary', windowMinutes: 10080,
        resetsAt: now + 604800000, usedPercent: 10 }] });
    let saved, serializations = 0;
    const store = { loadCache: () => null, saveCache: (_key, value) => { saved = JSON.stringify(value); },
      saveCacheSerialized: (_key, json) => { saved = json; } };
    const checkpoint = scanner.checkpoint.bind(scanner);
    scanner.checkpoint = () => { serializations++; return checkpoint(); };
    run = () => {
      checkpoints.restore(scanner, store, 'codex', dir);
      const first = performance.now(); checkpoints.commit(scanner, store, 'codex', dir);
      const firstCommitMs = performance.now() - first, warm = performance.now();
      for (let i = 0; i < 20; i++) checkpoints.commit(scanner, store, 'codex', dir);
      // Include final digest in both versions, exclude it from the warm timing.
      const unchangedCommitMs = (performance.now() - warm) / 20;
      return { bytes: Buffer.byteLength(saved), hash: digest(JSON.parse(saved).state), serializations, firstCommitMs, unchangedCommitMs };
    };
  } else throw new Error('Unknown synthetic benchmark scenario');
  const before = memory(), cpu = process.cpuUsage(), start = performance.now();
  const result = run();
  const used = process.cpuUsage(cpu), wallMs = performance.now() - start, after = memory();
  console.log(JSON.stringify({ scenario, node: process.versions.node, electron: process.versions.electron || null,
    wallMs, cpuMs: cpuMs(used), importCpuMs, decodedReads, decodedRows,
    heapDeltaMiB: (after.heapUsed - before.heapUsed) / 1048576,
    arrayBufferDeltaMiB: (after.arrayBuffers - before.arrayBuffers) / 1048576,
    rssDeltaMiB: (after.rss - before.rss) / 1048576, result }));
} finally {
  writer?.close(); history?.close();
  if (path.dirname(path.resolve(dir)) !== path.resolve(os.tmpdir()) || !path.basename(dir).startsWith('widget-cache-benchmark-')) throw new Error('Unsafe cleanup');
  fs.rmSync(dir, { recursive: true, force: true });
}

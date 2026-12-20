const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { UsageHistory, HISTORY_DB_PATH } = require("../src/history.cjs");

const history = new UsageHistory(HISTORY_DB_PATH);
history.db.exec("PRAGMA busy_timeout = 60000");
const backup = path.join(path.dirname(HISTORY_DB_PATH), `usage-history.pre-quota-quiet-${Date.now()}.sqlite`);
const beforeEvents = Number(history.db.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n);
const beforeObservations = Number(history.db.prepare("SELECT COUNT(*) AS n FROM codex_quota_observations").get().n);
history.db.exec(`VACUUM INTO '${backup.replaceAll("\\", "/").replaceAll("'", "''")}'`);

const backupDb = new DatabaseSync(backup, { readOnly: true });
const backupObservations = Number(backupDb.prepare("SELECT COUNT(*) AS n FROM codex_quota_observations").get().n);
const backupEvents = Number(backupDb.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n);
backupDb.close();
if (backupObservations !== beforeObservations || backupEvents !== beforeEvents) {
  throw new Error("备份与当前库的水位或请求行数不一致，已停止筛选");
}

const result = history.compactQuotaSamples();
if (result.events !== beforeEvents) throw new Error("筛选改动了请求记录，已停止");
history.close();

const sourceCounts = Object.fromEntries(Object.keys({ ...result.samplesBySource.before, ...result.samplesBySource.after }).map((source) => [source, {
  before: result.samplesBySource.before[source] || 0,
  after: result.samplesBySource.after[source] || 0,
}]));
console.log(JSON.stringify({
  backup: path.basename(backup),
  events: result.events,
  observations: result.observations,
  samples: result.samples,
  samplesBySource: sourceCounts,
}, null, 2));

// Explicit, bounded repair only; never run automatically at application startup.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync, backup } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { UsageHistory, HISTORY_DB_PATH } = require('../src/history.cjs');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map(a => a.split('=')));
  const start = Date.parse(args['--start']), end = Date.parse(args['--end']);
  const expected = Number(args['--count']), expectedTokens = Number(args['--tokens']);
  if (!(end > start) || !Number.isSafeInteger(expected) || expected < 1 || !Number.isSafeInteger(expectedTokens)) {
    throw new Error('必须指定确认的起止时间、请求数和 Token 总量');
  }
  const reader = new DatabaseSync(HISTORY_DB_PATH, { readOnly: true });
  const dir = path.join(path.dirname(HISTORY_DB_PATH), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const backupPath = path.join(dir, `usage-history-before-cursor-fast-${Date.now()}.sqlite`);
  try { await backup(reader, backupPath); } finally { reader.close(); }
  const account = require('../src/lib.cjs').currentCursorAccountKey();
  if (!account) throw new Error('当前 Cursor 身份不可用');
  const h = new UsageHistory(HISTORY_DB_PATH);
  try {
    const selected = h.getEvents({ sources: 'cursor', start, end }).filter(e => e.accountKey === account
      && e.eventKey.startsWith('cursor:v3:') && e.model === 'grok-4.7');
    const tokens = selected.reduce((n,e)=>n+e.input+e.output+e.cacheRead+e.cacheWrite,0);
    if (selected.length !== expected || tokens !== expectedTokens) throw new Error('确认范围与预期不符，未修改请求');
    const ids = new Set(selected.map(e=>e.eventKey));
    const rows = () => h.db.prepare('SELECT * FROM usage_events ORDER BY source,event_key').all();
    const before = rows();
    const quotaBefore = digest(h.db.prepare('SELECT * FROM quota_samples ORDER BY source,pool,bucket').all());
    const changed = h.applyCursorTierEvidence(account, selected.map(e=>({eventKey:e.eventKey,
      evidence:{fast:true,fastKnown:true,tierSource:'user-confirmed'}})));
    const after = rows();
    const changedFields = new Set(['fast','tier_source','input_cost_cents','cache_read_cost_cents','cache_write_cost_cents',
      'cache_cost_cents','output_cost_cents','equivalent_cost_cents','equivalent_cost_low_cents','equivalent_cost_high_cents','pricing_status']);
    const preserved = after.length === before.length && after.every((row,i)=>Object.keys(row).every(k=>
      (row.source==='cursor' && ids.has(row.event_key) && changedFields.has(k)) || row[k] === before[i][k]));
    const quotaUnchanged = quotaBefore === digest(h.db.prepare('SELECT * FROM quota_samples ORDER BY source,pool,bucket').all());
    if (!preserved || !quotaUnchanged) throw new Error('历史不变性核验失败，请使用本次备份检查');
    h.saveCache('cursor-fast-user-confirmation-v1', {at:Date.now(),eventKeys:[...ids],accountKey:account,backupPath});
    const repaired = selected.map(e=>h.getEvent('cursor',e.eventKey));
    if (!repaired.every(e=>e.fastKnown && e.fast)) throw new Error('指定请求未全部确认为 Fast');
    console.log(JSON.stringify({backupPath,selected:repaired.length,changed,tokens,
      equivalentUsd:repaired.reduce((n,e)=>n+e.equivalentCostCents,0)/100,
      otherHistoryAndActualBillingPreserved:preserved,quotaUnchanged}));
  } finally { h.close(); }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});

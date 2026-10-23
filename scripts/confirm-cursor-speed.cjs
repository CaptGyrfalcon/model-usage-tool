// Human-authorized, bounded speed repair. Never invoked by startup or sampling.
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync,backup}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {UsageHistory,HISTORY_DB_PATH}=require('../src/history.cjs');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
async function main(){
 const args=Object.fromEntries(process.argv.slice(2).map(a=>a.split('=')));
 const start=Date.parse(args['--start']),end=Date.parse(args['--end']),count=Number(args['--count']),tokens=Number(args['--tokens']);
 const speed=args['--speed'];
 if(!(end>start)||!Number.isSafeInteger(count)||count<1||!Number.isSafeInteger(tokens)||!['fast','standard'].includes(speed))
   throw Error('必须指定速度、确认的起止时间、请求数和 Token 总量');
 const reader=new DatabaseSync(HISTORY_DB_PATH,{readOnly:true});
 const directory=path.join(path.dirname(HISTORY_DB_PATH),'backups');fs.mkdirSync(directory,{recursive:true});
 const backupPath=path.join(directory,`usage-history-before-cursor-speed-${Date.now()}.sqlite`);
 try{await backup(reader,backupPath)}finally{reader.close()}
 const account=require('../src/lib.cjs').currentCursorAccountKey();if(!account)throw Error('当前 Cursor 身份不可用');
 const h=new UsageHistory(HISTORY_DB_PATH);
 try{
  const selected=h.getEvents({sources:'cursor',start,end}).filter(e=>e.accountKey===account&&e.eventKey.startsWith('cursor:v3:'));
  if(selected.length!==count||selected.reduce((n,e)=>n+e.input+e.output+e.cacheRead+e.cacheWrite,0)!==tokens)
    throw Error('确认范围与预期不符，未修改请求');
  const fast=speed==='fast';if(selected.some(e=>e.fastKnown&&e.fast!==fast))throw Error('指定记录已有相反速度证据，未修改请求');
  const target=new Set(selected.map(e=>e.eventKey));
  const rows=()=>h.db.prepare('SELECT * FROM usage_events ORDER BY source,event_key').all();
  const before=rows();const quotaBefore=digest(h.db.prepare('SELECT * FROM quota_samples ORDER BY source,pool,bucket').all());
  const changed=h.applyCursorTierEvidence(account,selected.map(e=>({eventKey:e.eventKey,evidence:{fast,fastKnown:true,tierSource:'user-confirmed'}})));
  const fields=new Set(['fast','tier_source','input_cost_cents','cache_read_cost_cents','cache_write_cost_cents','cache_cost_cents',
    'output_cost_cents','equivalent_cost_cents','equivalent_cost_low_cents','equivalent_cost_high_cents','pricing_status']);
  const after=rows();const preserved=after.length===before.length&&after.every((r,i)=>Object.keys(r).every(k=>
    (r.source==='cursor'&&target.has(r.event_key)&&fields.has(k))||r[k]===before[i][k]));
  const quotaUnchanged=quotaBefore===digest(h.db.prepare('SELECT * FROM quota_samples ORDER BY source,pool,bucket').all());
  if(!preserved||!quotaUnchanged)throw Error('历史不变性核验失败，请使用本次备份检查');
  h.saveCache(`cursor-speed-confirmation:${digest([account,start,end,speed])}`,{at:Date.now(),eventKeys:[...target],accountKey:account,speed,backupPath});
  console.log({backupPath,selected:selected.length,changed,speed,
    otherHistoryAndBillingPreserved:preserved,quotaUnchanged,
    monetaryValuesUnchanged:after.every((r,i)=>Object.keys(r).filter(k=>/cost|cents|billing|pricing_snapshot/.test(k)).every(k=>r[k]===before[i][k]))});
 }finally{h.close()}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { UsageHistory } = require('../src/history.cjs');
const { builtInSnapshot, priceEvent } = require('../src/pricing.cjs');
const { ParameterObserver, selection, readFrame, createFrameReader, evidenceForEvent, enrichEvent } = require('../src/cursor-local-parameters.cjs');
const config = (fast='true',model='grok-4.7') => ({selectedModels:[{modelId:model,parameters:[
  {id:'fast',value:fast},{id:'reasoning_effort',value:'high'},{id:'context',value:'256k'}]}]});
function setup(t) {
  const h = new UsageHistory(':memory:'); t.after(()=>h.close());
  let now=100000, account='synthetic-account-a', composers=[], broken=false;
  const observer = new ParameterObserver(h,{clock:()=>now,reader:()=>{
    if(broken)throw Error('synthetic secret must not escape'); return {account,composers};}});
  return {h,observer,tick:(at,rows=composers,acct=account)=>{now=at;composers=rows;account=acct;return observer.tick();},
    fail:()=>{broken=true;return observer.tick();},recover:()=>{broken=false;}};
}
const human = (at,requestKey='turn-a') => ({key:requestKey,requestKey,type:1,at,model:'grok-4.7'});
const ai = (at,key='call-a') => ({key,type:2,at});
const composer = (bubbles=[],fast='true',id='composer-a') => ({composer:id,parameters:selection(config(fast)),bubbles});
const event = (at=100420,accountKey='synthetic-account-a') => ({source:'cursor',eventKey:'cursor:v3:synthetic-event',
  accountKey,timestamp:at,model:'grok-4.7',fastKnown:false,input:1000000,output:100,cacheRead:200000,cacheWrite:0,count:1,
  costCents:0,billingCurrency:'USD',billingAmount:'0.0000000000',billingKind:'official'});

test('explicit parameter parsing handles Fast, normal, aliases and contradictory/unknown values',()=>{
  assert.deepEqual(selection(config()),{model:'grok-4.7',fast:true,effort:'high',context:'256k'});
  assert.equal(selection(config('false')).fast,false);
  const speed=config();speed.selectedModels[0].parameters[0]={id:'speed',value:'default'};
  assert.equal(selection(speed).fast,false);
  speed.selectedModels[0].parameters.push({id:'fast',value:'true'});assert.equal(selection(speed),null);
  assert.equal(selection(config('maybe')),null);assert.equal(selection({modelName:'grok-4.7-fast'}),null);
  assert.equal(selection({selectedModels:[...config().selectedModels,...config().selectedModels]}),null);
});

test('request snapshots persist Fast/normal and stay immutable after conversation settings change',t=>{
  const {h,tick}=setup(t);tick(100000,[composer()]);
  tick(100500,[composer([human(100250),ai(100400)])]);
  assert.equal(evidenceForEvent(h,event()).fast,true);
  tick(101000,[composer([human(100250),ai(100400)],'false')]);
  tick(102000,[composer([human(100250),ai(100400)],'false')]);
  tick(102500,[composer([human(100250),ai(100400),human(102250,'turn-b'),ai(102400,'call-b')],'false')]);
  assert.equal(evidenceForEvent(h,event()).fast,true);
  assert.equal(evidenceForEvent(h,event(102410)).fast,false);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM cursor_local_turns').get().n,2);
  assert.equal(evidenceForEvent(h,event(102410,'synthetic-account-b')),null);
});

test('startup, gaps, failed reads, parameter changes during submission and account changes do not backfill',t=>{
  const {h,tick,fail,recover}=setup(t);
  tick(100000,[composer([human(99000),ai(99100)])]);assert.equal(evidenceForEvent(h,event(99110)),null);
  tick(103000,[composer([human(102000,'missed'),ai(102100,'missed-call')])]);
  assert.equal(evidenceForEvent(h,event(102110)),null);
  tick(103500,[composer([human(103250,'racing'),ai(103400,'race')],'false')]);
  assert.equal(evidenceForEvent(h,event(103410)),null);
  fail();recover();tick(104000,[composer([human(103750,'failed'),ai(103800,'failed-call')],'false')]);
  assert.equal(evidenceForEvent(h,event(103810)),null);
  tick(104500,[composer([human(104250,'switched'),ai(104400,'switch-call')],'false')],'synthetic-account-b');
  assert.equal(evidenceForEvent(h,event(104410,'synthetic-account-b')),null);
});

test('delayed SQLite request writes use the observed timeline, concurrent conversations remain unknown',t=>{
  const {h,tick}=setup(t);tick(100000,[composer()]);
  for(let at=100500;at<105000;at+=500)tick(at,[composer()]);
  tick(105000,[composer([human(100250),ai(100400)])]);
  assert.equal(evidenceForEvent(h,event()).fast,true);
  tick(105500,[composer([human(100250),ai(100400)]),composer([],'true','composer-b')]);
  tick(106000,[composer([human(100250),ai(100400),human(105750,'concurrent-a'),ai(105900,'ca')]),
    composer([human(105750,'concurrent-b'),ai(105900,'cb')],'true','composer-b')]);
  assert.equal(evidenceForEvent(h,event(105910)),null);
  assert.equal(evidenceForEvent(h,{...event(),model:'other-model'}),null);
  assert.equal(evidenceForEvent(h,{...event(),eventKey:'cursor:v2:legacy'}),null);
});

test('new conversations bind their first submission to continuously observed matching global parameters',t=>{
  const h = new UsageHistory(':memory:');t.after(()=>h.close());
  let now=100000, frame={account:'synthetic-account-a',globalParameters:selection(config()),composers:[]};
  const observer=new ParameterObserver(h,{clock:()=>now,reader:()=>frame});observer.tick();
  now=100500;frame.composers=[{...composer([human(100250),ai(100400)]),createdAt:100200}];observer.tick();
  assert.equal(evidenceForEvent(h,event()).fast,true);
  // A dormant older composer has no matching per-conversation baseline, even
  // if its last settings happen to agree with the current global selection.
  now=101000;frame.composers.push({...composer([human(100750,'old'),ai(100900,'old-call')],'true','old-composer'),createdAt:90000});observer.tick();
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM cursor_local_turns WHERE turn_key='old'").get().n,0);
  now=101500;frame.globalParameters=selection(config('false'));
  frame.composers.push({...composer([human(101250,'changed'),ai(101400,'changed-call')],'false','new-composer'),createdAt:101200});observer.tick();
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM cursor_local_turns WHERE turn_key='changed'").get().n,0);
  for(now=102000;now<104000;now+=500)observer.tick();
  frame.composers.push({...composer([human(101750,'late-first'),ai(101900,'late-call')],'false','late-new'),createdAt:101700});
  observer.tick();
  assert.equal(h.db.prepare("SELECT COUNT(*) n FROM cursor_local_turns WHERE turn_key='late-first'").get().n,0);
});

test('a final streaming reply matches a bill 13.078 seconds after its bubble start, then stops at completion',t=>{
  const {h,tick}=setup(t);
  const reply=[human(100250),ai(100400)];
  const active=()=>({...composer(reply,'false'),status:'generating',generationKey:'turn-a'});
  tick(100000,[composer([],'false')]);
  for(let at=100500;at<=114000;at+=500)tick(at,[active()]);
  const delayed=event(113478);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM cursor_local_calls WHERE timestamp BETWEEN ? AND ?')
    .get(delayed.timestamp-1000,delayed.timestamp+1000).n,0);
  const evidence=evidenceForEvent(h,delayed);assert.equal(evidence.fast,false);
  assert.equal(evidence.tierSource,'local-request-observed');assert.equal(evidence.effort,'high');
  tick(114500,[{...active(),status:'completed'}]);
  assert.equal(evidenceForEvent(h,event(114200)).fast,false);
  tick(115000,[{...active(),status:'completed'}]);
  assert.equal(evidenceForEvent(h,event(114800)),null);
  const restarted=new ParameterObserver(h,{clock:()=>116000,reader:()=>({account:'synthetic-account-a',composers:[{...active(),status:'completed'}]})});
  restarted.tick();assert.equal(evidenceForEvent(h,event(116000)),null);
});

test('stream observation gaps and failures leave holes instead of extending a past response across them',t=>{
  const {h,tick,fail,recover}=setup(t);
  const active={...composer([human(100250),ai(100400)],'false'),status:'generating',generationKey:'turn-a'};
  tick(100000,[composer([],'false')]);
  for(let at=100500;at<=102000;at+=500)tick(at,[active]);
  tick(105000,[active]);tick(105500,[active]);
  assert.equal(evidenceForEvent(h,event(103500)),null);
  assert.equal(evidenceForEvent(h,event(105200)).fast,false);
  fail();recover();tick(106000,[active]);tick(106500,[active]);
  assert.equal(evidenceForEvent(h,event(105750)),null);
  assert.equal(evidenceForEvent(h,event(106200)).fast,false);
  const before=h.db.prepare('SELECT COUNT(*) n FROM cursor_local_call_intervals').get().n;
  tick(107000,[active],'synthetic-account-b');
  assert.equal(evidenceForEvent(h,event(107000,'synthetic-account-b')),null);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM cursor_local_call_intervals').get().n,before);
});

test('changing Fast during a stream keeps its immutable submitted tier; a new submission gets the new tier',t=>{
  const {h,tick}=setup(t);
  const first=[human(100250),ai(100400)], active=(bubbles,fast,key)=>({...composer(bubbles,fast),status:'generating',generationKey:key});
  tick(100000,[composer([],'false')]);tick(100500,[active(first,'false','turn-a')]);
  for(let at=101000;at<=105000;at+=500)tick(at,[active(first,'true','turn-a')]);
  assert.equal(evidenceForEvent(h,event(104200)).fast,false);
  const next=[...first,human(105250,'turn-b'),ai(105400,'call-b')];
  tick(105500,[active(next,'true','turn-b')]);
  for(let at=106000;at<=108000;at+=500)tick(at,[active(next,'true','turn-b')]);
  assert.equal(evidenceForEvent(h,event(107200)).fast,true);
  assert.equal(evidenceForEvent(h,event(104200)).fast,false);
  assert.equal(evidenceForEvent(h,event(107200,'another-account')),null);
  assert.equal(evidenceForEvent(h,{...event(107200),model:'another-model'}),null);
});

test('concurrent streams and generation identity mismatches cannot be disambiguated by a wider time interval',t=>{
  const {h,tick}=setup(t);
  const a={...composer([human(100250),ai(100400)],'false'),status:'generating',generationKey:'turn-a'};
  const b={...composer([human(100250,'turn-b'),ai(100400,'call-b')],'true','composer-b'),status:'generating',generationKey:'turn-b'};
  tick(100000,[composer([],'false'),composer([],'true','composer-b')]);
  for(let at=100500;at<=105000;at+=500)tick(at,[a,b]);
  assert.equal(evidenceForEvent(h,event(104200)),null);
  const frame={...a,generationKey:'unrelated-generation'};
  tick(105500,[frame]);tick(106000,[frame]);
  assert.equal(evidenceForEvent(h,event(105800)),null);
});

test('tool execution and thinking bubbles do not create response intervals; explicit response end metadata is supported',t=>{
  const {h,tick}=setup(t);
  tick(100000,[composer([],'false')]);
  const tools=[human(100250),{...ai(100400),isTool:true,completedAt:104000}];
  tick(100500,[{...composer(tools,'false'),status:'generating',generationKey:'turn-a'}]);
  tick(101000,[{...composer(tools,'false'),status:'generating',generationKey:'turn-a'}]);
  assert.equal(h.db.prepare('SELECT COUNT(*) n FROM cursor_local_call_intervals').get().n,0);
  const thoughts=[human(100250),{...ai(100400),isThinking:true,completedAt:104000}];
  tick(104500,[{...composer(thoughts,'false'),status:'completed',generationKey:'turn-a'}]);
  assert.equal(evidenceForEvent(h,event(103000)),null);
  const response=[human(100250),{...ai(100400),completedAt:104000}];
  tick(105000,[{...composer(response,'true'),status:'completed',generationKey:'turn-a'}]);
  assert.equal(evidenceForEvent(h,event(103000)).fast,false);
});

test('exact response completion stops and bounds stream intervals even if generation status is stale',t=>{
  const {h,tick}=setup(t);
  const frame=(complete)=>({...composer([human(100250),{...ai(100400),completedAt:complete}],'false'),status:'generating',generationKey:'turn-a'});
  tick(100000,[composer([],'false')]);
  for(let at=100500;at<=104000;at+=500)tick(at,[frame(null)]);
  tick(104500,[frame(103800)]);tick(105000,[frame(103800)]);
  assert.equal(evidenceForEvent(h,event(103500)).fast,false);
  assert.equal(evidenceForEvent(h,event(103900)),null);
  assert.equal(evidenceForEvent(h,event(104800)),null);
});

test('bounded tier repair uses locked prices, preserves old accounts, actual bills and quota, and survives repeated import',t=>{
  const {h,tick}=setup(t);
  const snapshot=h.pricingSnapshot(h.savePricingSnapshot(builtInSnapshot(1)));
  const original=event();const old={...original,eventKey:'cursor:v2:old',accountKey:'old-account'};
  const other={...original,eventKey:'cursor:v3:other',accountKey:'other-account'};
  h.upsertEvents([original,old,other].map(e=>({...e,...priceEvent(e,snapshot)})));
  h.saveQuotaSample({source:'cursor',pool:'cursor-weekly:synthetic-account-a',timestamp:1,usedPercent:0.7});
  const before=h.getEvent('cursor',original.eventKey), oldBefore=h.getEvent('cursor',old.eventKey), otherBefore=h.getEvent('cursor',other.eventKey);
  const quota=h.getQuotaSamples({source:'cursor'});
  tick(100000,[composer()]);tick(100500,[composer([human(100250),ai(100400)])]);
  const evidence=evidenceForEvent(h,original);
  assert.equal(h.applyCursorTierEvidence(original.accountKey,[{eventKey:original.eventKey,evidence}]),1);
  const after=h.getEvent('cursor',original.eventKey);
  assert.equal(after.equivalentCostCents,before.equivalentCostCents*2);
  for(const k of ['pricingSnapshotId','costCents','billingAmount','input','output','cacheRead','cacheWrite','quotaEquivalentCostCents'])assert.equal(after[k],before[k]);
  assert.deepEqual(h.getEvent('cursor',old.eventKey),oldBefore);assert.deepEqual(h.getEvent('cursor',other.eventKey),otherBefore);
  assert.deepEqual(h.getQuotaSamples({source:'cursor'}),quota);
  h.upsertEvents([{...enrichEvent(h,original),...priceEvent(enrichEvent(h,original),snapshot)}]);
  assert.equal(h.getEvent('cursor',original.eventKey).fast,true);
  assert.equal(h.applyCursorTierEvidence(original.accountKey,[{eventKey:original.eventKey,evidence}]),0);
  assert.equal(h.applyCursorTierEvidence('other-account',[{eventKey:old.eventKey,evidence}]),0);
  assert.equal(enrichEvent(h,{...original,model:'grok-4.7-fast',fastKnown:true,fast:true,tierSource:'response'}).tierSource,'response');
});

test('user confirmation is distinct, idempotent, and never replaces a known tier',t=>{
  const {h}=setup(t),snapshot=h.pricingSnapshot(h.savePricingSnapshot(builtInSnapshot(1)));const e=event();
  h.upsertEvents([{...e,...priceEvent(e,snapshot)}]);
  const evidence={fast:true,fastKnown:true,tierSource:'user-confirmed'};
  assert.equal(h.applyCursorTierEvidence(e.accountKey,[{eventKey:e.eventKey,evidence}]),1);
  assert.equal(h.getEvent('cursor',e.eventKey).tierSource,'user-confirmed');
  assert.equal(h.applyCursorTierEvidence(e.accountKey,[{eventKey:e.eventKey,evidence:{...evidence,fast:false}}]),0);
  assert.equal(enrichEvent(h,e).fast,true);
  assert.equal(h.queryEvents({sources:'cursor'}).events[0].tierSource,'user-confirmed');
  assert.equal([...h.iterateEvents({sources:'cursor'})][0].tierSource,'user-confirmed');
});

test('confirming one unknown request as non-Fast leaves monetary fields, earlier Fast and old accounts unchanged',t=>{
  const {h}=setup(t),snapshot=h.pricingSnapshot(h.savePricingSnapshot(builtInSnapshot(1)));
  const target=event(),fast={...event(),eventKey:'cursor:v3:confirmed-fast',fast:true,fastKnown:true,tierSource:'user-confirmed'},
    old={...event(),eventKey:'cursor:v2:legacy',accountKey:'old-account'};
  h.upsertEvents([target,fast,old].map(e=>({...e,...priceEvent(e,snapshot)})));
  const before=h.getEvent('cursor',target.eventKey),fastBefore=h.getEvent('cursor',fast.eventKey),oldBefore=h.getEvent('cursor',old.eventKey);
  assert.equal(h.applyCursorTierEvidence(target.accountKey,[{eventKey:target.eventKey,
    evidence:{fast:false,fastKnown:true,tierSource:'user-confirmed'}}]),1);
  const after=h.getEvent('cursor',target.eventKey);
  assert.equal(after.fast,false);assert.equal(after.fastKnown,true);assert.equal(after.tierSource,'user-confirmed');
  for(const k of Object.keys(before))if(!['fastKnown','tierSource','pricingStatus'].includes(k))assert.deepEqual(after[k],before[k],k);
  assert.deepEqual(h.getEvent('cursor',fast.eventKey),fastBefore);assert.deepEqual(h.getEvent('cursor',old.eventKey),oldBefore);
  h.upsertEvents([{...enrichEvent(h,target),...priceEvent(enrichEvent(h,target),snapshot)}]);
  assert.equal(h.getEvent('cursor',target.eventKey).tierSource,'user-confirmed');
});

test('missing original catalog rolls the complete correction transaction back',t=>{
  const {h}=setup(t),snapshot=h.pricingSnapshot(h.savePricingSnapshot(builtInSnapshot(1)));const a=event(),b={...a,eventKey:'cursor:v3:missing'};
  h.upsertEvents([{...a,...priceEvent(a,snapshot)},b]);
  const evidence={fast:true,fastKnown:true,tierSource:'user-confirmed'};
  assert.throws(()=>h.applyCursorTierEvidence(a.accountKey,[a,b].map(e=>({eventKey:e.eventKey,evidence}))),/价格快照缺失/);
  assert.equal(h.getEvent('cursor',a.eventKey).fastKnown,false);
});

test('local reader exposes only whitelisted metadata and hashed identity, no credentials or dialogue',t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'cursor-params-'));t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const file=path.join(temp,'state.sqlite'),db=new DatabaseSync(file);
  db.exec('CREATE TABLE ItemTable(key TEXT,value TEXT); CREATE TABLE composerHeaders(composerId TEXT,createdAt INTEGER,lastUpdatedAt INTEGER); CREATE TABLE cursorDiskKV(key TEXT,value BLOB)');
  const token=`header.${Buffer.from(JSON.stringify({sub:'auth0|private-user'})).toString('base64url')}.private-token`;
  db.prepare('INSERT INTO ItemTable VALUES(?,?)').run('cursorAuth/accessToken',token);
  db.prepare('INSERT INTO composerHeaders VALUES(?,?,?)').run('private-conversation',100000,100000);
  const put=db.prepare('INSERT INTO cursorDiskKV VALUES(?,?)');
  const settings=config();settings.selectedModels[0].parameters.push({id:'secret',value:'private-secret'});
  put.run('composerData:private-conversation',JSON.stringify({modelConfig:settings,status:'generating',latestChatGenerationUUID:'private-request',text:'private-dialogue'}));
  put.run('bubbleId:private-conversation:private-bubble',JSON.stringify({bubbleId:'private-bubble',requestId:'private-request',type:1,
    modelInfo:{modelName:'grok-4.7'},createdAt:new Date(100250).toISOString(),text:'private-dialogue'}));db.close();
  const frame=readFrame(100500,file);assert.equal(frame.composers[0].bubbles.length,1);
  assert.equal(frame.composers[0].parameters.fast,true);assert.doesNotMatch(JSON.stringify(frame),/private-|header\.|dialogue|secret/);
  assert.equal(frame.composers[0].generationKey,frame.composers[0].bubbles[0].requestKey);

  const writer = new DatabaseSync(file);
  writer.exec('PRAGMA journal_mode=WAL');
  const reader = createFrameReader(file);
  try {
    const before = reader.read(100000);
    assert.equal(before.composers[0].bubbles.length, 0);
    assert.equal(reader.read(100200), before);
    const current = reader.read(100250);
    assert.deepEqual(current, frame);
    assert.equal(reader.read(100750), current);
    const update = writer.prepare('UPDATE ItemTable SET value=?');
    update.run(`header.${Buffer.from(JSON.stringify({sub:'auth0|other'})).toString('base64url')}.token`);
    const switched = reader.read(101000);
    assert.notEqual(switched.account, current.account);
    assert.notEqual(switched.composers[0].generationKey, current.composers[0].generationKey);
    assert.equal(writer.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy, 0);
    assert.equal(reader.read(1900000).composers[0].bubbles.length, 1);
    assert.equal(reader.read(1900001).composers[0].bubbles.length, 0);
    assert.equal(reader.read(101500).composers[0].bubbles.length, 1);
    update.run('invalid');
    assert.throws(() => reader.read(102000), /采样暂不可用/);
    update.run(token);
    assert.deepEqual(reader.read(102500), frame);
  } finally { reader.close(); writer.close(); }
});

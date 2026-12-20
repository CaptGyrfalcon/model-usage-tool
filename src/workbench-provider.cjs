// Installed into the AI usage widget's src directory. No HTTP listener, window
// commands, credential APIs or arbitrary worker tasks are exposed.
const net=require('node:net');
const fs=require('node:fs');
const path=require('node:path');
const {randomBytes,randomUUID,timingSafeEqual}=require('node:crypto');
const providerNames=['cursor','codex','claude','deepseek','devin','kimi','zcode','antigravity'];
const forbidden=/^(?:email|accountKey|eventKey|sessionId|originPath|rolloutPath|filePath|access[_-]?token|refresh[_-]?token|api[_-]?key|windsurf_api_key|token|password|secret|authorization|cookie|credentials|prompt|content|body|remainder|raw(?:Response)?|headers|messages|(?:scan|refresh)?errors?|stack|origins)$/i;
function clean(value){
  if(Array.isArray(value))return value.map(clean);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).filter(([key])=>!forbidden.test(key)).map(([key,v])=>[key,clean(v)]));
}
// A run of identical values becomes one point plus its final observation time.
// The browser restores that boundary before the next change; no time rounding,
// interpolation changes, lost extrema, or merging across unknown values.
function packSeries(points){
  const result=[];let signature;
  for(const point of points||[]){
    const {at,...values}=point;
    const next=JSON.stringify(values);
    if(result.length&&next===signature)result.at(-1).until=at;
    else{result.push({...values,at});signature=next;}
  }
  return result;
}
function packTimeline(data){
  if(!data)return data;
  return {...data,cycles:data.cycles?.map(({points,...cycle})=>cycle),cycle:data.cycle?((({points,...cycle})=>cycle)(data.cycle)):data.cycle,
    series:packSeries(data.series),transport:{series:'constant-runs-v1'}};
}
function projectSnapshot(snapshot,p={}){
  if(!snapshot?.data)return {ok:false,loading:!!snapshot?.loading,data:null};
  const d=snapshot.data,view=p.view||'overview';
  const common={fetchedAt:d.fetchedAt,planName:d.planName,cursorModels:d.cursorModels?{}:undefined,
    pricing:d.pricing?{fetchedAt:d.pricing.fetchedAt,status:d.pricing.status}:undefined,sourceStatus:d.sourceStatus,
    persistence:d.persistence?{count:d.persistence.count}:undefined};
  for(const name of providerNames)if(d[name])common[name]={available:d[name].available,planName:d[name].planName};
  let data=common;
  if(view==='overview'){
    const prune=value=>{
      if(Array.isArray(value))return value.map(prune);
      if(!value||typeof value!=='object')return value;
      return Object.fromEntries(Object.entries(value).filter(([k])=>!['trends','modelUsage','modelBreakdowns','quotaTimeline','verification','persistence'].includes(k)).map(([k,v])=>[k,prune(v)]));
    };
    data=prune(d);
    // The focused provider overview also draws its weekly series and last call.
    data.sources=Object.fromEntries(Object.entries(d.sources||{}).map(([source,v])=>[source,{
      label:v.label,costAvailable:v.costAvailable,costCoveragePercent:v.costCoveragePercent,eventCount:v.eventCount,
      lastEvent:source===p.source&&source!=='all'?v.lastEvent:undefined,
      trends:{day:source==='all'?(v.trends?.day||[]).map(({start,end,label,total,equivalentCostCents,pricedEquivalentCostCents})=>({start,end,label,total,equivalentCostCents,pricedEquivalentCostCents}))
        :[{total:(v.trends?.day||[]).reduce((sum,p)=>sum+(Number(p.total)||0),0)}],
        week:source===p.source&&source!=='all'?v.trends?.week?.map(({start,total,pricedEquivalentCostCents})=>({start,total,pricedEquivalentCostCents})):undefined},
    }]));
  }else if(view==='trends'){
    const source=p.source||'all',v=d.sources?.[source];
    const range=['day','week','month'].includes(p.trendRange)?p.trendRange:'day';
    const series=v?.trends?.[range]?.map(({models,speed,...point})=>({...point,...(p.trendModelBreakdown?{models}:{}),...(p.trendSpeedBreakdown?{speed}:{})}));
    data={...common,sources:{[source]:{label:v?.label,costAvailable:v?.costAvailable,trends:{[range]:series||[]}}}};
  }
  if(view==='levels'||view==='overview')data.quotaTimeline=d.quotaTimeline?.pools?{pools:d.quotaTimeline.pools}:undefined;
  data.persistence=common.persistence;
  return clean({ok:snapshot.ok!==false,loading:!!snapshot.loading,refreshing:!!snapshot.refreshing,cached:!!snapshot.cached,data});
}
const taskNames={models:'get-model-usage',trends:'get-trend-usage',timeline:'get-quota-timeline',events:'query-usage-events',pricing:'get-pricing-catalog',receipt:'get-receipt'};
// The all-source donut merges native per-source rows (including speed metadata),
// rather than drawing the pre-aggregated all row used by the model list.
function projectModels(data,source){
  const names=source==='all'?['all',...providerNames]:[source];
  return {...data,sources:Object.fromEntries(names.filter(name=>data.sources?.[name]).map(name=>[name,data.sources[name]]))};
}
function normalize(task,p={}){
  if(!p||typeof p!=='object'||Array.isArray(p))throw Error('invalid payload');
  const source=providerNames.includes(p.source)?p.source:'all';
  switch(task){
    case 'snapshot':return {view:['overview','models','trends','levels','events','pricing','receipt'].includes(p.view)?p.view:'overview',source,range:String(p.range||'month1'),trendRange:p.trendRange,trendModelBreakdown:!!p.trendModelBreakdown,trendSpeedBreakdown:!!p.trendSpeedBreakdown};
    case 'models':return {range:String(p.range||'month1'),source};
    case 'trends':return {source,count:Math.max(1,Math.min(100,Math.trunc(Number(p.count)||1))),unit:['hour','day','week','month','year'].includes(p.unit)?p.unit:'day'};
    case 'timeline':return {pool:String(p.pool||'cursor-models').slice(0,200),cycleKey:typeof p.cycleKey==='string'?p.cycleKey.slice(0,200):undefined,range:['day','week','month','year'].includes(p.range)?p.range:'day'};
    case 'events':return {source,query:String(p.query||'').slice(0,200),offset:Math.max(0,Math.min(1000000,Math.trunc(Number(p.offset)||0))),limit:Math.max(1,Math.min(100,Math.trunc(Number(p.limit)||40)))};
    case 'pricing':return {source,snapshotId:p.snapshotId==null?null:Number(p.snapshotId)};
    case 'receipt':return {source,date:String(p.date||'').slice(0,10),period:['day','week','month','year'].includes(p.period)?p.period:'day',splitEffort:!!p.splitEffort,splitSpeed:!!p.splitSpeed,sort:p.sort==='model'?'model':'cost'};
    default:throw Error('unsupported task');
  }
}
async function startWorkbenchProvider({directory,getSnapshot,runTask,livePoints=()=>[]}){
  const descriptor=path.join(directory,'workbench-provider.json');
  const pipe='\\\\.\\pipe\\ai-usage-workbench-'+randomUUID(),token=randomBytes(32).toString('hex');
  let busy=0,cacheSnapshot;const cache=new Map(),sockets=new Set();
  const server=net.createServer(socket=>{
    socket.setEncoding('utf8');
    sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
    socket.setTimeout(65000,()=>socket.destroy());
    if(sockets.size>16){socket.destroy();return;}
    let buffer='',handled=false;
    socket.on('data',async chunk=>{
      if(handled)return;
      buffer+=chunk.toString('utf8');if(Buffer.byteLength(buffer)>8192){socket.destroy();return;}
      if(!buffer.includes('\n'))return;handled=true;
      let acquired=false;
      try{
        const request=JSON.parse(buffer.slice(0,buffer.indexOf('\n')));
        const supplied=Buffer.from(String(request.token||'')),expected=Buffer.from(token);
        if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw Error('unauthorized');
        const task=request.task,p=normalize(task,request.payload);
        if(busy>=8)throw Error('busy');busy++;acquired=true;
        const key=JSON.stringify([task,p]),latest=getSnapshot();
        if(cacheSnapshot!==latest){cache.clear();cacheSnapshot=latest;}
        let saved=cache.get(key),data;
        if(saved&&Date.now()-saved.at<15000)data=saved.data;
        else{
          if(task==='snapshot'){
            data=projectSnapshot(latest,p);
            if(p.view==='models'&&data.data){const models=await runTask(taskNames.models,{range:p.range});data.data.modelUsage=projectModels(models,p.source);}
          }else{
            const payload=task==='timeline'?{...p,live:livePoints(latest?.data)}:p;
            data=await runTask(taskNames[task],payload);
            if(task==='timeline')data=packTimeline(data);
            if(task==='models')data=projectModels(data,p.source);
            if(task==='trends')data={...data,sources:{[p.source]:data.sources?.[p.source]}};
          }
          data=clean(data);
          if(cacheSnapshot===latest){if(cache.size>=16)cache.clear();cache.set(key,{data,at:Date.now()});}
        }
        socket.end(JSON.stringify({ok:true,data})+'\n');
      }catch{socket.end(JSON.stringify({ok:false,error:'用量查询暂不可用'})+'\n');}
      finally{if(acquired)busy--;}
    });
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(pipe,resolve);});
  server.on('error',()=>{});
  fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(descriptor,JSON.stringify({version:1,pid:process.pid,pipe,token}),{mode:0o600});
  return {close(){for(const s of sockets)s.destroy();server.close();try{const d=JSON.parse(fs.readFileSync(descriptor,'utf8'));if(d.token===token)fs.unlinkSync(descriptor);}catch{}}};
}
module.exports={startWorkbenchProvider,projectSnapshot,packSeries,packTimeline,clean,normalize};

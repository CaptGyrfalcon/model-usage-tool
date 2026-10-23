const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { UsageHistory } = require('../src/history.cjs');
const { startParameterSampler } = require('../src/cursor-parameter-sampler.cjs');
const { accountKey } = require('../src/cursor-subscription.cjs');
const { evidenceForEvent } = require('../src/cursor-local-parameters.cjs');

test('independent sampling captures a submission while history/renderer work blocks its parent thread', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-sampler-'));
  const historyPath = path.join(directory, 'history.sqlite'), statePath = path.join(directory, 'state.sqlite');
  const history = new UsageHistory(historyPath);
  const db = new DatabaseSync(statePath);
  db.exec('CREATE TABLE ItemTable(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE composerHeaders(composerId TEXT,createdAt INTEGER,lastUpdatedAt INTEGER); CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT)');
  const sub = 'auth0|synthetic-sampler';
  db.prepare('INSERT INTO ItemTable VALUES(?,?)').run('cursorAuth/accessToken',
    `h.${Buffer.from(JSON.stringify({sub})).toString('base64url')}.synthetic`);
  const config = {selectedModels:[{modelId:'grok-4.7',parameters:[{id:'fast',value:'true'}]}]};
  const now = Date.now();
  db.prepare('INSERT INTO composerHeaders VALUES(?,?,?)').run('synthetic-composer',now-10000,now);
  const put = db.prepare('INSERT INTO cursorDiskKV VALUES(?,?)');
  put.run('composerData:synthetic-composer',JSON.stringify({modelConfig:config,status:'generating',latestChatGenerationUUID:'synthetic-turn'}));
  const sampler = startParameterSampler({historyPath,statePath});
  t.after(async()=>{await sampler.worker.terminate();db.close();history.close();fs.rmSync(directory,{recursive:true,force:true});});
  const deadline = Date.now()+5000;
  while(!sampler.status().active && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(sampler.status().active,true);
  const at = Date.now()+650;
  put.run('bubbleId:synthetic-composer:human',JSON.stringify({bubbleId:'synthetic-human',requestId:'synthetic-turn',type:1,
    createdAt:new Date(at).toISOString(),modelInfo:{modelName:'grok-4.7'},text:'must never be collected'}));
  put.run('bubbleId:synthetic-composer:ai',JSON.stringify({bubbleId:'synthetic-ai',type:2,startedAtMs:at+100}));
  // Reproduce the previous >2s event-loop stall without issuing a model task.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2800);
  const status = sampler.status();
  assert.ok(status.lastSampleAt>=at+1500,JSON.stringify(status));
  assert.ok(status.maxGapMs<2000,JSON.stringify(status));
  assert.equal(status.gaps,0);
  const evidence = evidenceForEvent(history,{source:'cursor',eventKey:'cursor:v3:synthetic',accountKey:accountKey(sub),
    model:'grok-4.7',timestamp:at+150,fastKnown:false});
  assert.equal(evidence.fast,true);
  assert.equal(evidence.tierSource,'local-request-observed');
  assert.equal(history.db.prepare('SELECT COUNT(*) n FROM usage_events').get().n,0);
});

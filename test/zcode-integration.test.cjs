const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
test('ZCode alone boots, imports shared statistics, keeps fork/retry history, exports and filters account quota', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-integration-'));
  const home = os.homedir, originalFetch = global.fetch, originalAppData = process.env.APPDATA;
  os.homedir = () => temp; process.env.APPDATA = path.join(temp, 'AppData/Roaming');
  let history;
  try {
    const root = path.join(temp, '.zcode'), file = path.join(root, 'v2/credentials.json');
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.mkdirSync(path.join(root, 'cli/db'), { recursive: true });
    const credential = id => fs.writeFileSync(file, JSON.stringify({ 'oauth:active_provider': 'bigmodel', 'oauth:bigmodel:access_token': 'synthetic-key', 'oauth:bigmodel:user_info': JSON.stringify({ id }) }));
    credential('account-a');
    const now = Date.now(), db = new DatabaseSync(path.join(root, 'cli/db/db.sqlite'));
    db.exec('CREATE TABLE model_usage (id,logical_request_id,attempt_index,model_id,variant,status,started_at,completed_at,input_tokens,output_tokens,cache_read_input_tokens,cache_creation_input_tokens)');
    db.prepare('INSERT INTO model_usage VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('first', 'req', 0, 'glm-5.3', 'high', 'completed', now - 1000, now, 100, 20, 60, 10); db.close();
    global.fetch = async url => {
      if (!url.startsWith('https://bigmodel.cn/api/')) throw new Error('fixture-offline');
      return { ok: true, json: async () => url.includes('/quota/') ? { code: 200, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 25, nextResetTime: now + 3600000 }] } } : { code: 200, data: [] } };
    };
    const lib = require('../src/lib.cjs');
    history = require('../src/history.cjs').getHistory();
    const local = await lib.fetchSnapshot({ network: false });
    assert.ok(local.zcode); assert.equal(local.combined.tokens.today.total, 120);
    const first = await lib.fetchSnapshot();
    assert.equal(first.zcode.quota.windows[0].percentRemaining, 75);
    assert.equal(first.sources.zcode.eventCount, 1); assert.equal(first.combined.eventCount, 1);
    assert.equal(first.modelUsage.sources.zcode.eventCount, 1); assert.equal(first.combined.lastEvent.source, 'zcode');
    assert.equal((await lib.fetchSnapshot()).combined.tokens.today.total, 120);
    assert.equal(lib.getQuotaTimeline({ pool: 'zcode-300' }).series.length, 1);
    assert.equal(lib.getQuotaTimeline({ pool: 'zcode-300' }).cycle.reference, null);
    const { getReceipt } = require('../src/receipt.cjs');
    const date = new Date(now); const dateKey = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
    const receipt = getReceipt(history, { source: 'zcode', date: dateKey });
    assert.match(receipt.costNote, /官方 API 价格/);
    const { exportUsageEvents } = require('../src/event-export.cjs');
    for (const kind of ['csv', 'json']) {
      const output = path.join(temp, `export.${kind}`);
      assert.equal(exportUsageEvents(history, { filePath: output, kind, source: 'zcode' }).count, 1);
      assert.match(fs.readFileSync(output, 'utf8'), /zcode/);
      assert.doesNotMatch(fs.readFileSync(output, 'utf8'), /synthetic-key|account-a/);
    }
    credential('account-b'); global.fetch = async () => ({ ok: false, status: 401 });
    const switched = await lib.fetchSnapshot();
    assert.equal(switched.zcode.quota, undefined); assert.equal(switched.combined.eventCount, 1);
    assert.equal(lib.getQuotaTimeline({ pool: 'zcode-300' }).series.length, 0);
    assert.equal(history.getQuotaSamples({ source: 'zcode' }).length, 1);
  } finally {
    history?.close(); os.homedir = home; global.fetch = originalFetch;
    if (originalAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = originalAppData;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

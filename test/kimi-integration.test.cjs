const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

test('Kimi alone boots the full snapshot, persists requests, filters quota by account and exports shared history', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-integration-'));
  const home = os.homedir, originalFetch = global.fetch, originalAppData = process.env.APPDATA;
  os.homedir = () => temp; process.env.APPDATA = path.join(temp, 'AppData/Roaming');
  let history;
  try {
    const root = path.join(temp, '.kimi-code'), file = path.join(root, 'credentials/kimi-code.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ access_token: 'account-a' }));
    const dir = path.join(root, 'sessions/project/session/agents/main'); fs.mkdirSync(dir, { recursive: true });
    const now = Date.now(), reset = now + 3600000;
    const usage = { inputOther: 10, output: 3, inputCacheRead: 20, inputCacheCreation: 2 };
    const step = { uuid: 'step-a', turnId: '0', step: 1 };
    const rows = [{ type: 'metadata', protocol_version: '1.5', created_at: now - 2000 },
      { type: 'context.append_loop_event', agentId: 'main', time: now - 1800, event: { ...step, type: 'step.begin' } },
      { type: 'context.append_message', agentId: 'main', time: now - 1600, message: { content: 'private-body' } },
      { type: 'usage.record', agentId: 'main', time: now - 1500, model: 'kimi-code/k3.1-pro-highspeed', usageScope: 'turn', usage },
      { type: 'context.append_loop_event', agentId: 'main', time: now - 1000,
        event: { ...step, type: 'step.end', messageId: 'synthetic-request', usage } },
    ];
    const wire = path.join(dir, 'wire.jsonl');
    fs.writeFileSync(wire, rows.map(JSON.stringify).join('\n') + '\n');
    // Other collectors are deliberately unavailable. No real account, CLI or
    // network is touched by this integration fixture.
    require('../src/codex.cjs').scanCodexUsage = () => { throw new Error('absent'); };
    require('../src/claude-code.cjs').scanClaudeUsage = () => { throw new Error('absent'); };
    require('../src/deepseek.cjs').scanDeepSeekUsage = () => ({ events: [], files: 0, scanErrors: [] });
    require('../src/deepseek.cjs').fetchBalance = async () => ({ balances: [] });
    require('../src/devin.cjs').scanIncrementalDevinUsage = () => ({ events: [], files: 0, scanErrors: [] });
    require('../src/devin.cjs').fetchSubscription = async () => ({ ok: false });
    const verification = require('../src/codex-verification.cjs').getVerification();
    verification.tick = async () => {};
    global.fetch = async url => {
      if (url !== 'https://api.kimi.com/coding/v1/usages') throw new Error('fixture-offline');
      return { ok: true, json: async () => ({ usages: { limit_5h: { used_ratio: .25, reset_time: new Date(reset).toISOString() } } }) };
    };
    const lib = require('../src/lib.cjs');
    history = require('../src/history.cjs').getHistory();
    const { KimiUsageScanner, sessionsDir } = require('../src/kimi.cjs');
    const scanner = new KimiUsageScanner(), imported = (await scanner.scan()).events[0];
    history.upsertEvents([{ ...imported, model: 'unknown', fast: false, fastKnown: false }]);
    history.saveCache('scan-checkpoint:kimi:v1', { version: 1, scope: JSON.stringify(sessionsDir()),
      state: { ...scanner.checkpoint(), parserVersion: 2 } });
    const local = await lib.fetchSnapshot({ network: false });
    assert.ok(local.kimi); assert.equal(local.combined.tokens.today.total, 35);
    const [restored] = history.getEvents({ sources: 'kimi' });
    assert.equal(restored.eventKey, imported.eventKey);
    assert.equal(restored.timestamp, imported.timestamp);
    assert.equal(restored.model, 'k3.1-pro-highspeed');
    assert.equal(restored.fastKnown, true); assert.equal(restored.fast, true);
    assert.equal(restored.effort, null); assert.equal(restored.equivalentCostCents, null);
    const first = await lib.fetchSnapshot();
    assert.equal(first.kimi.quota.windows[0].percentRemaining, 75);
    assert.equal(first.combined.eventCount, 1); assert.equal(first.sources.kimi.eventCount, 1);
    assert.equal(first.modelUsage.sources.kimi.eventCount, 1); assert.equal(first.combined.lastEvent.source, 'kimi');
    assert.doesNotMatch(JSON.stringify(first.kimi), /private-body|account-a|synthetic-request/);
    const repeat = await lib.fetchSnapshot(); assert.equal(repeat.combined.tokens.today.total, 35);
    const inherited = rows.map(row => row.time == null ? row : { ...row, time: row.time - 1000 });
    inherited[3].usage = { ...usage, output: 1 };
    inherited[4].event = { ...inherited[4].event, usage: inherited[3].usage };
    const fork = path.join(root, 'sessions/project/fork/agents/main'); fs.mkdirSync(fork, { recursive: true });
    fs.writeFileSync(path.join(fork, 'wire.jsonl'), inherited.map(JSON.stringify).join('\n') + '\n');
    assert.equal((await lib.fetchSnapshot()).combined.tokens.today.total, 35, 'an older fork cannot roll back newer request usage');
    assert.equal(lib.getQuotaTimeline({ pool: 'kimi-300' }).series.length, 1);
    fs.writeFileSync(file, JSON.stringify({ access_token: 'account-b' }));
    global.fetch = async () => ({ ok: false, status: 401 });
    const switched = await lib.fetchSnapshot();
    assert.equal(switched.kimi.quota, undefined); assert.equal(switched.combined.eventCount, 1);
    assert.equal(lib.getQuotaTimeline({ pool: 'kimi-300' }).series.length, 0);
    assert.equal(history.getQuotaSamples({ source: 'kimi' }).length, 1);
    const { exportUsageEvents } = require('../src/event-export.cjs');
    for (const kind of ['csv', 'json']) {
      const output = path.join(temp, `export.${kind}`);
      assert.equal(exportUsageEvents(history, { filePath: output, kind, source: 'kimi' }).count, 1);
      const exported = fs.readFileSync(output, 'utf8');
      if (kind === 'csv') assert.match(exported, /,kimi,K3\.1 Pro Highspeed,,fast,/);
      else assert.equal(JSON.parse(exported)[0].model, 'k3.1-pro-highspeed');
      assert.doesNotMatch(exported, /private-body|account-a|account-b/);
    }
  } finally {
    history?.close(); os.homedir = home; global.fetch = originalFetch;
    if (originalAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = originalAppData;
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

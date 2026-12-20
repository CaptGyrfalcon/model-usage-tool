const { test } = require('node:test');
const assert = require('node:assert/strict');
const { meterRows, meterRings, computeQuotaLastChangedAt, secondaryTaskbars, menuPopupAnchor, createMeterPublisher, createRunningTaskbarMeters, createTaskbarMeters } = require('../src/taskbar-meters.cjs');
test('three rows keep measured weekly and five-hour windows separate regardless of slot', () => {
  const result = meterRows({ data: { cursorModels: { percentRemaining: 82.5 }, otherModels: { percentRemaining: 12 }, codex: { quota: {
    windows: [{ windowMinutes: 10080, percentRemaining: 61 }, { windowMinutes: 300, percentRemaining: 8 }],
  } } } });
  assert.equal(result.rows.length, 3);
  assert.deepEqual(result.rows[2].meters.map(meter => ({ label: meter.label, value: meter.value })), [{ label: '周', value: 61 }, { label: '5h', value: 8 }]);
});
test('remaining dollars require a returned amount from the official allowance', () => {
  const now = 1_000_000;
  const rows = meterRows({ data: {
    cursorModels: { percentRemaining: 38.63, quotaEstimate: { inferredRemainingCents: 114514.4 } },
    otherModels: { percentRemaining: 8.76, quotaEstimate: { inferredTotalCents: 5692 } },
    codex: { quota: { windows: [{ windowMinutes: 10080, percentRemaining: 61, quotaEstimate: { usedCents: 8500, inferredTotalCents: 31481 } }] } },
  } }, now);
  assert.equal(rows.rows[0].meters[0].remainingCents, null);
  assert.equal(rows.rows[1].meters[0].remainingCents, null);
  assert.equal(rows.rows[2].meters[0].remainingCents, null);
  assert.equal(meterRows({ data: { cursorModels: { percentRemaining: 80 } } }, now).rows[0].meters[0].remainingCents, null);
  assert.equal(meterRows({ data: { otherModels: { percentRemaining: 50, includedCents: { remaining: 180 } } } }, now).rows[1].meters[0].remainingCents, 180);
  assert.equal(meterRows({ data: { cursorModels: { percentRemaining: 20, expired: true, quotaEstimate: { inferredRemainingCents: 100 } } } }, now).rows[0].meters[0].remainingCents, null);
});

test('taskbar updates when an official percentage changes and ignores local consumption', () => {
  let usedCents = 3000;
  let officialUsedPercent = 11;
  const publish = createMeterPublisher(() => ({ data: { codex: { quota: { windows: [{
    windowMinutes: 10080, officialUsedPercent,
    quotaEstimate: { inferredTotalCents: 35000, usedCents },
  }] } } } }));
  const messages = [];
  const send = line => messages.push(JSON.parse(line).rows.find(row => row.label === 'Codex').meters[0]);
  publish(send, true);
  usedCents = 3050;
  publish(send, true);
  assert.deepEqual(messages.map(m => m.value), [89]);
  assert.equal(messages[0].remainingCents, null);
  officialUsedPercent = 100;
  publish(send, true);
  assert.equal(messages.at(-1).value, 0);
});
test('pace is leftover percent if the pool is spent evenly through the cycle', () => {
  const now = 10 * 86_400_000;
  const start = now - 3 * 86_400_000;
  const end = now + 7 * 86_400_000;
  const snapshot = { data: {
    billingCycleStart: start,
    billingCycleEnd: end,
    cursorModels: { percentRemaining: 40 },
    otherModels: { percentRemaining: 90 },
    codex: { quota: { windows: [
      { windowMinutes: 10080, percentRemaining: 61, resetsAt: now + 3.5 * 86_400_000 },
      { windowMinutes: 300, percentRemaining: 40, resetsAt: now + 90 * 60_000 },
    ] } },
  } };
  const rows = meterRows(snapshot, now);
  assert.equal(rows.rows[0].meters[0].pace, 70);
  assert.equal(rows.rows[1].meters[0].pace, 70);
  assert.equal(rows.rows[2].meters[0].pace, 50);
  assert.equal(rows.rows[2].meters[1].pace, 30);
  const rings = Object.fromEntries(meterRings(snapshot, now).rings.map(r => [r.id, r]));
  assert.equal(rings.cursor.pace, 70);
  assert.equal(rings['cursor-other'].pace, 70);
  assert.equal(rings.codex.pace, 50);
  assert.equal(rings.codex.shortPace, 30);
  assert.equal(meterRows({ data: { cursorModels: { percentRemaining: 40 } } }, now).rows[0].meters[0].pace, null);
  assert.equal(meterRows({ data: { billingCycleEnd: now - 1, cursorModels: { percentRemaining: 10 } } }, now).rows[0].meters[0].pace, null);
  const estimated = meterRows({ data: { billingCycleEnd: now + 10 * 86_400_000, cursorModels: { percentRemaining: 40 } } }, now);
  assert.ok(Math.abs(estimated.rows[0].meters[0].pace - 10 / 30 * 100) < 1e-6);
});

test('ring pace follows the displayed window and skips unknown, expired, or unsupported cycles', () => {
  const hour = 3_600_000;
  const now = 1000 * hour;
  const short = { windowMinutes: 300, percentRemaining: 0, startsAt: now - hour, resetsAt: now + hour };
  const snapshot = { data: {
    subscriptionKind: 'x-subscription',
    billingCycleEnd: now + hour,
    cursorModels: { percentRemaining: 80 },
    codex: { quota: { windows: [short, { windowMinutes: 10080, percentRemaining: 60, resetsAt: now }] } },
    kimi: { quota: { windows: [{ ...short, percentRemaining: null }] } },
    zcode: { quota: { windows: [short] } },
  } };
  const rings = Object.fromEntries(meterRings(snapshot, now).rings.map(r => [r.id, r]));
  assert.equal(rings.codex.value, 0);
  assert.equal(rings.codex.pace, 50);
  assert.equal(rings.codex.hasShort, false);
  assert.equal(rings.codex.shortPace, null);
  for (const id of ['cursor', 'kimi', 'zcode']) assert.equal(rings[id].pace, null, id);
  assert.equal(meterRings(snapshot, now + hour).rings.find(r => r.id === 'codex').pace, null);
});

test('Antigravity rings estimate pace from each official reset and known window length', () => {
  const hour = 3_600_000;
  const now = 1000 * hour;
  const week = { window: 'weekly', percentRemaining: 77, resetsAt: now + 42 * hour };
  const short = { window: '5h', percentRemaining: 0, resetsAt: now + 2 * hour };
  const snapshot = { data: { antigravity: { quota: { windows: [
    { ...week, group: 'Gemini Models' },
    { ...short, group: 'Gemini Models' },
    { ...week, group: 'Gemini 4 Argon' },
    { ...short, group: 'Short only' },
    { ...week, group: 'Missing reset', resetsAt: null },
    { ...short, group: 'Missing reset' },
    { ...week, group: 'Unknown window', window: 'unknown' },
    { ...week, group: 'Unknown quota', percentRemaining: null },
    { ...short, group: 'Expired', resetsAt: now },
    { ...short, group: 'Inactive', inactive: true },
  ] } } } };
  const rings = Object.fromEntries(meterRings(snapshot, now).rings.map(r => [r.id, r]));
  const gemini = rings['agy:gemini-models'];
  assert.equal(gemini.value, 77);
  assert.equal(gemini.shortValue, 0);
  assert.equal(gemini.pace, 25);
  assert.equal(gemini.shortPace, 40);
  assert.equal(gemini.paceEstimated, true);
  assert.equal(rings['agy:gemini-4-argon'].pace, 25);
  assert.equal(rings['agy:gemini-4-argon'].shortPace, null);
  assert.equal(rings['agy:short-only'].pace, 40);
  assert.equal(rings['agy:short-only'].hasShort, false);
  assert.equal(rings['agy:missing-reset'].value, 77);
  assert.equal(rings['agy:missing-reset'].pace, null);
  assert.equal(rings['agy:missing-reset'].shortPace, 40);
  for (const group of ['unknown-window', 'unknown-quota', 'expired', 'inactive']) {
    assert.equal(rings[`agy:${group}`].pace, null, group);
    assert.equal(rings[`agy:${group}`].paceEstimated, false, group);
  }
  const afterReset = meterRings(snapshot, now + 2 * hour).rings.find(r => r.id === gemini.id);
  assert.equal(afterReset.hasShort, false);
  assert.equal(afterReset.shortPace, null);
});

test('Kimi uses monthly total as the main ring with 5h and keeps the other windows separate', () => {
  const now = 1000 * 3_600_000;
  const hour = 3_600_000;
  const usage = (used_ratio, hoursLeft) => ({ used_ratio, reset_time: new Date(now + hoursLeft * hour).toISOString() });
  const { normalizeStatus } = require('../src/kimi.cjs');
  const kimi = normalizeStatus({ usages: {
    limit_5h: usage(.125, 2),
    limit_month_total: usage(.25, 24 * 15),
    limit_month_code: usage(.5, 24 * 15),
  } }, now);
  const snapshot = { data: { kimi, quotaLastChangedAt: { 'kimi-month-code': now - 1 } } };
  const ring = meterRings(snapshot, now).rings.find(r => r.id === 'kimi');
  assert.equal(ring.label, 'Kimi·月');
  assert.equal(ring.periodLabel, '月度总额度');
  assert.equal(ring.value, 75);
  assert.equal(ring.pace, null);
  assert.equal(ring.hasShort, true);
  assert.equal(ring.shortValue, 87.5);
  assert.equal(ring.shortPace, 40);
  assert.equal(ring.lastChangedAt, now - 1);
  assert.deepEqual(ring.details.map(({ label, value, pace }) => [label, value, pace]), [['月度 Code', 50, null]]);
  const row = meterRows(snapshot, now).rows.find(r => r.label === 'Kimi');
  assert.deepEqual(row.meters.map(m => [m.label, m.value]), [['月度总额度', 75], ['月度 Code', 50], ['5h', 87.5]]);
});

test('Kimi keeps its legacy weekly window and labels the active fallback when a monthly window expires', () => {
  const now = 1_000_000;
  const week = { windowMinutes: 10080, percentRemaining: 0 };
  const short = { windowMinutes: 300, percentRemaining: 50 };
  const expiredMonth = { pool: 'kimi-month-total:synthetic', percentRemaining: 60, resetsAt: now };
  const monthCode = { id: 'kimi-month-code', percentRemaining: 40 };
  const kimiRing = windows => meterRings({ data: { kimi: { quota: { windows } } } }, now).rings.find(r => r.id === 'kimi');
  const legacy = kimiRing([short, week]);
  assert.equal(legacy.periodLabel, '周额度');
  assert.equal(legacy.value, 0);
  assert.equal(legacy.shortValue, 50);
  const withMonth = kimiRing([short, week, monthCode, expiredMonth]);
  assert.equal(withMonth.periodLabel, '月度 Code');
  assert.equal(withMonth.value, 40);
  assert.deepEqual(withMonth.details.map(m => [m.label, m.value]), [['月度总额度', null], ['周额度', 0]]);
  const shortOnly = kimiRing([short, expiredMonth]);
  assert.equal(shortOnly.periodLabel, '5h');
  assert.equal(shortOnly.value, 50);
  assert.equal(shortOnly.hasShort, false);
});

test('Kimi disappears when its last cached window ends and returns with renewed quota', t => {
  const renewsAt = 1_000_000;
  let now = renewsAt - 1;
  t.mock.method(Date, 'now', () => now);
  const month = { id: 'kimi-month-total', percentRemaining: 30, resetsAt: renewsAt };
  const short = { windowMinutes: 300, percentRemaining: 0, resetsAt: renewsAt - 1, expired: true };
  let windows = [month, short];
  const snapshot = () => ({ data: { kimi: {
    planName: 'Kimi Code（套餐未知）', subscription: { cached: true }, quota: { windows },
  } } });
  const publish = createMeterPublisher(snapshot);
  const payloads = [];
  const send = line => payloads.push(JSON.parse(line));
  publish(send, true);
  now = renewsAt;
  publish(send, true);
  windows = [{ ...month, percentRemaining: 100, resetsAt: renewsAt + 60_000 }];
  publish(send, true);

  assert.deepEqual(payloads.map(p => p.rings.map(r => [r.id, r.value])), [[['kimi', 30]], [], [['kimi', 100]]]);
  assert.deepEqual(payloads.map(p => p.rows.map(r => r.label)), [['Kimi'], [], ['Kimi']]);
  assert.equal(month.percentRemaining, 30);
});

test('missing, expired and invalid values are unknown, not invented full quota', () => {
  assert.deepEqual(meterRows({}).rows, []);
  assert.deepEqual(meterRings({}).rings, []);
  for (const pool of [{ percentRemaining: null }, { percentRemaining: NaN }, { percentRemaining: 100, expired: true }, { percentRemaining: 80, resetsAt: 99 }]) {
    assert.equal(meterRows({ data: { codex: { quota: { primary: { windowMinutes: 10080, ...pool } } } } }, 100).rows[0].meters[0].value, null);
  }
});
test('plan name does not manufacture a five-hour window, explicit absence hides old short window', () => {
  assert.equal(meterRows({ data: { codex: { planName: 'Pro' } } }).rows[0].meters.length, 1);
  assert.equal(meterRows({ data: { codex: { quota: { shortLimit: 'absent', primary: { windowMinutes: 300, percentRemaining: 40 } } } } }).rows[0].meters.length, 1);
});
test('secondary taskbars stay on unless explicitly disabled', () => {
  assert.equal(secondaryTaskbars(undefined), true);
  assert.equal(secondaryTaskbars({}), true);
  assert.equal(secondaryTaskbars({ taskbarMetersSecondary: true }), true);
  assert.equal(secondaryTaskbars({ taskbarMetersSecondary: false }), false);
  let settings = {}, sends = 0, last = null;
  const publish = createMeterPublisher(() => ({ data: { cursorModels: { percentRemaining: 40 } } }), () => settings);
  const send = (line) => { sends++; last = JSON.parse(line); };
  publish(send, true);
  assert.equal(last.secondary, true);
  settings = { taskbarMetersSecondary: false };
  publish(send, true);
  assert.equal(last.secondary, false);
  assert.equal(sends, 2);
  publish(send, true);
  assert.equal(sends, 2);
});
test('disconnected native meters send nothing and identical data is deduplicated', () => {
  let sends = 0, reads = 0, percentRemaining = 60;
  const publish = createMeterPublisher(() => { reads++; return { data: { cursorModels: { percentRemaining } } }; });
  const send = () => { sends++; };
  for (let i = 0; i < 100; i++) publish(send, false);
  assert.equal(reads, 0); assert.equal(sends, 0);
  publish(send, true);
  for (let i = 0; i < 100; i++) publish(send, true);
  assert.equal(sends, 1);
  percentRemaining = 50; publish(send, true); assert.equal(sends, 2);
  publish(send, false); percentRemaining = 40; publish(send, false);
  assert.equal(sends, 2);
  publish(send, true); assert.equal(sends, 3);
});

test('disabling meters destroys native process; reenable starts one fresh session', () => {
  let enabled = false, started = 0, stopped = 0, updated = 0;
  const controller = createTaskbarMeters({ getSettings: () => ({ taskbarMeters: enabled }) }, () => {
    started++;
    return { update: () => { updated++; }, dispose: () => { stopped++; } };
  });
  assert.equal(started, 0);
  enabled = true; controller.update(); controller.update();
  assert.equal(started, 1); assert.equal(updated, 1);
  enabled = false; controller.update(); controller.update();
  assert.equal(stopped, 1);
  enabled = true; controller.update(); assert.equal(started, 2);
  controller.dispose(); controller.dispose(); controller.update();
  assert.equal(stopped, 2); assert.equal(started, 2);
});

test('disable during compilation cannot launch an orphan native child', async () => {
  let resolveBuild;
  const session = createRunningTaskbarMeters({ getSnapshot: () => ({}), showWindow() {} }, {
    buildTaskbar: () => new Promise(resolve => { resolveBuild = resolve; }),
    spawn: () => assert.fail('disabled build must not launch'),
  });
  session.dispose();
  resolveBuild('native.exe');
  await new Promise(resolve => setImmediate(resolve));
});

test('native protocol delivers only quota data, opens details and closes stdin on disable', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const helper = new EventEmitter();
  helper.stdin = new PassThrough(); helper.stdout = new PassThrough(); helper.stderr = new PassThrough();
  helper.kill = () => { helper.killed = true; helper.emit('exit', 0); };
  let opened = 0, menus = 0, written = '', menuAt = null;
  helper.stdin.on('data', chunk => { written += chunk; });
  const session = createRunningTaskbarMeters({ getSnapshot: () => ({ secret: 'must-not-send', data: { cursorModels: { percentRemaining: 23 } } }), showWindow: () => { opened++; }, showMenu: (point) => { menus++; menuAt = point; } }, {
    buildTaskbar: async () => 'native.exe', spawn: () => helper,
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(written).rows[0].meters[0].value, 23);
  assert.equal(JSON.parse(written).secondary, true);
  assert.ok(!written.includes('must-not-send'));
  session.update(); assert.equal(written.trim().split('\n').length, 1);
  helper.stdout.write('{"type":"open"}\n'); assert.equal(opened, 1);
  helper.stdout.write('{"type":"menu","x":1700,"y":1040}\n'); assert.equal(menus, 1); assert.equal(opened, 1);
  assert.deepEqual(menuAt, { type: 'menu', x: 1700, y: 1040 });
  session.dispose(); assert.equal(helper.stdin.writableEnded, true);
  helper.stdout.write('{"type":"open"}\n'); assert.equal(opened, 1);
  helper.stdout.write('{"type":"menu"}\n'); assert.equal(menus, 1);
  helper.emit('exit', 0);
});

test('menu popup is anchored to the click, not the owner window origin', () => {
  assert.deepEqual(menuPopupAnchor({ x: 1700, y: 1040 }, { x: 500, y: 200 }), { x: 1200, y: 840 });
  assert.deepEqual(menuPopupAnchor({ x: -240, y: 1032 }, { x: 100, y: 80 }), { x: -340, y: 952 });
  assert.deepEqual(menuPopupAnchor({ x: 12.6, y: 8.4 }, null), { x: 13, y: 8 });
  assert.equal(menuPopupAnchor({}, { x: 0, y: 0 }), null);
});

test('real API/cache percent rejects local-dollar-usage guesses and prefers officialUsedPercent', () => {
  const rings = meterRings({
    data: {
      cursorModels: { officialPercentUsed: 14.28, percentRemaining: 20, quotaEstimate: { estimateStatus: 'local-dollar-usage' } },
      otherModels: { percentRemaining: 42.5, quotaEstimate: { estimateStatus: 'local-dollar-usage' } },
      codex: {
        quota: {
          windows: [
            { windowMinutes: 10080, officialUsedPercent: 31.25, percentRemaining: 10, usedPercent: 90, quotaEstimate: { estimateStatus: 'local-dollar-usage' } },
            { windowMinutes: 300, officialUsedPercent: 5, percentRemaining: 95 },
          ],
        },
      },
    },
  }).rings;
  const byId = Object.fromEntries(rings.map(r => [r.id, r]));
  assert.ok(Math.abs(byId.cursor.value - 85.72) < 1e-6);
  assert.equal(byId['cursor-other'].value, null);
  assert.ok(Math.abs(byId.codex.value - 68.75) < 1e-6);
  assert.equal(byId.codex.hasShort, true);
  assert.equal(byId.codex.shortValue, 95);
});

test('computeQuotaLastChangedAt ignores flat polling samples and strips account identities', () => {
  const map = computeQuotaLastChangedAt([
    { source: 'cursor', pool: 'cursor-models:user-secret-1', timestamp: 1000, usedPercent: 10 },
    { source: 'cursor', pool: 'cursor-models:user-secret-1', timestamp: 5000, usedPercent: 10 },
    { source: 'cursor', pool: 'other-models:user-secret-1', timestamp: 2000, usedPercent: 5 },
    { source: 'cursor', pool: 'other-models:user-secret-1', timestamp: 3000, usedPercent: 6.25 },
    { source: 'cursor', pool: 'other-models:user-secret-1', timestamp: 9000, usedPercent: 6.25 },
    { source: 'codex', pool: 'primary', windowMinutes: 300, timestamp: 4000, usedPercent: 12, quality: 'valid' },
    { source: 'codex', pool: 'primary', windowMinutes: 300, timestamp: 8000, usedPercent: 99, quality: 'conflict' },
    { source: 'claude', pool: 'five_hour', windowMinutes: 300, timestamp: 6500, usedPercent: 0 },
  ]);
  assert.equal(map['cursor-models'], 1000);
  assert.equal(map['other-models'], 3000);
  assert.equal(map['codex-300'], 4000);
  assert.equal(map['claude-300'], undefined);
  assert.equal(Object.keys(map).some(k => k.includes('user-secret-1')), false);
});

test('meterRings combines 5h+weekly windows, uses concise app names, and sorts by most-recently changed', () => {
  const result = meterRings({
    data: {
      quotaLastChangedAt: {
        'cursor-models': 100,
        'other-models': 500,
        'codex-10080': 200,
        'codex-300': 900,
        'claude-10080': 400,
        'claude-300': 300,
      },
      cursorModels: { percentRemaining: 90 },
      otherModels: { percentRemaining: 84.12 },
      codex: {
        quota: {
          windows: [
            { windowMinutes: 10080, officialUsedPercent: 31.25 },
            { windowMinutes: 300, officialUsedPercent: 12.5 },
          ],
        },
      },
      claude: {
        quota: {
          windows: [
            { pool: 'five_hour', windowMinutes: 300, usedPercent: 20, percentRemaining: 80 },
            { pool: 'seven_day', windowMinutes: 10080, usedPercent: 40, percentRemaining: 60 },
          ],
        },
      },
      antigravity: {
        quota: {
          windows: [
            { group: 'Gemini Models', window: '5h', windowMinutes: 300, pool: 'antigravity-gemini-5h', percentRemaining: 70 },
            { group: 'Gemini Models', window: 'weekly', windowMinutes: 10080, pool: 'antigravity-gemini-weekly', percentRemaining: 55 },
          ],
        },
      },
    },
  });
  assert.deepEqual(
    result.rings.map(r => r.label),
    ['Codex', 'Cursor·三方', 'Claude', 'Cursor', 'AGY·Gemini'],
  );
  assert.deepEqual(result.rings[0], {
    id: 'codex', label: 'Codex', value: 68.75, hasShort: true, shortValue: 87.5, pace: null, shortPace: null, lastChangedAt: 900,
  });
  assert.equal(result.rings[4].hasShort, true);
  assert.equal(result.rings[4].value, 55);
  assert.equal(result.rings[4].shortValue, 70);
});

test('taskbar payloads include Antigravity Hub and omit legacy Gemini Desktop readings', () => {
  const window = { windowMinutes: 10080, percentRemaining: 55 };
  const snapshot = { data: { antigravity: {
    planName: 'Pro',
    quota: { windows: [{ ...window, group: 'Gemini Models', window: 'weekly' }] },
    geminiDesktop: { planName: 'Google AI Pro', quota: { windows: [window] } },
  } } };
  assert.deepEqual(meterRows(snapshot).rows.map(row => row.label), ['AGY']);
  assert.deepEqual(meterRings(snapshot).rings.map(ring => ring.label), ['AGY·Gemini']);
});

test('createMeterPublisher re-sorts rings to the front on live percentage changes', () => {
  let cursorRem = 80;
  let codexUsed = 20;
  const snap = () => ({
    data: {
      quotaLastChangedAt: { 'cursor-models': 1000, 'codex-10080': 500 },
      cursorModels: { percentRemaining: cursorRem },
      codex: { quota: { windows: [{ windowMinutes: 10080, officialUsedPercent: codexUsed }] } },
    },
  });
  const publish = createMeterPublisher(snap);
  const payloads = [];
  const send = (line) => payloads.push(JSON.parse(line));
  publish(send, true);
  assert.equal(payloads[0].rings[0].id, 'cursor');
  codexUsed = 25.5;
  publish(send, true);
  assert.equal(payloads[1].rings[0].id, 'codex');
  assert.equal(payloads[1].rings[0].value, 74.5);
});

test('hides confirmed free plans but keeps exhausted paid plans and unknown plan statuses', () => {
  const now = 1_000_000;
  const exhausted = { windowMinutes: 10080, percentRemaining: 0, resetsAt: now + 60_000 };
  const data = {
    planName: 'Hobby', subscriptionKind: 'legacy',
    cursorModels: { percentRemaining: 0 },
    otherModels: { percentRemaining: 100, includedCents: { limit: 0 } },
    codex: { planName: 'Free', quota: { windows: [exhausted] } },
    devin: { planName: 'Free', quota: { windows: [exhausted, { ...exhausted, windowMinutes: 1440 }] } },
    antigravity: { planName: 'Google AI Free', quota: { windows: [{ ...exhausted, group: 'Gemini Models', window: 'weekly' }] } },
    claude: { planName: 'Claude Free', quota: { windows: [exhausted] } },
    kimi: { planName: 'Free Plan', quota: { windows: [exhausted] } },
    zcode: { planName: 'ZCode Free', quota: { windows: [exhausted] } },
  };
  assert.deepEqual(meterRings({ data }, now).rings, []);
  assert.deepEqual(meterRows({ data }, now).rows, []);
  const publish = createMeterPublisher(() => ({ data }));
  publish(line => {
    assert.deepEqual(JSON.parse(line).rings, []);
  }, true);
  const shared = { ...data, planName: 'Free', subscriptionKind: 'x-subscription', otherModels: null };
  assert.deepEqual(meterRings({ data: shared }, now).rings, []);
  const paid = {
    ...shared, planName: 'Plus',
    antigravity: { ...data.antigravity, planName: 'Google AI Plus' },
    codex: { ...data.codex, planName: 'Go' },
    devin: { ...data.devin, planName: 'Pro' },
    claude: { ...data.claude, planName: 'Claude Code' },
  };
  const paidRings = meterRings({ data: paid }, now).rings;
  assert.deepEqual(paidRings.map(r => r.id), ['cursor', 'codex', 'claude', 'agy:gemini-models', 'devin-10080', 'devin-1440']);
  assert.ok(paidRings.every(r => r.value === 0));
  assert.deepEqual(meterRings({ data: { planName: 'Free', codex: paid.codex } }, now).rings.map(r => r.id), ['codex']);
});

test('confirmed missing or ended subscriptions suppress still-current quota samples', () => {
  const now = 1_000_000;
  const window = { windowMinutes: 10080, percentRemaining: 10, resetsAt: now + 60_000 };
  const quota = { windows: [window] };
  const snapshot = { data: {
    planName: 'Cursor No Subscription', cursorModels: window, otherModels: window,
    codex: { planName: 'None', quota },
    claude: { planName: 'Claude Code（无套餐）', quota },
    antigravity: { planName: 'Antigravity no active plan', quota },
    kimi: { planName: 'Kimi Code', subscription: { planName: '套餐已过期' }, quota },
    devin: { planName: 'Pro', subscription: { planEnd: now }, quota },
  } };
  assert.deepEqual(meterRings(snapshot, now).rings, []);
  assert.deepEqual(meterRows(snapshot, now).rows, []);
  assert.deepEqual(meterRings(snapshot, now - 1).rings.map(r => r.id), ['devin-10080']);
  assert.deepEqual(meterRows(snapshot, now - 1).rows.map(r => r.label), ['Devin']);
});

test('ZCode hides a confirmed missing or expired plan and keeps independent live grants', () => {
  const now = 1_000_000;
  const empty = { coding: { noPaidPlan: true }, startPlan: { plans: [] } };
  const expired = { kind: 'token-bucket', models: ['glm-5.3'], totalTokens: 100, remainingTokens: 0, resetsAt: now };
  const eligible = { ...expired, resetsAt: now + 60_000 };
  const livePlan = { status: 'active', expiresAt: now + 60_000 };
  const zcode = (subscription, windows = []) => ({ data: { zcode: { subscription, quota: { windows } } } });
  const zRings = snapshot => meterRings(snapshot, now).rings.filter(r => r.id.startsWith('zcode'));
  const zRows = snapshot => meterRows(snapshot, now).rows.filter(r => r.label === 'ZCode');
  const paidWindow = { windowMinutes: 300, percentRemaining: 80, resetsAt: now + 60_000 };
  for (const snapshot of [zcode(empty), zcode({ coding: empty.coding }, [paidWindow]),
    zcode({ ...empty, startPlan: { plans: [{ ...livePlan, expiresAt: now }] } }, [expired, paidWindow]),
    zcode({ ...empty, startPlan: { plans: [{ ...livePlan, status: 'pending' }] } })]) {
    assert.deepEqual(zRings(snapshot), []);
    assert.deepEqual(zRows(snapshot), []);
  }
  const active = zcode({ ...empty, startPlan: { plans: [livePlan] } }, [eligible]);
  assert.deepEqual(zRings(active).map(r => [r.id, r.value]), [['zcode:glm-5-3', 0]]);
  assert.equal(zRows(active)[0].meters[0].value, 0);
  for (const snapshot of [zcode({ startPlan: empty.startPlan }), zcode({ ...empty, startPlan: { plans: [livePlan] } })]) {
    assert.deepEqual(zRings(snapshot).map(r => [r.id, r.value]), [['zcode', null]]);
    assert.equal(zRows(snapshot)[0].meters[0].value, null);
  }
  const freePlans = [{ ...livePlan, name: 'ZCode Start Plan' }, { ...livePlan, name: 'ZCode 1024 Dev Day' }];
  const freeBuckets = freePlans.map(plan => ({ ...eligible, planName: plan.name, remainingTokens: 75 }));
  const free = { ...empty, startPlan: { plans: freePlans } };
  assert.deepEqual(zRings(zcode(free, freeBuckets)), []);
  assert.deepEqual(zRows(zcode(free, freeBuckets)), []);
  const mixed = zcode({ ...free, startPlan: { plans: [...freePlans, { ...livePlan, name: 'Additional Token Card' }] } },
    [...freeBuckets, { ...eligible, planName: 'Additional Token Card' }]);
  assert.deepEqual(zRings(mixed).map(r => [r.id, r.value]), [['zcode:glm-5-3', 0]]);
  assert.equal(zRows(mixed)[0].meters[0].value, 0);
});

test('advancing pace is published without changing the ring order', (t) => {
  const hour = 3_600_000;
  const now = 1000 * hour;
  t.mock.method(Date, 'now', () => now);
  const publish = createMeterPublisher(() => ({ data: {
    quotaLastChangedAt: { 'codex-10080': 1000, 'cursor-models': 500 },
    billingCycleStart: now - hour,
    billingCycleEnd: now + 3 * hour,
    cursorModels: { percentRemaining: 80 },
    codex: { quota: { windows: [{ windowMinutes: 10080, percentRemaining: 70 }] } },
  } }));
  const results = [];
  const send = line => results.push(JSON.parse(line).rings);
  publish(send, true);
  Date.now.mock.mockImplementation(() => now + hour);
  publish(send, true);
  assert.deepEqual(results.map(rings => rings.slice(0, 2).map(r => r.id)), [['codex', 'cursor'], ['codex', 'cursor']]);
  assert.deepEqual(results.map(rings => rings[1].pace), [75, 50]);
  assert.deepEqual(results.map(rings => rings[1].lastChangedAt), [500, 500]);
});

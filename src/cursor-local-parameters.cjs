const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { accountKey, modelName } = require('./cursor-subscription.cjs');

const MAX_GAP = 2000;
const RETENTION = 30 * 60_000;
const hash = value => createHash('sha256').update(value).digest('hex');
function selection(config) {
  const models = config?.selectedModels;
  if (!Array.isArray(models) || models.length !== 1) return null;
  const selected = models[0];
  const model = modelName(selected?.modelId);
  if (!/^[a-z\d._-]{1,128}$/i.test(model) || ['unknown', 'default', 'auto'].includes(model)) return null;
  const params = selected.parameters;
  if (!Array.isArray(params)) return null;
  const speeds = params.filter(p => ['fast', 'speed'].includes(p.id)).map(p => {
    if (p.id === 'fast' && ['true', 'false'].includes(p.value)) return p.value === 'true';
    if (p.id === 'speed' && ['fast', 'default'].includes(p.value)) return p.value === 'fast';
    return null;
  });
  if (!speeds.length || speeds.some(s => s == null || s !== speeds[0])) return null;
  const effort = params.find(p => p.id === 'reasoning_effort')?.value;
  const context = params.find(p => p.id === 'context')?.value;
  return { model, fast: speeds[0],
    effort: /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(effort || '') ? effort : null,
    context: /^\d+[km]$/i.test(context || '') ? context : null };
}

// SQL projects metadata only. Neither conversation bodies nor raw credentials
// leave this reader. The JWT is used exclusively to derive the account hash.
function projectFrame(db, now) {
  let expires = Infinity;
  const token = db.prepare("SELECT value FROM ItemTable WHERE key='cursorAuth/accessToken'").get()?.value;
  const claims = JSON.parse(Buffer.from(String(token || '').split('.')[1] || '', 'base64url').toString('utf8'));
  const account = accountKey(claims.sub);
  const globalConfig = db.prepare(`SELECT json_extract(value,'$.aiSettings.modelConfig.composer') config
    FROM ItemTable WHERE key=? AND json_valid(value)`)
    .get('src.vs.platform.reactivestorage.browser.reactiveStorageServiceImpl.persistentStorage.applicationUser')?.config;
  const globalParameters = globalConfig ? selection(JSON.parse(globalConfig)) : null;
  const headers = db.prepare('SELECT composerId,createdAt,lastUpdatedAt FROM composerHeaders ORDER BY lastUpdatedAt DESC LIMIT 64').all();
  const config = db.prepare(`SELECT json_extract(value,'$.modelConfig') config,
    json_extract(value,'$.status') status,json_extract(value,'$.latestChatGenerationUUID') latestGeneration,
    json_extract(value,'$.chatGenerationUUID') generation FROM cursorDiskKV WHERE key=? AND json_valid(value)`);
  const bubbles = db.prepare(`SELECT json_extract(value,'$.bubbleId') bubble,
    json_extract(value,'$.requestId') request, json_extract(value,'$.type') type,
    json_extract(value,'$.createdAt') created, json_extract(value,'$.startedAtMs') started,
    json_extract(value,'$.completedAtMs') completed, json_type(value,'$.toolFormerData') toolType,
    json_type(value,'$.thinking') thinkingType,
    json_extract(value,'$.modelInfo.modelName') model
    FROM cursorDiskKV WHERE key>=? AND key<? AND json_valid(value)`);
  const composers = headers.map(h => {
    const composer = hash(`cursor-composer:${h.composerId}`);
    const metadata = config.get(`composerData:${h.composerId}`);
    const raw = metadata?.config;
    const generation = metadata?.latestGeneration || metadata?.generation;
    const prefix = `bubbleId:${h.composerId}:`;
    // Dormant conversations still establish a parameter baseline for their
    // next submission; only recently active headers need bubble projection.
    const rows = (Number(h.lastUpdatedAt) >= now - RETENTION ? bubbles.all(prefix, `${prefix}\uffff`) : []).map(b => ({
      key: hash(`cursor-bubble:${b.bubble}`),
      requestKey: b.request ? hash(`cursor-turn:${account}:${b.request}`) : null,
      type: b.type, at: b.type === 1 ? Date.parse(b.created) : Number(b.started) || Date.parse(b.created),
      completedAt: b.completed == null ? null : Number(b.completed),
      isTool: b.toolType != null && b.toolType !== 'null',
      isThinking: b.thinkingType != null && b.thinkingType !== 'null',
      model: b.model ? modelName(b.model) : null,
    })).filter(b => {
      if (!Number.isFinite(b.at) || b.at < now - RETENTION) return false;
      if (b.at > now) { expires = Math.min(expires, b.at); return false; }
      // A header or bubble can age out without a database write.
      expires = Math.min(expires, b.at + RETENTION + 1, Number(h.lastUpdatedAt) + RETENTION + 1);
      return true;
    });
    return { composer, createdAt: Number(h.createdAt), parameters: raw ? selection(JSON.parse(raw)) : null, bubbles: rows,
      status: ['generating','completed','aborted','error'].includes(metadata?.status) ? metadata.status : null,
      generationKey: generation ? hash(`cursor-turn:${account}:${generation}`) : null };
  });
  return { frame: { account, composers, globalParameters }, expires };
}

// data_version is meaningful only across reads on the same connection. Hold
// no read transaction between samples so Cursor can checkpoint its WAL.
function createFrameReader(file = process.env.CURSOR_STATE_DB || path.join(process.env.APPDATA || '', 'Cursor/User/globalStorage/state.vscdb')) {
  let db, identity, cached;
  function close() {
    cached = null;
    db?.close();
    db = null;
  }
  function read(now) {
    try {
      const stat = fs.statSync(file, { bigint: true });
      const key = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
      if (!db || key !== identity) {
        close();
        db = new DatabaseSync(file, { readOnly: true });
        db.exec('PRAGMA busy_timeout=100');
        identity = key;
      }
      db.exec('BEGIN');
      const version = db.prepare('PRAGMA data_version').get().data_version;
      if (!cached || cached.version !== version || now < cached.at || now >= cached.expires) {
        cached = { ...projectFrame(db, now), version, at: now };
      }
      db.exec('COMMIT');
      return cached.frame;
    } catch {
      close();
      throw new Error('Cursor 参数采样暂不可用');
    }
  }
  return { read, close };
}

function readFrame(now, file) {
  const reader = createFrameReader(file);
  try { return reader.read(now); } finally { reader.close(); }
}

class ParameterObserver {
  constructor(history, { reader = readFrame, clock = Date.now } = {}) {
    this.history = history; this.reader = reader; this.clock = clock;
    this.ranges = new Map(); this.globalRanges = []; this.activeStreams = new Map(); this.account = null; this.lastAt = null;
  }
  tick() {
    const now = this.clock();
    let frame;
    try { frame = this.reader(now); } catch { this.reset(); return false; }
    if (!frame.account) { this.reset(); return false; }
    if (frame.account !== this.account || this.lastAt == null || now <= this.lastAt || now - this.lastAt > MAX_GAP) this.reset();
    this.account = frame.account; this.lastAt = now;
    this.globalRanges = this.advance(this.globalRanges, frame.globalParameters || null, now);
    const history = typeof this.history === 'function' ? this.history() : this.history;
    const present = new Set(frame.composers.map(c => c.composer));
    for (const key of this.ranges.keys()) if (!present.has(key)) this.ranges.delete(key);
    for (const key of this.activeStreams.keys()) if (!present.has(key)) this.activeStreams.delete(key);
    for (const c of frame.composers) {
      const ranges = this.advance(this.ranges.get(c.composer) || [], c.parameters, now);
      this.ranges.set(c.composer, ranges);
      const humans = c.bubbles.filter(b => b.type === 1 && b.requestKey).sort((a,b) => a.at-b.at);
      for (let i = 0; i < humans.length; i++) {
        const human = humans[i];
        // Both sides of the submission must have the same explicit parameters.
        // Starting/restarting the widget never interprets an older turn using
        // the conversation's last settings. Delayed SQLite writes can use the
        // already observed timeline, but never an unobserved historical gap.
        const range = ranges.find(r => r.start < human.at && r.end >= human.at && r.parameters?.model === human.model)
          || this.globalRanges.find(r => i === 0 && now - human.at <= MAX_GAP && c.createdAt >= r.start && c.createdAt <= human.at
            && human.at - c.createdAt <= MAX_GAP && r.start < human.at && r.end >= human.at
            && r.parameters?.model === human.model && r.signature === JSON.stringify(c.parameters));
        if (range) history.db.prepare(`INSERT OR IGNORE INTO cursor_local_turns
          (account_key,turn_key,composer_key,timestamp,model,fast,effort,context,observed_at)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(frame.account, human.requestKey, c.composer, human.at,
            range.parameters.model, range.parameters.fast ? 1 : 0, range.parameters.effort, range.parameters.context, now);
        const saved = history.db.prepare('SELECT * FROM cursor_local_turns WHERE account_key=? AND turn_key=? AND composer_key=?')
          .get(frame.account, human.requestKey, c.composer);
        if (!saved) continue;
        const next = humans[i+1]?.at ?? Infinity;
        for (const bubble of c.bubbles) {
          if (bubble.type !== 2 || bubble.at < human.at || bubble.at >= next) continue;
          history.db.prepare(`INSERT OR IGNORE INTO cursor_local_calls (account_key,call_key,turn_key,timestamp)
            VALUES (?,?,?,?)`).run(frame.account, bubble.key, human.requestKey, bubble.at);
          // Explicit response completion metadata is safe even after a delayed
          // write, because this turn already has immutable submission evidence.
          if (!bubble.isTool && !bubble.isThinking && Number.isFinite(bubble.completedAt)
            && bubble.completedAt >= bubble.at && bubble.completedAt <= now) {
            this.saveInterval(history, frame.account, {callKey:bubble.key,turnKey:human.requestKey,
              start:bubble.at,end:bubble.completedAt});
            // Exact completion supersedes any earlier observation of a stale
            // "generating" status; do not match bills after the response ended.
            history.db.prepare(`UPDATE cursor_local_call_intervals SET end_timestamp=MIN(end_timestamp,?)
              WHERE account_key=? AND call_key=? AND end_timestamp>?`)
              .run(bubble.completedAt,frame.account,bubble.key,bubble.completedAt);
          }
        }
      }
      this.observeStream(history, frame.account, c, humans, now);
    }
    return true;
  }
  saveInterval(history, account, stream) {
    history.db.prepare(`INSERT INTO cursor_local_call_intervals
      (account_key,call_key,turn_key,start_timestamp,end_timestamp) VALUES (?,?,?,?,?)
      ON CONFLICT(account_key,call_key,start_timestamp) DO UPDATE
      SET end_timestamp=excluded.end_timestamp
      WHERE excluded.end_timestamp>cursor_local_call_intervals.end_timestamp`)
      .run(account,stream.callKey,stream.turnKey,stream.start,stream.end);
  }
  observeStream(history, account, c, humans, now) {
    const previous = this.activeStreams.get(c.composer);
    const bubble = c.bubbles.filter(b=>b.type===2).sort((a,b)=>a.at-b.at).at(-1);
    const human = bubble ? humans.filter(h=>h.at<=bubble.at).at(-1) : null;
    const saved = human && history.db.prepare(`SELECT 1 FROM cursor_local_turns
      WHERE account_key=? AND composer_key=? AND turn_key=?`).get(account,c.composer,human.requestKey);
    const sameTurn = saved && (!c.generationKey || c.generationKey === human.requestKey);
    const eligible = bubble && !bubble.isTool && !bubble.isThinking && sameTurn;
    const finished = bubble && Number.isFinite(bubble.completedAt) && bubble.completedAt <= now;
    if (eligible && !finished && c.status === 'generating' && c.generationKey) {
      const stream = previous?.callKey === bubble.key && previous?.turnKey === human.requestKey
        ? {...previous,end:now} : {callKey:bubble.key,turnKey:human.requestKey,start:now,end:now};
      this.saveInterval(history,account,stream);this.activeStreams.set(c.composer,stream);
    } else {
      // A live-to-finished transition closes only the stream observed in this
      // process. Startup, account changes, gaps and failures cannot synthesize
      // an interval from a historical bubble to the present moment.
      if (eligible && !finished && previous?.callKey === bubble.key && previous?.turnKey === human.requestKey
        && ['completed','aborted','error'].includes(c.status)) this.saveInterval(history,account,{...previous,end:now});
      this.activeStreams.delete(c.composer);
    }
  }
  advance(ranges, parameters, now) {
    const result = ranges.filter(r=>r.end >= now - RETENTION), signature = JSON.stringify(parameters);
    const last = result.at(-1);
    if (last && last.signature === signature) last.end = now;
    else result.push({start:now,end:now,signature,parameters});
    return result;
  }
  reset() { this.ranges.clear(); this.globalRanges = []; this.activeStreams.clear(); this.account = null; this.lastAt = null; }
}

function evidenceForEvent(history, event) {
  if (event.source !== 'cursor' || !event.eventKey?.startsWith('cursor:v3:') || !event.accountKey || event.fastKnown) return null;
  const matches = history.db.prepare(`SELECT DISTINCT t.turn_key,t.model,t.fast,t.effort FROM cursor_local_turns t
    JOIN (SELECT turn_key FROM cursor_local_calls WHERE account_key=? AND timestamp BETWEEN ? AND ?
      UNION SELECT turn_key FROM cursor_local_call_intervals WHERE account_key=? AND ? BETWEEN start_timestamp AND end_timestamp
    ) candidates ON candidates.turn_key=t.turn_key WHERE t.account_key=? AND t.model=?`)
    .all(event.accountKey,event.timestamp-1000,event.timestamp+1000,event.accountKey,event.timestamp,event.accountKey,modelName(event.model));
  // A timestamp alone cannot distinguish concurrent conversations or devices.
  if (matches.length !== 1) return null;
  return { fast: matches[0].fast === 1, fastKnown: true, effort: matches[0].effort, tierSource: 'local-request-observed' };
}
function enrichEvent(history, event) {
  const existing = history.getEvent('cursor', event.eventKey);
  // Keep explicit confirmations and previously captured request evidence across
  // repeated server imports. Never downgrade them to today's unknown response.
  const evidence = existing?.accountKey === event.accountKey && existing.fastKnown
    ? { fast: existing.fast, fastKnown: true, effort: existing.effort, tierSource: existing.tierSource }
    : evidenceForEvent(history, event);
  return evidence && !event.fastKnown ? { ...event, ...evidence } : event;
}
module.exports = { ParameterObserver, selection, readFrame, createFrameReader, evidenceForEvent, enrichEvent, MAX_GAP };

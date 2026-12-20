// Optional local evidence for ephemeral Codex calls. Never persist transcripts,
// archive paths, account data, Hub payloads or synthetic quota observations.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { modelForEvent } = require("./codex-accounting.cjs");
const { priceEvent } = require("./pricing.cjs");

const checkpoint = "codex-extras-v1";
const hash = value => createHash("sha256").update(value).digest("hex");
const { codexOrigins: labels } = require("./identity.cjs");
const count = n => Number.isSafeInteger(n) && n >= 0;

function normalize({ kind, id, model, effort, tier, actualTier, timestamp, usage }) {
  if (!Object.hasOwn(labels, kind) || typeof id !== "string" || !id || !usage
      || !Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > 8640000000000000
      || typeof model !== "string" || !/^(?:gpt-|codex-|o[1-9])[a-z0-9._-]{1,64}$/i.test(model)) return null;
  const raw = usage.inputTokens ?? usage.input_tokens;
  const output = usage.outputTokens ?? usage.output_tokens;
  const cacheRead = usage.cachedInputTokens ?? usage.cached_input_tokens;
  const cacheWrite = usage.cacheWriteInputTokens ?? usage.cache_write_input_tokens ?? 0;
  const reasoning = usage.reasoningOutputTokens ?? usage.reasoning_output_tokens ?? usage.reasoning_tokens ?? 0;
  if (![raw, output, cacheRead, cacheWrite, reasoning].every(count) || !(raw + output)
      || raw < cacheRead + cacheWrite || output < reasoning) return null;
  const speed = actualTier ?? tier;
  const fast = ["priority", "fast"].includes(speed);
  const fastKnown = fast || ["default", "standard"].includes(speed);
  return {
    source: "codex", pool: "codex", eventKey: `codex:extra:${kind}:${hash(id)}`, timestamp,
    model: modelForEvent(model, timestamp),
    effort: typeof effort === "string" && /^(none|minimal|low|medium|high|xhigh|max)$/.test(effort) ? effort : null,
    fast, fastKnown, serviceTier: fastKnown ? speed : null,
    tierSource: fastKnown ? (actualTier ? "response" : "local-log") : null,
    input: raw - cacheRead - cacheWrite, output, cacheRead, cacheWrite, reasoning, count: 1,
  };
}

function stat(file) {
  const st = fs.statSync(file, { throwIfNoEntry: false });
  return st && [st.ino, st.size, st.mtimeMs, st.ctimeMs].join(":");
}

function readJson(file) {
  if (fs.statSync(file).size > 16 * 1024 * 1024) throw Error("Oversize metadata");
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

// Only parse metering and completion records, in bounded chunks. The text
// delta stream can be several orders of magnitude larger than the metadata.
function eachRecord(file, pattern, accept) {
  const fd = fs.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(256 * 1024);
    let pending = "", size;
    do {
      size = fs.readSync(fd, chunk);
      const lines = (pending + chunk.toString("latin1", 0, size)).split("\n");
      pending = size ? lines.pop() : "";
      if (pending.length > 16 * 1024 * 1024) throw Error("Oversize event");
      for (const line of lines) {
        if (!pattern.test(line)) continue;
        let row;
        try { row = JSON.parse(Buffer.from(line, "latin1").toString("utf8")); } catch { continue; }
        accept(row);
      }
    } while (size);
  } finally { fs.closeSync(fd); }
}

function benchmark(file, log, emit) {
  const data = readJson(file);
  const meta = data.metadata;
  if (meta?.backend !== "codex" || !Array.isArray(data.runs)) return;
  const times = new Map(), extra = new Map();
  const known = new Set(data.runs.map(r => r.thread_id));
  if (stat(log)) eachRecord(log, /"turn\/completed"|"thread\/tokenUsage\/updated"/, ({ message }) => {
    const p = message?.params;
    if (!p?.threadId) return;
    if (message.method === "turn/completed" && p.turn?.completedAt) {
      times.set(p.threadId, p.turn.completedAt * 1000);
    } else if (message.method === "thread/tokenUsage/updated" && !known.has(p.threadId)
        && p.tokenUsage?.last?.inputTokens) extra.set(p.threadId, p.tokenUsage.last);
  });
  function sample(run) {
    const thread = run.thread_id;
    if (!thread) return;
    emit({ kind: "speed", thread, id: thread, model: run.returned_model || run.model,
      usage: run.usage, effort: meta.effort, actualTier: run.actual_tier,
      tier: run.configured_tier ?? run.tier, timestamp: times.get(thread) || Date.parse(meta.finished_at) });
  }
  // TPS rejection does not imply free usage. Only match a failed trial if
  // its model and tier are unambiguous within this run.
  for (const run of data.runs) sample(run);
  if (extra.size === 1 && data.errors?.length === 1) {
    for (const [thread_id, usage] of extra) sample({ ...data.errors[0], thread_id, usage });
  }
}

function cliTurn(file, log, kind, emit) {
  const meta = readJson(file);
  const timestamp = Date.parse(meta.finished_at);
  if (!Number.isFinite(timestamp)) return;
  let thread, usage, turns = 0, starts = 0;
  eachRecord(log, /"thread\.started"|"turn\.completed"/, row => {
    if (row.type === "thread.started") { thread = row.thread_id; starts++; }
    if (row.type === "turn.completed") { usage = row.usage; turns++; }
  });
  if (thread && starts === 1 && turns === 1) emit({ kind, id: thread, thread, usage, timestamp,
    model: meta.orchestrator_model || meta.model, effort: meta.reasoning_effort, tier: meta.service_tier });
}

function hubTurns(file, emit) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    // Project only metering fields. The top-level usage mirrors the winning
    // attempt on newer versions and is the sole evidence on older versions.
    db.exec("PRAGMA query_only=ON; PRAGMA temp_store=MEMORY");
    const rows = db.prepare(`
      SELECT r.id, a.key AS idx,
        a.value ->> '$.model' AS model, a.value ->> '$.effort' AS effort,
        coalesce(a.value ->> '$.fast',r.body ->> '$.fast') AS fast,
        coalesce(a.value ->> '$.finished_at', r.body ->> '$.finished_at') AS finished,
        coalesce(a.value ->> '$.session_id', CASE WHEN a.value ->> '$.status'='succeeded'
          THEN r.body ->> '$.session_id' END) AS thread,
        CASE WHEN a.value ->> '$.usage.input_tokens' IS NOT NULL THEN a.value ->> '$.usage'
          WHEN a.value ->> '$.status'='succeeded' THEN r.body ->> '$.usage' END AS usage
      FROM runs r, json_each(CASE WHEN json_array_length(r.body,'$.attempts') > 0
        THEN r.body -> '$.attempts' ELSE json_array(json(r.body)) END) a
      WHERE a.value ->> '$.provider'='codex' AND a.value ->> '$.status' NOT IN ('running','skipped')
        AND r.body ->> '$.finished_at' IS NOT NULL`);
    for (const row of rows.iterate()) {
      if (!row.usage || !row.id) continue;
      emit({ kind: "hub", id: JSON.stringify([row.id, row.idx]), thread: row.thread, model: row.model,
        timestamp: Date.parse(row.finished), usage: JSON.parse(row.usage), effort: row.effort,
        tier: row.fast === 1 ? "priority" : row.fast === 0 ? "default" : null });
    }
  } finally { db.close(); }
}

function locations() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const projects = "G:/Codex Workspace/Projects";
  // An isolated profile (including tests and preview) must not inherit the
  // workstation's shared archives simply because the G: drive is mounted.
  const local = process.platform === "win32" && !process.env.NODE_TEST_CONTEXT && process.env.USERPROFILE
    && path.resolve(home) === path.resolve(process.env.USERPROFILE, ".codex");
  const speed = process.env.WIDGET_MODEL_SPEED_HOME || (local && path.join(projects, "ModelSpeed"));
  return {
    roots: [path.join(home, "benchmarks"), speed && path.join(speed, "runs")].filter(Boolean),
    jobs: speed && path.join(speed, "scheduler", "jobs"),
    cli: process.env.WIDGET_CODEX_EXEC_DIR || path.join(home, "exec-usage"),
    hub: process.env.WIDGET_CLI_HUB_DB || (local && path.join(projects, "AgentCLIHub/data/hub.sqlite")),
  };
}

function syncExtras(history, snapshot, paths = locations(), manual = []) {
  const previous = history.loadCache(checkpoint)?.value || {};
  const next = {}, events = new Map(), errors = [];
  const native = history.db.prepare("SELECT 1 FROM usage_events WHERE source='codex' AND event_key>=? AND event_key<? LIMIT 1");
  const exists = history.db.prepare("SELECT 1 FROM usage_events WHERE source='codex' AND event_key=?");
  let covered = 0, invalid = 0;
  function emit(input) {
    const event = normalize(input);
    if (!event) { invalid++; return; }
    if (input.thread && [`codex:v2:${input.thread}`, input.thread].some(prefix =>
      native.get(prefix + ":", prefix + ";"))) { covered++; return; }
    if (!events.has(event.eventKey) && !exists.get(event.eventKey)) events.set(event.eventKey, event);
  }
  function visit(kind, files, read) {
    try {
      const signature = files.map(stat);
      if (!signature[0]) return;
      const key = hash(kind + files[0]);
      const value = signature.join("|");
      if (previous[key] !== value) {
        const pending = [];
        read(row => pending.push(row));
        if (value !== files.map(stat).join("|")) return;
        for (const row of pending) emit(row);
      }
      next[key] = value;
    } catch { errors.push(labels[kind]); }
  }
  function folders(root, kind, action) {
    if (!root) return;
    try {
      if (!fs.existsSync(root)) return;
      for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
        if (dir.isDirectory()) action(path.join(root, dir.name));
      }
    } catch { errors.push(labels[kind]); }
  }
  function speed(dir) {
    const file = path.join(dir, "results.json"), log = path.join(dir, "events.jsonl");
    visit("speed", [file, log], accept => benchmark(file, log, accept));
  }
  function cli(dir, kind) {
    const file = path.join(dir, "status.json"), log = path.join(dir, "events.jsonl");
    visit(kind, [file, log], accept => cliTurn(file, log, kind, accept));
  }
  for (const root of paths.roots || []) folders(root, "speed", speed);
  folders(paths.jobs, "scheduler", dir => { speed(path.join(dir, "benchmark")); cli(dir, "scheduler"); });
  folders(paths.cli, "cli", dir => cli(dir, "cli"));
  if (paths.hub) visit("hub", [paths.hub, paths.hub + "-wal"], accept => hubTurns(paths.hub, accept));
  for (const row of manual) emit(row);
  const added = {};
  const priced = [...events.values()].map(event => {
    const kind = event.eventKey.split(":")[2];
    added[kind] = (added[kind] || 0) + 1;
    return { ...event, ...priceEvent(event, snapshot) };
  });
  if (priced.length || JSON.stringify(previous) !== JSON.stringify(next)) {
    history.db.exec("BEGIN IMMEDIATE");
    try {
      history.upsertEvents(priced, { transaction: false });
      history.saveCache(checkpoint, next);
      history.db.exec("COMMIT");
    } catch (error) { history.db.exec("ROLLBACK"); throw error; }
  }
  return { added, covered, invalid, errors: [...new Set(errors)] };
}

// HTTP quota notifications can trigger multiple pulls per second. Coalesce
// filesystem walks without delaying native Codex quota/session updates.
const checked = new WeakMap();
function refreshExtras(history, snapshot, now) {
  const last = checked.get(history);
  if (last && now >= last && now - last < 15000) return;
  const result = syncExtras(history, snapshot);
  if (!result.errors.length) checked.set(history, now);
  return result;
}

module.exports = { syncExtras, refreshExtras };

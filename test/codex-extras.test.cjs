const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DatabaseSync } = require("node:sqlite");
const { UsageHistory } = require("../src/history.cjs");
const { syncExtras } = require("../src/codex-extras.cjs");
const { builtInSnapshot } = require("../src/pricing.cjs");
const { exportUsageEvents } = require("../src/event-export.cjs");

const finished_at = "2026-11-25T10:00:00+08:00";
const model = "gpt-6.2-sol";
const usage = { inputTokens: 100, cachedInputTokens: 40, cacheWriteInputTokens: 5,
  outputTokens: 26, reasoningOutputTokens: 7 };
const cliUsage = { input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 5,
  output_tokens: 26, reasoning_output_tokens: 7 };
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "codex-extras-"));
  const history = new UsageHistory(":memory:");
  t.after(() => { history.close(); fs.rmSync(base, { recursive: true, force: true }); });
  const paths = { roots: [path.join(base, "runs")], jobs: path.join(base, "jobs"),
    cli: path.join(base, "cli"), hub: path.join(base, "hub.sqlite") };
  function write(name, value) {
    const file = path.join(base, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  }
  return { base, history, write, paths, sync: () => syncExtras(history, builtInSnapshot(), paths) };
}

test("a later cumulative notification cannot overwrite original usage across refreshes", t => {
  const { history } = fixture(t);
  const original = { source: "codex", model, timestamp: 5000, input: 150, output: 35,
    cacheRead: 20, cacheWrite: 0, reasoning: 4, eventKey: "codex:v2:test:170:20:35:205", fastKnown: false };
  history.upsertEvents([original]);
  history.upsertEvents([{ ...original, timestamp: 6000, input: 5, output: 1, cacheRead: 0, reasoning: 0 }]);
  const saved = history.getEvent("codex", original.eventKey);
  assert.deepEqual([saved.timestamp, saved.input, saved.output, saved.cacheRead, saved.reasoning], [5000, 150, 35, 20, 4]);
  history.upsertEvents([{ ...original, timestamp: 7000, fastKnown: true, fast: true, tierSource: "response" }]);
  assert.equal(history.getEvent("codex", original.eventKey).fast, true);
});

test("benchmarks, rejected TPS trials and launchers share Codex history, without replaying copies or quota", t => {
  const { base, history, write, sync } = fixture(t);
  const results = { metadata: { backend: "codex", finished_at, effort: "high", prompt: "private-text" },
    runs: [{ thread_id: "private-thread", model, usage, configured_tier: "priority", actual_tier: "default" }],
    errors: [{ model, tier: "priority" }] };
  const log = [
    { method: "turn/completed", params: { threadId: "private-thread", turn: { completedAt: 1795550000 } } },
    { method: "thread/tokenUsage/updated", params: { threadId: "rejected", tokenUsage: { last: usage } } },
  ].map(message => JSON.stringify({ message })).join("\n");
  write("jobs/one/benchmark/results.json", results);
  write("jobs/one/benchmark/events.jsonl", log);
  write("jobs/one/status.json", { finished_at, orchestrator_model: model, reasoning_effort: "high" });
  write("jobs/one/events.jsonl", [JSON.stringify({ type: "thread.started", thread_id: "launcher" }),
    JSON.stringify({ type: "turn.completed", usage: cliUsage })].join("\n"));
  assert.deepEqual(sync().added, { speed: 2, scheduler: 1 });
  write("runs/copy/results.json", results);
  write("runs/foreign/results.json", { ...results, metadata: { backend: "chat", finished_at },
    runs: [{ thread_id: "foreign", model, usage }] });
  assert.deepEqual(sync().added, {});
  const page = history.queryEvents({ sources: "codex", api: true, query: "测速" });
  assert.equal(page.total, 3);
  assert.equal(history.queryEvents({ query: "模型测速" }).total, 2);
  const native = page.events.find(e => e.tierSource === "response");
  assert.equal(native.timestamp, 1795550000000);
  assert.equal(native.fast, false);
  assert.equal(native.effort, "high");
  assert.ok(native.equivalentCostCents > 0);
  for (const e of page.events) {
    assert.deepEqual([e.input, e.cacheRead, e.cacheWrite, e.output, e.reasoning], [55, 40, 5, 26, 7]);
    assert.equal(e.billingAmount, null);
  }
  assert.equal(history.queryEvents({ query: "调度" }).events[0].fastKnown, false);
  assert.equal(history.getQuotaSamples({ source: "codex" }).length, 0);
  assert.doesNotMatch(JSON.stringify(page), /private-/);
  for (const kind of ["csv", "json"]) {
    const filePath = path.join(base, "export." + kind);
    assert.equal(exportUsageEvents(history, { filePath, kind, query: "模型测速" }).count, 2);
    assert.match(fs.readFileSync(filePath, "utf8"), /模型测速/);
  }
});

test("Hub uses per-attempt evidence or one legacy fallback, excluding native sessions and foreign providers", t => {
  const { paths, history, sync } = fixture(t);
  const db = new DatabaseSync(paths.hub);
  const attempt = { provider: "codex", model, status: "succeeded", fast: true, usage: cliUsage };
  try {
    db.exec("CREATE TABLE runs(id TEXT,body TEXT)");
    const write = db.prepare("INSERT INTO runs VALUES(?,?)");
    for (const [id, attempts] of Object.entries({
      one: [{ ...attempt, status: "failed" }, attempt], two: [{ ...attempt, usage: null }],
      native: [attempt], cursor: [{ ...attempt, provider: "cursor" }],
    })) write.run(id, JSON.stringify({ attempts, finished_at, usage: cliUsage, session_id: id, task: "private-text" }));
    write.run("legacy", JSON.stringify({ ...attempt, finished_at }));
  } finally { db.close(); }
  history.upsertEvents([{ source: "codex", model, timestamp: Date.parse(finished_at),
    eventKey: "codex:v2:native:100:40:26:126", input: 55, output: 26 }]);
  const result = sync();
  assert.deepEqual(result.added, { hub: 4 });
  assert.equal(result.covered, 1);
  assert.equal(history.queryEvents({ query: "cli hub" }).total, 4);
  assert.equal(history.queryEvents().total, 5);
  assert.deepEqual(sync().added, {});
});

test("single-turn ephemeral CLI evidence requires completion and deduplicates copied task directories", t => {
  const { write, history, sync } = fixture(t);
  const records = [{ type: "thread.started", thread_id: "trial" },
    { type: "turn.completed", usage: cliUsage }].map(row => JSON.stringify(row)).join("\n");
  write("cli/batch/status.json", { model });
  write("cli/batch/events.jsonl", records);
  assert.deepEqual(sync().added, {});
  write("cli/batch/status.json", { model, finished_at });
  write("cli/duplicate/status.json", { model, finished_at });
  write("cli/duplicate/events.jsonl", records);
  assert.deepEqual(sync().added, { cli: 1 });
  assert.equal(history.queryEvents({ query: "临时 CLI" }).total, 1);
});

test("partial archives retry and failed transactions cannot advance the checkpoint", t => {
  const { write, history, sync } = fixture(t);
  write("runs/test/results.json", "{");
  assert.deepEqual(sync().errors, ["模型测速"]);
  write("runs/test/results.json", { metadata: { backend: "codex", finished_at },
    runs: [{ model, thread_id: "test", usage }, { model, thread_id: "bad", usage: { ...usage, inputTokens: 1 } }] });
  history.db.exec("CREATE TRIGGER broken BEFORE INSERT ON usage_events BEGIN SELECT RAISE(ABORT,'failed'); END");
  assert.throws(sync, /failed/);
  history.db.exec("DROP TRIGGER broken");
  assert.deepEqual(sync().added, { speed: 1 });
  write("runs/test/results.json", "{");
  assert.deepEqual(sync().errors, ["模型测速"]);
  assert.equal(history.queryEvents().total, 1);
});

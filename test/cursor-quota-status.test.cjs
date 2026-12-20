const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { accountKey } = require("../src/cursor-subscription.cjs");
const {
  collectQuota, describePool, formatPool, interpretQuota, pickUsagePercent, quotaFromStatus,
} = require("../extensions/cursor-quota-status/quota.cjs");
const {
  accountKeyFromSubject, buildRequest, cursorFetch, readCursorSession,
} = require("../extensions/cursor-quota-status/client.cjs");

const now = Date.UTC(2026, 9, 20, 12);
const weekStart = Date.UTC(2026, 9, 14);
const weekEnd = weekStart + 7 * 86400000;
const monthEnd = weekEnd + 20 * 86400000;

function status(used = 125, budget = 5000) {
  return {
    availability: "available",
    weeklyIncludedStatus: { status: "metered" },
    weeklyIncludedUsage: {
      usedCents: used, budgetCents: budget,
      periodStart: new Date(weekStart).toISOString(),
      resetsAt: new Date(weekEnd).toISOString(),
    },
  };
}
function legacyPlan() {
  return { isMerged: false, planInfo: { planName: "Pro", billingCycleEnd: monthEnd }, email: "secret@example.invalid" };
}
function mergedPlan() {
  return {
    isMerged: true,
    planInfo: {
      planName: "X Premium", billingCycleEnd: monthEnd,
      includedUsagePeriod: "INCLUDED_USAGE_PERIOD_WEEKLY",
      includedUsageResetsAt: weekEnd,
    },
    email: "secret@example.invalid",
  };
}

test("legacy Cursor login shows both pools as remaining percents with a bar", () => {
  const view = interpretQuota({
    plan: legacyPlan(),
    summary: { individualUsage: { plan: { autoPercentUsed: 25.1, apiPercentUsed: 10 } }, email: "secret@example.invalid" },
    period: { planUsage: { autoPercentUsed: 25.125, apiPercentUsed: "10.0" } },
    status: status(),
  }, now);
  assert.equal(view.kind, "legacy");
  assert.equal(view.pools.length, 2);
  assert.equal(view.pools[0].used, 25.125);
  assert.equal(view.pools[0].remaining, 74.88);
  assert.equal(view.pools[1].remaining, 90);
  assert.equal(formatPool(view.pools[0]), "一方 74.88% [███████░░░]");
  assert.equal(formatPool(view.pools[1]), "三方 90.00% [█████████░]");
  assert.equal(view.pools[0].resetsAt, monthEnd);
  assert.doesNotMatch(JSON.stringify(view), /secret@example|usedCents|accessToken/);
  assert.match(describePool(view.pools[0]), /Cursor 一方模型/);
  assert.match(describePool(view.pools[0]), /进度条表示剩余比例/);
  assert.doesNotMatch(describePool(view.pools[1], { stale: true }), /secret@example/);
  assert.match(describePool(view.pools[1], { stale: true }), /仍显示上次成功结果/);
});

test("missing percents stay unknown and zero remains a full bar", () => {
  assert.equal(pickUsagePercent(null, undefined), null);
  const view = interpretQuota({
    plan: legacyPlan(),
    summary: { individualUsage: { plan: { autoPercentUsed: 0 } } },
    period: null,
  }, now);
  assert.equal(view.pools[0].remaining, 100);
  assert.equal(formatPool(view.pools[0]), "一方 100.00% [██████████]");
  assert.equal(view.pools[1].remaining, null);
  assert.equal(formatPool(view.pools[1]), "三方 未知");
  assert.equal(formatPool(interpretQuota({
    plan: legacyPlan(),
    summary: { isUnlimited: true, individualUsage: { plan: {} } },
    period: {},
  }, now).pools[0]), "一方 无限");
  const exhausted = interpretQuota({
    plan: legacyPlan(),
    summary: { individualUsage: { plan: { autoPercentUsed: 104, apiPercentUsed: 99.99 } } },
    period: null,
  }, now);
  assert.equal(exhausted.pools[0].remaining, 0);
  assert.equal(formatPool(exhausted.pools[0]), "一方 0.00% [░░░░░░░░░░]");
  assert.equal(formatPool(exhausted.pools[1]), "三方 0.01% [█░░░░░░░░░]");
});

test("X weekly subscription shows only the first-party pool from the server ledger", () => {
  const view = interpretQuota({
    plan: mergedPlan(),
    summary: { individualUsage: { plan: { autoPercentUsed: 80, apiPercentUsed: 99 } } },
    period: { planUsage: { autoPercentUsed: 10, apiPercentUsed: 99 } },
    status: status(),
  }, now);
  assert.equal(view.kind, "x-subscription");
  assert.deepEqual(view.pools.map((pool) => pool.id), ["first"]);
  assert.equal(view.pools[0].used, 2.5);
  assert.equal(view.pools[0].remaining, 97.5);
  assert.equal(view.pools[0].resetsAt, weekEnd);
  assert.equal(formatPool(view.pools[0]), "一方 97.50% [██████████]");
  assert.match(describePool(view.pools[0]), /X 自家模型池/);
  const weeklyOnly = interpretQuota({
    plan: { planInfo: { includedUsagePeriod: "INCLUDED_USAGE_PERIOD_WEEKLY", includedUsageResetsAt: weekEnd } },
    summary: null,
    period: { planUsage: { autoPercentUsed: 10, apiPercentUsed: 40 } },
    status: { availability: "identity_unlinked" },
  }, now);
  assert.equal(weeklyOnly.pools.length, 1);
  assert.equal(weeklyOnly.pools[0].remaining, 90);
  assert.equal(quotaFromStatus(status(0)).usedPercent, 0);
  assert.equal(quotaFromStatus(status(10, 0)), null);
  assert.throws(() => interpretQuota({
    plan: mergedPlan(), summary: null, period: {}, status: { availability: "unavailable" },
  }, now), /共享周额度暂不可用/);
});

test("quota requests follow the plan type and never keep response secrets in errors", async () => {
  const calls = [];
  const legacy = await collectQuota({ accessToken: "synthetic" }, async (_auth, method, url) => {
    calls.push(`${method} ${url}`);
    if (url.endsWith("GetPlanInfo")) return legacyPlan();
    if (url.endsWith("usage-summary")) return { individualUsage: { plan: { autoPercentUsed: 20, apiPercentUsed: 40 } } };
    if (url.endsWith("GetCurrentPeriodUsage")) return { planUsage: { autoPercentUsed: 20, apiPercentUsed: 40 } };
    throw new Error("unexpected");
  }, now);
  assert.equal(legacy.pools[0].remaining, 80);
  assert.equal(legacy.pools[1].remaining, 60);
  assert.equal(calls.some((call) => call.includes("usage-status")), false);

  const mergedCalls = [];
  const merged = await collectQuota({}, async (_auth, method, url) => {
    mergedCalls.push(url);
    if (url.endsWith("GetPlanInfo")) return mergedPlan();
    if (url.includes("usage-status")) return status();
    if (url.endsWith("GetCurrentPeriodUsage")) throw new Error("down");
    return null;
  }, now);
  assert.equal(merged.pools.length, 1);
  assert.equal(merged.pools[0].remaining, 97.5);
  assert.equal(mergedCalls.filter((url) => url.includes("usage-status")).length, 1);
  await assert.rejects(collectQuota({}, async (_auth, method, url) => {
    if (url.endsWith("GetPlanInfo")) return legacyPlan();
    throw new Error("down");
  }), /额度查询失败/);
  await assert.rejects(collectQuota({}, async () => { throw new Error("down"); }), /套餐查询失败/);
});

test("local session reads the login token without treating a quoted cell as logged out", () => {
  const payload = Buffer.from(JSON.stringify({ sub: "auth0|synthetic-user" })).toString("base64url");
  const token = `eyJhbGciOiJub25lIn0.${payload}.signature`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cursor-quota-status-"));
  const dbPath = path.join(dir, "state.vscdb");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE ItemTable (key TEXT, value TEXT)");
  db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run("cursorAuth/accessToken", JSON.stringify(token));
  db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run("cursorAuth/cachedEmail", "secret@example.invalid");
  db.close();
  const session = readCursorSession(dbPath);
  assert.equal(session.accessToken, token);
  assert.equal(session.userId, "synthetic-user");
  assert.equal(session.accountKey, accountKey("auth0|synthetic-user"));
  assert.equal(session.accountKey, accountKeyFromSubject("synthetic-user"));
  assert.equal(JSON.stringify(session).includes("secret@example"), false);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.throws(() => readCursorSession(path.join(dir, "missing.vscdb")), /未找到 Cursor 登录数据/);
});

test("quota requests stay on Cursor hosts and errors omit response bodies", async () => {
  const auth = { accessToken: "synthetic-token", userId: "synthetic-user" };
  const dashboard = buildRequest(auth, "GET", "https://cursor.com/api/usage-summary");
  assert.equal(dashboard.init.headers.Cookie, "WorkosCursorSessionToken=synthetic-user%3A%3Asynthetic-token");
  assert.equal(dashboard.init.redirect, "error");
  const connect = buildRequest(auth, "POST", "https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo", {});
  assert.equal(connect.init.headers.Authorization, "Bearer synthetic-token");
  assert.equal(connect.init.headers["Connect-Protocol-Version"], "1");
  assert.equal(connect.init.body, "{}");
  for (const url of ["http://cursor.com/api/usage-summary", "https://evil.example/api", "https://user:pass@cursor.com/api", "https://cursor.com:444/api"]) {
    assert.throws(() => buildRequest(auth, "GET", url), /不受信任/);
  }
  await assert.rejects(cursorFetch(auth, "GET", "https://cursor.com/api/usage-summary", undefined, async () => ({
    ok: false, status: 500, text: async () => JSON.stringify({ accessToken: "should-not-leak", email: "secret@example.invalid" }),
  })), (error) => {
    assert.match(error.message, /500/);
    assert.doesNotMatch(error.message, /should-not-leak|secret@example/);
    return true;
  });
  await assert.rejects(cursorFetch(auth, "GET", "https://cursor.com/api/usage-summary", undefined, async () => {
    throw new Error("socket hang up token=synthetic-token");
  }), /网络查询失败或超时/);
});

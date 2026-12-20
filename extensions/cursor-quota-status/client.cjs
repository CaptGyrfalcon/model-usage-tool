"use strict";

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function stateDbPath() {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  return path.join(appData, "Cursor", "User", "globalStorage", "state.vscdb");
}

function decodeJwtPayload(token) {
  const payload = String(token || "").split(".")[1];
  if (!payload) throw new Error("Cursor 登录身份不可用");
  try {
    const padded = payload + "=".repeat((4 - (payload.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, "base64url").toString("utf8"));
  } catch {
    throw new Error("Cursor 登录身份不可用");
  }
}

function accountKeyFromSubject(subject) {
  const id = String(subject || "").split("|").pop();
  if (!id) throw new Error("Cursor 登录身份不可用");
  return createHash("sha256").update(`cursor-account:${id}`).digest("hex").slice(0, 24);
}

function tokenFromCell(value) {
  let text = Buffer.isBuffer(value) ? value.toString("utf8") : String(value ?? "");
  text = text.replace(/^\uFEFF/, "").trim();
  if (text.startsWith('"')) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === "string") text = parsed;
    } catch { /* The cell is already the raw token. */ }
  }
  if (text.split(".").length !== 3) throw new Error("Cursor 未登录");
  return text;
}

function readCursorSession(dbPath = stateDbPath()) {
  if (!fs.existsSync(dbPath)) throw new Error("未找到 Cursor 登录数据");
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require("node:sqlite"));
  } catch {
    throw new Error("当前环境无法读取 Cursor 登录数据");
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM ItemTable WHERE key = ?").get("cursorAuth/accessToken");
    if (!row) throw new Error("Cursor 未登录");
    const accessToken = tokenFromCell(row.value);
    const claims = decodeJwtPayload(accessToken);
    const sub = String(claims.sub || "");
    const userId = sub.includes("|") ? sub.split("|").pop() : sub;
    if (!userId) throw new Error("Cursor 登录身份不可用");
    return { accessToken, userId, accountKey: accountKeyFromSubject(sub) };
  } finally {
    db.close();
  }
}

function buildRequest(auth, method, url, body) {
  const target = new URL(url);
  if (target.protocol !== "https:" || !["cursor.com", "api2.cursor.sh"].includes(target.hostname)
    || target.username || target.password || target.port) {
    throw new Error("Cursor 请求地址不受信任");
  }
  const headers = {
    "User-Agent": BROWSER_UA,
    Origin: "https://cursor.com",
    Referer: "https://cursor.com/dashboard",
  };
  if (target.hostname === "api2.cursor.sh") {
    headers.Authorization = `Bearer ${auth.accessToken}`;
    headers["Connect-Protocol-Version"] = "1";
    headers["Content-Type"] = "application/json";
  } else {
    headers.Cookie = `WorkosCursorSessionToken=${encodeURIComponent(auth.userId)}%3A%3A${auth.accessToken}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
  }
  return {
    url,
    init: {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  };
}

async function cursorFetch(auth, method, url, body, fetchImpl = globalThis.fetch) {
  const request = buildRequest(auth, method, url, body);
  let response;
  try {
    response = await fetchImpl(request.url, request.init);
  } catch {
    throw new Error("Cursor 网络查询失败或超时");
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    if (response.ok) throw new Error("Cursor 返回格式无效");
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error("Cursor 登录已失效，请重新登录");
    throw new Error(`Cursor 额度查询失败（${response.status}）`);
  }
  return data;
}

module.exports = {
  accountKeyFromSubject,
  buildRequest,
  cursorFetch,
  readCursorSession,
  stateDbPath,
  tokenFromCell,
};

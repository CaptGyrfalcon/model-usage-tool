"use strict";

const vscode = require("vscode");
const { collectQuota, describePool, formatPool } = require("./quota.cjs");
const { cursorFetch, readCursorSession } = require("./client.cjs");

const REFRESH_MS = 60_000;

function backgroundFor(pool) {
  if (!pool || pool.unlimited || pool.remaining == null) return undefined;
  if (pool.remaining <= 5) return new vscode.ThemeColor("statusBarItem.errorBackground");
  if (pool.remaining <= 20) return new vscode.ThemeColor("statusBarItem.warningBackground");
  return undefined;
}

function activate(context) {
  const firstItem = vscode.window.createStatusBarItem("cursorQuota.first", vscode.StatusBarAlignment.Right, 120);
  const thirdItem = vscode.window.createStatusBarItem("cursorQuota.third", vscode.StatusBarAlignment.Right, 110);
  firstItem.name = "Cursor 一方模型剩余额度";
  thirdItem.name = "Cursor 三方模型剩余额度";
  firstItem.command = "cursorQuotaStatus.refresh";
  thirdItem.command = "cursorQuotaStatus.refresh";
  let last = null;
  let pending = null;

  function paint(item, pool, stale) {
    item.text = formatPool(pool);
    item.tooltip = describePool(pool, { stale });
    item.backgroundColor = backgroundFor(pool);
    item.accessibilityInformation = { label: describePool(pool, { stale }), role: "button" };
    item.show();
  }

  function showMessage(text, tooltip) {
    firstItem.text = text;
    firstItem.tooltip = tooltip;
    firstItem.backgroundColor = undefined;
    firstItem.accessibilityInformation = { label: tooltip, role: "button" };
    firstItem.show();
    thirdItem.hide();
  }

  function render(state) {
    const pools = state.view.pools;
    paint(firstItem, pools.find((pool) => pool.id === "first"), state.stale);
    const third = pools.find((pool) => pool.id === "third");
    if (third) paint(thirdItem, third, state.stale);
    else thirdItem.hide();
  }

  async function refresh() {
    if (pending) return pending;
    pending = (async () => {
      let session;
      try {
        session = readCursorSession();
      } catch (error) {
        last = null;
        showMessage("额度 未知", error.message || "Cursor 未登录");
        return;
      }
      if (last && last.accountKey !== session.accountKey) last = null;
      try {
        const view = await collectQuota(session, cursorFetch);
        last = { accountKey: session.accountKey, view, stale: false };
        render(last);
      } catch (error) {
        if (last && last.accountKey === session.accountKey) {
          last = { ...last, stale: true };
          render(last);
          return;
        }
        showMessage("额度 未知", error.message || "Cursor 额度查询失败");
      }
    })().finally(() => { pending = null; });
    return pending;
  }

  showMessage("额度 …", "正在读取剩余额度");
  const timer = setInterval(() => { refresh(); }, REFRESH_MS);
  context.subscriptions.push(
    firstItem,
    thirdItem,
    vscode.commands.registerCommand("cursorQuotaStatus.refresh", () => { refresh(); }),
    { dispose: () => clearInterval(timer) },
  );
  refresh();
}

function deactivate() {}

module.exports = { activate, deactivate };

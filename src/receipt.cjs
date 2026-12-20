const ReceiptModel = require("./renderer/receipt-model.js");
// Read a local calendar period from one SQLite snapshot; never reprice history.
function dayBounds(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new Error("请选择有效日期");
  const [year, month, day] = date.split("-").map(Number);
  const start = new Date(year, month - 1, day);
  if (start.getFullYear() !== year || start.getMonth() !== month - 1 || start.getDate() !== day) throw new Error("日期无效");
  return { start: +start, end: +new Date(year, month - 1, day + 1) };
}

function getReceipt(history, { date, source = "all", period = "day", ...options } = {}) {
  const { start, end } = ReceiptModel.range(date, period);
  if (!["all", "cursor", "codex", "claude", "deepseek", "devin", "kimi", "zcode", "antigravity"].includes(source)) throw new Error("数据来源无效");
  history.prepareApiPrices();
  const cost = "json_extract(api_price, '$.equivalentCostCents')";
  const rows = history.db.prepare(`SELECT source, model, effort, fast,
    SUM(request_count) AS count, SUM(input_tokens) AS input, SUM(output_tokens) AS output,
    SUM(cache_read_tokens) AS cacheRead, SUM(cache_write_tokens) AS cacheWrite,
    SUM(${cost}) AS costCents,
    SUM(CASE WHEN ${cost} IS NULL THEN request_count ELSE 0 END) AS unpriced
    FROM usage_events WHERE timestamp >= ? AND timestamp < ?
    ${source === "all" ? "" : "AND source = ?"}
    GROUP BY source, model, effort, fast ORDER BY SUM(${cost}) DESC, source, model
  `).all(start, end, ...(source === "all" ? [] : [source]));
  const result = ReceiptModel.build(rows, { date, source, period, ...options });
  result.costNote = "按官方 API 价格计算 · 仅汇总已计价请求";
  if (rows.some((row) => row.source === "deepseek" && row.costCents != null)) result.costNote += " · DeepSeek 按消费日汇率换算";
  return result;
}

module.exports = { dayBounds, getReceipt };

// Drawing stays off the UI thread; terminating this worker cancels every drawing stage.
importScripts("model-display.js", "receipt-model.js");
const money = (cents) => cents == null ? "未计价" : `US$${(cents / 100).toFixed(2)}`;
const tokens = (n) => n >= 10000 ? `${(n / 10000).toFixed(2)}万` : n.toLocaleString("zh-CN");
const provider = ReceiptModel.provider;
const serif = '"Sitka Display", "Palatino Linotype", "Georgia", "FZCuHeiSongS-B-GB", "Songti SC", "SimSun", serif';
const sans = '"DIN Next LT Pro", "Bahnschrift", "MiSans", "DengXian", "Microsoft YaHei Light", sans-serif';
const mono = '"Cascadia Mono Light", "Consolas", "DengXian", "Microsoft YaHei Light", monospace';
function draw(data, logos) {
  const details = ReceiptModel.detailRows(data.rows);
  const groups = [...new Set(details.map((r) => r.source))].map((source) => ({
    source, rows: details.filter((r) => r.source === source),
  }));
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, count: 0, unpriced: 0, cost: 0, priced: false };
  for (const row of data.rows) {
    for (const key of ["input", "output", "cacheRead", "cacheWrite", "count", "unpriced"]) total[key] += Number(row[key]) || 0;
    if (row.costCents != null) { total.cost += row.costCents; total.priced = true; }
  }
  const c = new OffscreenCanvas(1390, 1);
  const modelFont = "32px " + mono;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  // Wrap names before sizing the paper, so even long model IDs export in full.
  function wrap(text, width) {
    ctx.font = modelFont;
    const lines = []; let line = "";
    for (const char of text) {
      if (line && ctx.measureText(line + char).width > width) { lines.push(line); line = ""; }
      line += char;
    }
    lines.push(line); return lines;
  }
  let rowHeight = 0;
  for (const group of groups) {
    rowHeight += 74;
    for (const row of group.rows) { row.lines = wrap(row.label, 620); rowHeight += Math.max(68, row.lines.length * 42 + 20); }
  }
  if (!groups.length) rowHeight = 130;
  c.height = 1370 + rowHeight;
  const g = c.getContext("2d");
  g.fillStyle = "#F6F1EB";
  g.fillRect(0, 0, c.width, c.height);
  const paperBottom = c.height - 90;
  g.fillStyle = "#FFFFFF";
  g.fillRect(130, 90, 1130, paperBottom - 90);
  g.strokeStyle = "#E3DBD0";
  g.lineWidth = 2;
  g.strokeRect(130, 90, 1130, paperBottom - 90);
  g.fillStyle = "#19110B";
  g.fillRect(130, 90, 1130, 4);
  g.fillStyle = "#D9531E";
  g.fillRect(687, 153, 16, 3);

  const left = 207, right = 1183, center = 695;
  function text(value, x, y, size = 32, emphasis = false, align = "left", color = "#19110B", family = sans) {
    g.fillStyle = color; g.textAlign = align; g.textBaseline = "alphabetic";
    g.font = `${emphasis ? 500 : 400} ${size}px ${family}`;
    g.fillText(String(value), x, y, right - left);
  }
  function divider(y) {
    g.beginPath(); g.strokeStyle = "#E3DBD0"; g.lineWidth = 2;
    g.moveTo(left, y); g.lineTo(right, y); g.stroke();
  }
  function icon(name, x, y, size) {
    g.fillStyle = "#FAF7F2"; g.fillRect(x - 4, y - 4, size + 8, size + 8);
    g.strokeStyle = "#E3DBD0"; g.strokeRect(x - 4, y - 4, size + 8, size + 8);
    if (logos[name]) g.drawImage(logos[name], x, y, size, size);
  }
  const printed = new Date(data.generatedAt);
  const dateLabel = data.range.label;
  text(data.range.title, center, 246, 72, false, "center", "#19110B", serif);
  text(data.period === "day" ? "日期" : "账单周期", left, 332, 32, true); text(dateLabel, right, 332, data.period === "week" ? 29 : 32, true, "right");
  text("出单时间", left, 387, 32, true); text(printed.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }), right, 387, 32, true, "right");
  divider(426);
  text("API 总费用", center, 493, 32, true, "center", "#5C534A");
  const amount = total.priced || !total.count ? money(total.cost) : "未计价";
  text(amount, center, 623, amount.length > 12 ? 83 : amount.length > 9 ? 104 : 130, false, "center", "#8C6A3B", serif);
  const costNote = data.costNote || "按官方 API 价格计算";
  text(costNote, center, 678, 27, false, "center", "#5C534A");
  divider(719);
  text("客户端 / 模型", left, 779, 31, true, "left", "#5C534A");
  text("费用", right, 779, 31, true, "right", "#5C534A");
  let y = 779;
  for (const group of groups) {
    y += 74;
    icon({ codex: "openai", claude: "anthropic", deepseek: "deepseek", devin: "devin", kimi: "kimi", antigravity: "antigravity", zcode: "zcode" }[group.source] || "cursor", left, y - 35, 43);
    text({ codex: "CODEX", claude: "CLAUDE CODE" }[group.source] || group.source.toUpperCase(), left + 65, y, 38, true);
    const priced = group.rows.some((r) => r.costCents != null);
    const partial = group.rows.some((r) => r.unpriced > 0);
    text(money(priced ? group.rows.reduce((sum, r) => sum + (r.costCents || 0), 0) : null) + (partial ? " *" : ""), right, y, 37, true, "right");
    for (const row of group.rows) {
      y += 68;
      icon(provider(row.model), left + 65, y - 28, 31);
      row.lines.forEach((line, index) => text(line, left + 111, y + index * 42, 32, false, "left", "#19110B", mono));
      text(money(row.costCents) + (row.unpriced && row.costCents != null ? " *" : ""), right, y, 32, false, "right");
      y += Math.max(0, row.lines.length * 42 + 20 - 68);
    }
  }
  if (!groups.length) { y += 90; text(data.rows.length ? "暂无可展示的模型明细" : "所选周期暂无用量记录", center, y, 32, false, "center", "#5C534A"); y += 40; }
  divider(y + 40); y += 105;
  const input = total.input + total.cacheRead + total.cacheWrite;
  const stats = [
    ["总 Token 数", tokens(input + total.output)], ["输入（含缓存）", tokens(input)],
    ["输出", tokens(total.output)], ["缓存命中率", input ? `${(total.cacheRead / input * 100).toFixed(1)}%` : "—"],
    ["请求数", total.count.toLocaleString("zh-CN")],
  ];
  for (const [label, value] of stats) { text(label, left, y, 32, true); text(value, right, y, 32, true, "right"); y += 55; }
  divider(y - 15);
  if (total.unpriced) text(`* ${total.unpriced} 次请求未计价，仅合计已知费用`, center, y + 38, 27, false, "center", "#5C534A");
  const plain = [`${data.range.title} · ${dateLabel}`, `${costNote}：${amount}`, ...groups.flatMap((group) => [group.source.toUpperCase(), ...group.rows.map((r) => `${r.label}  ${money(r.costCents)}${r.unpriced ? "（含未计价请求）" : ""}`)]), ...stats.map((s) => s.join("：")), total.unpriced ? `${total.unpriced} 次请求未计价，仅合计已知费用` : "本机历史记录"].join("\n");
  return { canvas: c, plain };
}


self.onmessage = async ({ data: { receipt, logos } }) => {
  try {
    const rendered = draw(receipt, logos);
    const full = rendered.canvas;
    // Export stays at 1390px. Bound only the UI preview so long receipts never
    // upload an enormous texture or require a full-resolution copy on the UI thread.
    const scale = Math.min(1, 780 / full.width, 8192 / full.height,
      Math.sqrt(4_000_000 / (full.width * full.height)));
    const preview = new OffscreenCanvas(Math.max(1, Math.floor(full.width * scale)), Math.max(1, Math.floor(full.height * scale)));
    preview.getContext("2d", { willReadFrequently: true }).drawImage(full, 0, 0, preview.width, preview.height);
    // Encoding belongs to the cancelable worker as well, including PNG saves.
    const png = await full.convertToBlob({ type: "image/png" });
    const bitmap = preview.transferToImageBitmap();
    self.postMessage({ bitmap, png, plain: rendered.plain }, [bitmap]);
  } catch (error) {
    self.postMessage({ error: error.message || String(error) });
  } finally {
    for (const logo of Object.values(logos)) logo?.close();
  }
};

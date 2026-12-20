"use strict";

const { describePool } = require("../extensions/cursor-quota-status/quota.cjs");

const CHIP_HEIGHT = 48;
const CHIP_MARGIN = 14;
const AGENTS_WINDOW_TITLE = "Cursor Agents";

function isAgentsWindowTitle(title) {
  return String(title || "").trim() === AGENTS_WINDOW_TITLE;
}

function chipSize(poolCount) {
  return { width: poolCount > 1 ? 620 : 332, height: CHIP_HEIGHT };
}

function placeChip(frame, chip, margin = CHIP_MARGIN) {
  const width = Number(frame?.width);
  const height = Number(frame?.height);
  const chipWidth = Number(chip?.width);
  const chipHeight = Number(chip?.height);
  if (!(width > 0) || !(height > 0) || !(chipWidth > 0) || !(chipHeight > 0)) return null;
  if (height < chipHeight + margin || width < 120 + margin * 2) return null;
  const fitted = Math.min(chipWidth, width - margin * 2);
  return {
    x: Math.round(frame.x + width - fitted - margin),
    y: Math.round(frame.y + height - chipHeight - margin),
    width: Math.round(fitted),
    height: chipHeight,
  };
}

function shouldShowChip(target) {
  return Boolean(target?.found && target.visible && !target.iconic && !target.cloaked);
}

function parseTrackerLine(line) {
  let message;
  try { message = JSON.parse(line); }
  catch { return null; }
  if (!message || message.type !== "target") return null;
  if (message.found !== true) return { found: false };
  const number = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const x = number(message.x);
  const y = number(message.y);
  const width = number(message.width);
  const height = number(message.height);
  if (x == null || y == null || width == null || height == null) return { found: false };
  const hwnd = typeof message.hwnd === "string" && /^\d+$/.test(message.hwnd) ? message.hwnd : null;
  return {
    found: true,
    visible: message.visible === true,
    foreground: message.foreground === true,
    iconic: message.iconic === true,
    cloaked: message.cloaked === true,
    x, y, width, height,
    ...(hwnd ? { hwnd } : {}),
  };
}

function poolLevel(pool) {
  if (pool?.unlimited) return "open";
  if (pool?.remaining == null) return "unknown";
  if (pool.remaining <= 5) return "low";
  if (pool.remaining <= 20) return "warn";
  return "ok";
}

function preciseRemaining(pool) {
  if (pool?.remaining == null) return null;
  const raw = pool.used == null ? pool.remaining : Math.max(0, 100 - pool.used);
  return Math.round(raw * 10000) / 10000;
}

function chipModel(view, { stale = false } = {}) {
  const pools = (view?.pools || []).filter((pool) => pool.id === "first" || pool.id === "third");
  const size = chipSize(pools.length || 1);
  return {
    stale: Boolean(stale),
    width: size.width,
    height: size.height,
    pools: pools.map((pool) => {
      const percent = pool.unlimited ? 100 : preciseRemaining(pool);
      const [whole, fraction] = percent == null ? [] : percent.toFixed(4).split(".");
      const shown = { ...pool, remaining: percent ?? pool.remaining };
      return {
        label: pool.label,
        text: pool.unlimited ? "无限" : percent == null ? "未知" : `${whole}.${fraction}%`,
        whole: percent == null || pool.unlimited ? null : whole,
        fraction: percent == null || pool.unlimited ? null : `.${fraction}%`,
        percent,
        level: poolLevel(shown),
        tooltip: describePool(shown, { stale, digits: 4 }),
      };
    }),
  };
}

module.exports = {
  AGENTS_WINDOW_TITLE,
  CHIP_HEIGHT,
  CHIP_MARGIN,
  chipModel,
  chipSize,
  isAgentsWindowTitle,
  parseTrackerLine,
  placeChip,
  shouldShowChip,
};

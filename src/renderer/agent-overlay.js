"use strict";

const chip = document.getElementById("chip");

function render(state) {
  chip.replaceChildren();
  chip.classList.toggle("stale", Boolean(state?.stale));
  const pools = state?.pools || [];
  if (!pools.length) {
    const note = document.createElement("span");
    note.className = "pct";
    note.textContent = state?.message || "额度 未知";
    chip.append(note);
    chip.title = state?.message || "剩余额度未知";
    return;
  }
  const tips = [];
  pools.forEach((pool, index) => {
    if (index > 0) {
      const rule = document.createElement("span");
      rule.className = "rule";
      rule.setAttribute("aria-hidden", "true");
      chip.append(rule);
    }
    const row = document.createElement("span");
    row.className = `pool ${pool.level || "unknown"}`;
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = pool.label || "一方";
    const percent = document.createElement("span");
    percent.className = "pct";
    if (pool.whole != null && pool.fraction != null) {
      const whole = document.createElement("span");
      whole.className = "whole";
      whole.textContent = pool.whole;
      const fraction = document.createElement("span");
      fraction.className = "frac";
      fraction.textContent = pool.fraction;
      percent.append(whole, fraction);
    } else {
      percent.textContent = pool.text || "未知";
    }
    const bar = document.createElement("span");
    bar.className = "bar";
    bar.setAttribute("aria-hidden", "true");
    if (pool.level !== "unknown") {
      const fill = document.createElement("span");
      fill.className = "fill";
      const value = Number(pool.percent);
      fill.style.width = Number.isFinite(value) ? `${Math.max(0, Math.min(100, value))}%` : "0%";
      bar.append(fill);
    }
    row.append(label, percent, bar);
    chip.append(row);
    if (pool.tooltip) tips.push(pool.tooltip);
  });
  chip.title = tips.join("\n\n");
}

chip.addEventListener("click", () => { window.overlay.refresh(); });
window.overlay.onState(render);

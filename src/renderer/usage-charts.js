(function (root) {
  const ModelDisplay = typeof module === "object" && module.exports ? require("./model-display.js") : root.ModelDisplay;
  const ReceiptModel = typeof module === "object" && module.exports ? require("./receipt-model.js") : root.ReceiptModel;
  const numeric = (value) => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  function uniformRemaining(cycle, at) {
    const start = numeric(cycle?.reference?.startAt);
    const end = numeric(cycle?.reference?.endAt);
    const time = numeric(at);
    if (start == null || end == null || time == null || end <= start) return null;
    return Math.min(100, Math.max(0, 100 * (end - time) / (end - start)));
  }
  function uniformSegment(cycle, minAt, maxAt) {
    if (uniformRemaining(cycle, minAt) == null || maxAt < minAt) return [];
    const start = Math.max(minAt, cycle.reference.startAt);
    const end = Math.min(maxAt, cycle.reference.endAt);
    if (end < start) return [];
    return [{ at: start, remainingPercent: uniformRemaining(cycle, start) },
      { at: end, remainingPercent: uniformRemaining(cycle, end) }];
  }
  const fields = ["total", "effective", "count", "input", "output", "cacheRead", "cacheWrite", "reasoning"];
  const costFields = ["costCents", "inputCostCents", "outputCostCents", "cacheReadCostCents", "cacheWriteCostCents", "unallocatedCostCents"];

  function providerRows(sources, { source = "all", providerDimension = "model" } = {}) {
    const groups = new Map();
    const byAgent = providerDimension === "agent";
    const origins = byAgent && source === "all" ? Object.keys(sources || {}).filter((key) => key !== "all") : [source];
    for (const origin of origins) {
      const view = sources?.[origin];
      for (const row of view?.modelBreakdowns?.coarse || []) {
        const provider = byAgent ? { key: origin, label: view.label || origin } : ReceiptModel.providerGroup(row.name || row.label);
        if (!groups.has(provider.key)) {
          groups.set(provider.key, { ...provider, ...Object.fromEntries(fields.map((field) => [field, 0])),
            ...Object.fromEntries(costFields.map((field) => [field, null])), models: new Map() });
        }
        const group = groups.get(provider.key);
        for (const field of fields) group[field] += numeric(row[field]) ?? 0;
        for (const field of costFields) {
          const cost = numeric(row[field]);
          if (cost != null) group[field] = (group[field] ?? 0) + cost;
        }
        const label = ModelDisplay.format(row, { precision: "coarse" });
        const model = group.models.get(label) || { label, total: 0, costCents: null };
        model.total += numeric(row.total) ?? 0;
        const cost = numeric(row.costCents);
        if (cost != null) model.costCents = (model.costCents ?? 0) + cost;
        group.models.set(label, model);
      }
    }
    return Array.from(groups.values(), (group) => ({ ...group, models: [...group.models.values()]
      .sort((a, b) => (b.costCents ?? -Infinity) - (a.costCents ?? -Infinity) || b.total - a.total || a.label.localeCompare(b.label)) }));
  }

  function modelRows(sources, source, precision) {
    const groups = new Map();
    for (const origin of source === "all" ? ["cursor", "codex", "claude", "deepseek", "devin", "kimi", "zcode", "antigravity"] : [source]) {
      for (const row of sources?.[origin]?.modelBreakdowns?.[precision] || []) {
        const name = row.name || row.label || "未知模型";
        const unknown = row.fastKnown === false;
        const speed = unknown && origin !== "codex" ? "unknown" : !unknown && row.fast ? "fast" : "normal";
        const effort = row.effort || "默认";
        const key = JSON.stringify([name, precision === "coarse" ? null : speed, precision === "exact" ? effort : null]);
        if (!groups.has(key)) {
          groups.set(key, { key, name, label: ModelDisplay.format({ name, effort: row.effort, fast: speed === "fast", fastKnown: speed !== "unknown" }, { precision }),
            unknownCount: 0, costCents: null, ...Object.fromEntries(fields.map((field) => [field, 0])) });
        }
        const group = groups.get(key);
        for (const field of fields) group[field] += Math.max(0, numeric(row[field]) || 0);
        const cost = numeric(row.costCents);
        if (cost != null) group.costCents = (group.costCents ?? 0) + Math.max(0, cost);
        if (origin === "codex" && unknown) group.unknownCount += Math.max(0, numeric(row.count) || 0);
      }
    }
    return [...groups.values()];
  }

  function modelSlices(sources, { source = "all", precision = "coarse", metric = "total", providerDimension = "model" } = {}) {
    const rows = precision === "provider" ? providerRows(sources, { source, providerDimension }) : modelRows(sources, source, precision);
    rows.sort((a, b) => b[metric] - a[metric] || a.label.localeCompare(b.label));
    const total = rows.reduce((sum, row) => row[metric] == null ? sum : (sum ?? 0) + row[metric], null);
    let offset = 0;
    return { total, rows: rows.map((row) => {
      const percent = total > 0 ? row[metric] / total * 100 : 0;
      const result = { ...row, value: row[metric], percent, offset };
      offset += percent;
      return result;
    }) };
  }
  const api = { uniformRemaining, uniformSegment, modelSlices, providerRows };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UsageCharts = api;
})(typeof window === "object" ? window : this);

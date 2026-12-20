if (!window.widget && new URLSearchParams(location.search).has("preview")) {
  const previewQuery = new URLSearchParams(location.search);
  const now = Date.now();
  const makeSeries = (count, hourly, seed = 0) => Array.from({ length: count }, (_unused, index) => {
    const step = index + seed;
    const input = (step % 5 + 1) * 180_000;
    const cacheWrite = step % 3 === 0 ? (step % 2 + 1) * 90_000 : 0;
    const cacheRead = (step % 4 + 1) * 420_000;
    const output = (step % 3 + 1) * 75_000;
    const inputCostCents = input / 1_000_000 * 400;
    const cacheWriteCostCents = cacheWrite / 1_000_000 * 500;
    const cacheReadCostCents = cacheRead / 1_000_000 * 40;
    const outputCostCents = output / 1_000_000 * 2_000;
    const slice = (ratio) => ({
      input: input * ratio,
      output: output * ratio,
      cacheRead: cacheRead * ratio,
      cacheWrite: cacheWrite * ratio,
      effective: (input + output) * ratio,
      total: (input + output + cacheWrite + cacheRead) * ratio,
      inputCostCents: inputCostCents * ratio,
      cacheWriteCostCents: cacheWriteCostCents * ratio,
      cacheReadCostCents: cacheReadCostCents * ratio,
      cacheCostCents: (cacheWriteCostCents + cacheReadCostCents) * ratio,
      outputCostCents: outputCostCents * ratio,
      equivalentCostCents: (inputCostCents + cacheWriteCostCents + cacheReadCostCents + outputCostCents) * ratio,
    });
    const fastRatio = 0.22 + (index % 5) * 0.07;
    const normalRatio = Math.max(0, 1 - fastRatio);
    return {
      start: now - (count - index) * (hourly ? 3_600_000 : 86_400_000),
      label: hourly ? `${String(index).padStart(2, "0")}:00–${String(index + 1).padStart(2, "0")}:00` : `8月${index + 1}日`,
      shortLabel: hourly ? String(index).padStart(2, "0") : `8/${index + 1}`,
      input, output, cacheRead, cacheWrite,
      effective: input + output,
      total: input + output + cacheWrite + cacheRead,
      inputCostCents,
      cacheWriteCostCents,
      cacheReadCostCents,
      cacheCostCents: cacheWriteCostCents + cacheReadCostCents,
      outputCostCents,
      equivalentCostCents: inputCostCents + cacheWriteCostCents + cacheReadCostCents + outputCostCents,
      pricedEquivalentCostCents: inputCostCents + cacheWriteCostCents + cacheReadCostCents + outputCostCents,
      count: index % 4 + 1,
      models: {
        "gpt-5.6-sol": slice(0.5),
        "grok-4.6": slice(0.3),
        "composer-2.5": slice(0.2),
      },
      speed: {
        normal: slice(normalRatio),
        fast: slice(fastRatio),
      },
    };
  });
  const trends = { day: makeSeries(24, true), week: makeSeries(7, false), month: makeSeries(30, false) };
  const modelRows = [
    ...["gemini-helium", "gemini-4-hydrogen"].map(name => ({ label: name, name, fast: false, fastKnown: true,
      count: 4, input: 50000, cacheRead: 200000, cacheWrite: 0, output: 10000, effective: 60000, total: 260000, costCents: 16.5 })),
    { label: "glm-5.3 · 速度未知", name: "glm-5.3", effort: "high", fast: false, fastKnown: false, count: 8, input: 100000, cacheRead: 400000, cacheWrite: 0, output: 20000, effective: 120000, total: 520000, costCents: 33.2 },
    { label: "kimi-for-coding · 速度未知", name: "kimi-for-coding", fast: false, fastKnown: false, count: 12, input: 12000, cacheRead: 80000, cacheWrite: 0, output: 8000, effective: 20000, total: 100000, costCents: null, unpriced: 12 },
    { label: "swe-2 · 速度未知", name: "swe-2", effort: "high", fast: false, fastKnown: false, count: 30, input: 1000000, output: 500000, cacheRead: 2000000, cacheWrite: 0, effective: 1500000, total: 3500000, costCents: 1110 },
    { label: "gpt-5.6-sol · Fast", name: "gpt-5.6-sol", fast: true, fastKnown: true, count: 42, input: 11_800_000, cacheRead: 36_800_000, cacheWrite: 0, output: 2_400_000, reasoning: 740_000, effective: 14_200_000, total: 51_000_000, costCents: 8_430 },
    { label: "grok-4.6 · 标准", name: "grok-4.6", fast: false, fastKnown: true, count: 35, input: 7_700_000, cacheRead: 23_900_000, cacheWrite: 0, output: 1_400_000, reasoning: 310_000, effective: 9_100_000, total: 33_000_000, costCents: 2_150 },
    { label: "claude-opus-5-5 · 标准", name: "claude-opus-5-5", effort: "medium", fast: false, fastKnown: true, count: 232, input: 464, cacheRead: 30_240_000, cacheWrite: 660_000, output: 212_000, reasoning: 0, effective: 212_464, total: 31_112_000, costCents: 1_558 },
    { label: "gpt-5.6-terra · 速度未知", name: "gpt-5.6-terra", fast: false, fastKnown: false, count: 18, input: 4_050_000, cacheRead: 12_200_000, cacheWrite: 0, output: 750_000, reasoning: 180_000, effective: 4_800_000, total: 17_000_000, costCents: 990 },
  ];
  const source = (label) => {
    const origin = (row) => row.name.startsWith("gemini") ? "Antigravity" : row.name.startsWith("glm") ? "ZCode" : row.name.startsWith("kimi") ? "Kimi Code" : row.name.startsWith("swe") ? "Devin" : row.name.startsWith("grok") ? "Cursor" : row.name.startsWith("claude") ? "Claude Code" : "Codex";
    const rows = modelRows.filter((row) => label === "全部" || origin(row) === label);
    return { label, periodLabel: "最近 30 天", eventCount: rows.reduce((sum, row) => sum + row.count, 0), costAvailable: true, costCoveragePercent: 93.4, modelBreakdowns: { coarse: rows, speed: rows, exact: rows }, trends };
  };
  const modelRangeLabels = { all: "全部历史", months6: "近 6 个月", months3: "近 3 个月", month1: "近 1 个月", days14: "近 14 天", days7: "近 7 天", day1: "近 1 天", hours12: "近 12 小时", hours6: "近 6 小时", hour1: "近 1 小时" };
  const previewModelUsage = (key) => ({
    key,
    label: modelRangeLabels[key] || modelRangeLabels.month1,
    sources: {
      all: { ...source("全部"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      cursor: { ...source("Cursor"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      codex: { ...source("Codex"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      claude: { ...source("Claude Code"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      antigravity: { ...source("Antigravity"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      zcode: { ...source("ZCode"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      kimi: { ...source("Kimi Code"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
      devin: { ...source("Devin"), periodLabel: modelRangeLabels[key] || modelRangeLabels.month1 },
    },
  });
  const data = {
    fetchedAt: now,
    billingCycleStart: now - 11 * 86_400_000,
    billingCycleEnd: now + 19 * 86_400_000,
    email: "preview@example.com",
    planName: "Pro",
    cursorModels: { name: "Cursor 模型", hint: "Grok / Composer", percentUsed: 61.37, percentRemaining: 38.63, speedUsage: { normal: 4_600, fast: 3_000, unknown: 0, total: 7_600, basis: "equivalent-cost" }, tokens: { effective: 22_000_000, total: 68_000_000 }, apiEquivalent: { equivalentCostCents: 7_600, inputCostCents: 2_000, cacheWriteCostCents: 1_500, cacheReadCostCents: 600, outputCostCents: 3_500 }, quotaEstimate: { usedCents: 7_600, inferredTotalCents: 12_459 } },
    otherModels: { name: "其他模型", hint: "Claude / GPT 等", percentUsed: 91.24, percentRemaining: 8.76, speedUsage: { normal: 2_080, fast: 2_900, unknown: 200, total: 5_180, basis: "equivalent-cost" }, includedCents: { used: 1_820, limit: 2_000, remaining: 180 }, tokens: { effective: 11_000_000, total: 36_000_000 }, apiEquivalent: { equivalentCostCents: 5_180, inputCostCents: 1_500, cacheWriteCostCents: 900, cacheReadCostCents: 280, outputCostCents: 2_500 }, quotaEstimate: { usedCents: 5_180, inferredTotalCents: 5_692, packageTotalCents: 2_000 } },
    onDemand: { enabled: false },
    costs: { cycleEquivalent: { equivalentCostCents: 12_780, coveragePercent: 100 } },
    codex: {
      planName: "Plus", files: 89, periodLabel: "5 小时额度", eventCount: 64,
      quota: {
        primary: { slot: "primary", name: "5 小时额度", windowMinutes: 300, usedPercent: 64, percentRemaining: 36, resetsAt: now + 2 * 3_600_000, speedUsage: { normal: 1_500, fast: 1_275, unknown: 200, total: 2_975, basis: "equivalent-cost" }, quotaEstimate: { usedCents: 2_975, inferredTotalCents: 4_648 } },
        secondary: { slot: "secondary", name: "7 天额度", windowMinutes: 10_080, usedPercent: 27, percentRemaining: 73, resetsAt: now + 4 * 86_400_000, speedUsage: { normal: 5_000, fast: 3_100, unknown: 400, total: 8_500, basis: "equivalent-cost" }, quotaEstimate: { usedCents: 8_500, inferredTotalCents: 31_481 } },
      },
      tokens: { period: { effective: 18_500_000, total: 61_500_000 }, today: { effective: 3_100_000, total: 12_600_000 } },
      apiEquivalent: { equivalentCostCents: 2_975, equivalentCostLowCents: 2_975, equivalentCostHighCents: 4_900, inputCostCents: 700, cacheWriteCostCents: 450, cacheReadCostCents: 225, outputCostCents: 1_600, inferredTotalCents: 4_648, inferredTotalLowCents: 4_648, inferredTotalHighCents: 7_656, coveragePercent: 93.4 },
      tierEvidence: { response: 38, local: 21, unknown: 5 },
    },
    tokens: { today: { effective: 2_900_000, total: 9_800_000 } },
    combined: { tokens: { today: { effective: 8_700_000, total: 29_400_000, cacheRead: 19_800_000, cacheWrite: 900_000 }, h1: { effective: 1_420_000, total: 5_160_000 } }, eventCount: 95, lastEvent: { source: "codex", model: "gpt-5.6-sol", effort: "high", at: now - 90_000, equivalentCostCents: 86, cacheWriteCostCents: 18, cacheReadCostCents: 12, tokens: { input: 120_000, output: 24_000, cacheRead: 410_000, cacheWrite: 36_000 } } },
    persistence: { count: 6_148, earliest: now - 45 * 86_400_000 },
    claude: {
      planName: "Claude Code", files: 4, periodLabel: "最近 30 天", eventCount: 232,
      tokens: { today: { effective: 212_464, total: 31_112_000 }, h5: { effective: 98_000, total: 12_400_000 }, d7: { total: 31_112_000 }, d30: { total: 31_112_000 } },
      requests: { today: 232, h5: 96, d7: 232, d30: 232 },
      costs: {
        today: { equivalentCostCents: 1_558, coveragePercent: 100 },
        h5: { equivalentCostCents: 612, coveragePercent: 100 },
        d7: { equivalentCostCents: 1_558, inputCostCents: 0.2, cacheWriteCostCents: 528, cacheReadCostCents: 605, outputCostCents: 425, coveragePercent: 100 },
        d30: { equivalentCostCents: 1_558, coveragePercent: 100 },
      },
      quota: {
        sampledAt: now - 4 * 60_000, stale: false,
        fit: { lookbackDays: 30, intervals: 15, excludedIntervals: 3 },
        windows: [
          { slot: "primary", pool: "claude-300", name: "5 小时额度", windowMinutes: 300, usedPercent: 65, officialUsedPercent: 65, percentRemaining: 35,
            sampledAt: now - 4 * 60_000, startsAt: now - 4.7 * 3_600_000, resetsAt: now + 18 * 60_000, resetsLow: now + 11 * 60_000, resetsHigh: now + 26 * 60_000,
            speedUsage: { normal: 1_853, fast: 0, unknown: 0, total: 1_853, basis: "equivalent-cost" },
            quotaEstimate: { estimateStatus: "fitted", inferredTotalCents: 4_712, inferredTotalLowCents: 4_588, inferredTotalHighCents: 4_843, usedCents: 3_063, inferredRemainingCents: 1_649, localCents: 1_853, localPercent: 39.3, otherPercent: 25.7 } },
          { slot: "secondary", pool: "claude-10080", name: "7 天额度", windowMinutes: 10_080, usedPercent: 15, officialUsedPercent: 15, percentRemaining: 85,
            sampledAt: now - 4 * 60_000, startsAt: now - 4.7 * 3_600_000, resetsAt: now + 6.8 * 86_400_000, resetsLow: now + 6.79 * 86_400_000, resetsHigh: now + 6.81 * 86_400_000,
            speedUsage: { normal: 1_853, fast: 0, unknown: 0, total: 1_853, basis: "equivalent-cost" },
            quotaEstimate: { estimateStatus: "fitted", inferredTotalCents: 21_791, inferredTotalLowCents: 19_370, inferredTotalHighCents: 24_904, usedCents: 3_269, inferredRemainingCents: 18_523, localCents: 1_853, localPercent: 8.5, otherPercent: 6.5 } },
        ],
      },
    },
    sources: { all: source("全部"), cursor: source("Cursor"), codex: source("Codex"), claude: source("Claude Code") },
    sourceStatus: { cursor: { ok: true }, codex: { ok: true }, claude: { ok: true } },
    pricing: { fetchedAt: now, status: "remote", note: "已从官方文档更新" },
    modelUsage: previewModelUsage("month1"),
  };
  data.codex.quota.windows = [data.codex.quota.primary, data.codex.quota.secondary];
  data.deepseek = { files: 8, tokens: { today: { total: 1248000 }, month: { total: 24880000 } }, requests: { today: 18 },
    balance: { ok: true, sampledAt: now, balances: [{ currency: "CNY", total: 42.36, toppedUp: 36.36, granted: 6 }] } };
  data.sourceStatus.deepseek = { ok: true };
  data.sources.deepseek = { ...source("DeepSeek Harness"), costAvailable: false };
  data.devin = { planName: "Pro", files: 1, scanErrors: [],
    tokens: { today: { effective: 1500000, total: 3500000 }, month: { total: 3500000 } },
    costs: { month: { equivalentCostCents: 1110, coveragePercent: 100 } }, requests: { today: 30 },
    subscription: { ok: true, cached: false, sampledAt: now, credits: { availablePromptCredits: -1 } },
    quota: { windows: [
      { pool: "devin-1440:preview", name: "每日", windowMinutes: 1440, usedPercent: 0, percentRemaining: 100, resetsAt: now + 8 * 3600000, sampledAt: now },
      { pool: "devin-10080:preview", name: "每周", windowMinutes: 10080, usedPercent: 18.75, percentRemaining: 81.25, resetsAt: now + 4 * 86400000, sampledAt: now },
    ] } };
  data.kimi = { planName: "Kimi Code（套餐未知）", files: 1, scanErrors: [],
    tokens: { today: { total: 100000 }, month: { total: 100000 } }, requests: { today: 12 },
    costs: { month: { equivalentCostCents: null, coveragePercent: 0, pricedEvents: 0 } },
    subscription: { ok: true, sampledAt: now }, quota: { windows: [
      { id: "kimi-300", pool: "kimi-300:preview", name: "5 小时", windowMinutes: 300, usedPercent: 25, percentRemaining: 75, resetsAt: now + 2 * 3600000, sampledAt: now },
      { id: "kimi-10080", pool: "kimi-10080:preview", name: "每周", windowMinutes: 10080, usedPercent: 40, percentRemaining: 60, resetsAt: now + 4 * 86400000, sampledAt: now },
      { id: "kimi-month-total", pool: "kimi-month-total:preview", name: "月度总额度", windowMinutes: null, usedPercent: 10, percentRemaining: 90, resetsAt: now + 15 * 86400000, paceStartAt: now - 16 * 86400000, sampledAt: now },
      { id: "kimi-month-code", pool: "kimi-month-code:preview", name: "月度 Code", windowMinutes: null, usedPercent: 8, percentRemaining: 92, resetsAt: now + 15 * 86400000, paceStartAt: now - 16 * 86400000, sampledAt: now },
    ] } };
  data.antigravity = { planName: 'Pro', tokenUsageSupported: true, billingSupported: false, files: 2, scanErrors: [],
    tokens: { today: { total: 520000 }, month: { total: 520000 } }, requests: { today: 8, month: 8 }, costs: { month: { equivalentCostCents: 33, pricedEvents: 8, coveragePercent: 100 } },
    subscription: { ok: true, sampledAt: now }, quota: { grouped: true, windows: [
      ['Gemini Models','weekly',97], ['Gemini Models','5h',92],
      ['Claude and GPT models','weekly',94], ['Claude and GPT models','5h',97], ['Gemini 4 Argon','weekly',100],
    ].map(([group,window,remaining],index)=>{
      const id='antigravity-quota-'+(index+1).toString(16).padStart(24,'0'),windowName=window==='weekly'?'每周':'5 小时';
      return {id,pool:id+':preview',name:group+' · '+windowName,group,window,windowName,
        usedPercent:100-remaining,percentRemaining:remaining,windowMinutes:window==='weekly'?10080:300,
        startsAt:null,resetsAt:now+(window==='weekly'?4*86400000:4*3600000),sampledAt:now};
    }) } };
  data.sourceStatus.antigravity = { ok: true }; data.sources.antigravity = source('Antigravity');
  data.zcode = { planName: "GLM Coding Pro", files: 1, scanErrors: [], tokens: { today: { total: 520000 }, month: { total: 520000 } }, requests: { today: 8, month: 8 }, costs: { month: { equivalentCostCents: 33.2, pricedEvents: 8, coveragePercent: 100 } }, subscription: { ok: true, sampledAt: now }, quota: { windows: [
    { id: "zcode-300", pool: "zcode-300:preview", name: "5 小时", windowMinutes: 300, usedPercent: 20, percentRemaining: 80, resetsAt: now + 7200000, startsAt: null, sampledAt: now },
    { id: "zcode-10080", pool: "zcode-10080:preview", name: "每周", windowMinutes: 10080, usedPercent: 50, percentRemaining: 50, resetsAt: now + 4 * 86400000, startsAt: null, sampledAt: now },
    { id: "zcode-month", pool: "zcode-month:preview", name: "月度工具", windowMinutes: null, usedPercent: 5, percentRemaining: 95, resetsAt: now + 15 * 86400000, startsAt: null, sampledAt: now },
  ] } };
  if (previewQuery.get('zcode') === 'buckets') {
    data.zcode.planName = 'ZCode 1024 Dev Day / ZCode Start Plan';
    data.zcode.quota.windows = [0, 1, 2, 3].map(index => {
      const gift = index < 2, model = index % 2 ? 'glm-5.3-flash' : 'glm-5.3';
      const id = 'zcode-bucket-' + (index + 1).toString(16).padStart(24, '0');
      const planName = gift ? 'ZCode 1024 Dev Day' : 'ZCode Start Plan';
      const totalTokens = gift ? 12000000 : 3000000, remainingTokens = gift ? 9000000 : 1500000;
      return { id, pool: id + ':preview', kind: 'token-bucket', planName, planKey: gift ? 'gift-preview' : 'trial-preview',
        name: planName + ' · ' + model, models: [model], unit: 'token', period: gift ? 'one_time' : 'daily',
        totalTokens, remainingTokens, availableTokens: remainingTokens - 10000, reservedTokens: null,
        percentRemaining: remainingTokens / totalTokens * 100, usedPercent: (1 - remainingTokens / totalTokens) * 100,
        windowMinutes: null, startsAt: now - 3600000, resetsAt: now + (gift ? 7 * 86400000 : 3600000), sampledAt: now };
    });
  }
  data.sourceStatus.zcode = { ok: true }; data.sources.zcode = source("ZCode");
  data.sourceStatus.kimi = { ok: true }; data.sources.kimi = { ...source("Kimi Code"), costAvailable: false };
  data.sourceStatus.devin = { ok: true };
  data.sources.devin = source("Devin");
  const activityRows = [];
  for (let ago = 0; ago < 400; ago += 1) {
    const date = new Date(now);
    date.setDate(date.getDate() - ago);
    date.setHours(15, 0, 0, 0);
    const weekday = date.getDay();
    if (weekday === 0) continue;
    const wave = 0.35 + 0.65 * Math.abs(Math.sin(ago / 9));
    const weekend = weekday === 6 ? 0.22 : 1;
    const total = Math.round((ago === 0 ? 2_800_000 : 180_000 + (ago % 17) * 140_000) * wave * weekend);
    const count = 1 + (ago % 8);
    const catalog = [["codex", "gpt-5.6-sol"], ["claude", "claude-opus-4.6"], ["cursor", "grok-4.6"]];
    catalog.forEach(([source, model], index) => {
      if (index === 2 && ago % 3 === 0) return;
      const share = index === 0 ? 0.62 : index === 1 ? 0.28 : 0.1;
      const tokens = Math.round(total * share);
      activityRows.push({
        start: date.getTime(), source, model, total: tokens, count: Math.max(1, Math.round(count * share)),
        costCents: source === "codex" ? null : Math.round(tokens / 5000),
        unpriced: source === "codex" ? Math.max(1, Math.round(count * share)) : 0,
      });
    });
  }
  data.activity = window.ActivityCalendar.build(activityRows, now);
  data.quotaInsights = [
    { id: "cursor-models", label: "Cursor 模型池", usedPercent: 91.24, remainingPercent: 8.76, resetsAt: data.billingCycleEnd, forecast: { status: "exhaust", exhaustionAt: now + 26 * 3_600_000 } },
    { id: "cursor-api", label: "Cursor API 池", usedPercent: 34.5, remainingPercent: 65.5, resetsAt: data.billingCycleEnd, forecast: { status: "safe", exhaustionAt: now + 35 * 86_400_000 } },
    { id: "codex-300", label: "Codex 5 小时", usedPercent: 64, remainingPercent: 36, resetsAt: data.codex.quota.primary.resetsAt, forecast: { status: "exhaust", exhaustionAt: now + 70 * 60_000 } },
    { id: "codex-10080", label: "Codex 每周", usedPercent: 27, remainingPercent: 73, resetsAt: data.codex.quota.secondary.resetsAt, forecast: { status: "safe", exhaustionAt: now + 11 * 86_400_000 } },
    { id: "claude-300", label: "Claude 5 小时", usedPercent: 65, remainingPercent: 35, resetsAt: now + 18 * 60_000, forecast: { status: "safe", exhaustionAt: now + 2.5 * 3_600_000 } },
    { id: "claude-10080", label: "Claude 每周", usedPercent: 15, remainingPercent: 85, resetsAt: now + 6.8 * 86_400_000, forecast: { status: "safe", exhaustionAt: now + 26 * 86_400_000 } },
  ];
  data.quotaInsights.push(...data.zcode.quota.windows.map(w => ({ id: w.id, label: `ZCode ${w.name}`, usedPercent: w.usedPercent, remainingPercent: w.percentRemaining, resetsAt: w.resetsAt, forecast: { status: "unknown" } })));
  data.quotaInsights.push(...data.kimi.quota.windows.map(w => ({ id: w.id, label: `Kimi Code ${w.name}`, usedPercent: w.usedPercent, remainingPercent: w.percentRemaining, resetsAt: w.resetsAt, forecast: { status: "unknown" } })));
  data.claude.quota.primary = data.claude.quota.windows[0];
  data.quotaInsights.push(...data.devin.quota.windows.map(w => ({ id: `devin-${w.windowMinutes}`, label: `Devin ${w.name}`,
    usedPercent: w.usedPercent, remainingPercent: w.percentRemaining, resetsAt: w.resetsAt, forecast: { status: "unknown", exhaustionAt: null } })));
  data.claude.quota.secondary = data.claude.quota.windows[1];
  const sharedPreview = previewQuery.get("subscription") === "x";
  if (sharedPreview) {
    const startsAt = now - 2.5 * 86400000, resetsAt = now + 4.5 * 86400000;
    Object.assign(data, { subscriptionKind: "x-subscription", planName: "X Premium（演示）", accountKey: "preview",
      quotaCycleStart: startsAt, quotaCycleEnd: resetsAt,
      usageStatus: { ok: true, available: true, sampledAt: now }, costs: { cycleCents: 0 } });
    Object.assign(data.cursorModels, { name: "X 共享周额度", hint: "Grok / Cursor · 共享周额度",
      percentUsed: 17.333333333333332, officialPercentUsed: 17.333333333333332, percentRemaining: 82.66666666666667,
      quotaPool: "cursor-weekly", samplePool: "cursor-weekly:preview", windowMinutes: 10080, startsAt, resetsAt,
      startsEstimated: false, speedUsage: { normal: 0, fast: 0, unknown: 100, total: 100 },
      quotaEstimate: { usedCents: 1300, inferredTotalCents: 7500, packageTotalCents: 7500,
        inferredRemainingCents: 6200, packageTotalSource: "cursor-api", estimateStatus: "server-weekly-credit" },
      equivalentQuota: { usedCents: 3200, inferredTotalCents: 3200 / (17.333333333333332 / 100),
        packageTotalCents: 3200 / (17.333333333333332 / 100),
        inferredRemainingCents: 3200 / (17.333333333333332 / 100) - 3200,
        packageTotalSource: "model-equivalent-inferred", estimateStatus: "conditional-model-equivalent", basis: "model-equivalent",
        sampledAt: now, startsAt, resetsAt, requestCount: 100, unknownFastCount: 100, stale: false } });
    data.otherModels = null;
    data.tokens.d30 = { total: 18000000, effective: 4500000 };
    data.costs.all30Equivalent = { equivalentCostCents: 3200, coveragePercent: 100 };
    data.eventCount = 260;
    data.quotaInsights = data.quotaInsights.filter(q=>q.id!=="cursor-api").map(q=>q.id==="cursor-models"
      ? { ...q, label: "X 共享周额度", usedPercent: data.cursorModels.percentUsed, remainingPercent: data.cursorModels.percentRemaining, resetsAt,
        forecast: { status: "safe", exhaustionAt: now + 11.9 * 86400000 } } : q);
  }
  const previewSettings = { opacity: 0.96, compact: false, orbMode: previewQuery.get("orb") === "1", orbPool: previewQuery.get("orbPool") || "cursor-models", orbDisplayMode: previewQuery.get("orbDisplay") || "quota", orbPoolShape: previewQuery.get("shape") || "sphere", orbPoolCombined: previewQuery.get("combined") === "1", intervalMs: 30_000, activeTab: previewQuery.get("tab") || "models", modelRange: "month1", modelPrecision: "speed", trendRange: "day", trendMetric: "total", trendBreakdown: true, trendSpeedBreakdown: previewQuery.get("speed") === "1", dataSource: "all", quotaLevelPool: previewQuery.get("pool") || "cursor-models", eventSource: "all", pricingSource: "all", tokenDisplayVersion: 2, smartDock: false, privacyMode: previewQuery.get("privacy") === "1", quotaAlerts: false, alertThreshold: 20, taskbarMeters: true, taskbarMetersSecondary: true };
  previewSettings.fullscreenLayout = previewQuery.get("layout") || "features";
  previewSettings.fullscreenProvider = previewQuery.get("provider") || "all";
  const previewEvents = [
    ...["gemini-4-helium", "gemini-4-hydrogen"].map((model, index) => ({ source: "antigravity", timestamp: now - 8000 - index * 1000,
      model, fast: false, fastKnown: true, input: 50000, cacheRead: 200000, cacheWrite: 0, output: 10000, equivalentCostCents: 16.5 })),
    { source: "zcode", timestamp: now - 10000, model: "glm-5.3", effort: "high", fast: false, fastKnown: false, input: 100000, cacheRead: 400000, cacheWrite: 0, output: 20000, equivalentCostCents: 33.2 },
    { source: "kimi", timestamp: now - 20000, model: "kimi-for-coding", fast: false, fastKnown: false, input: 12000, cacheRead: 80000, cacheWrite: 0, output: 8000, equivalentCostCents: null },
    { source: "devin", timestamp: now - 30000, model: "swe-2-high", effort: "high", fast: false, fastKnown: false, input: 1000000, output: 500000, cacheRead: 2000000, cacheWrite: 0, equivalentCostCents: 1110 },
    { source: "codex", timestamp: now - 90_000, model: "gpt-5.6-sol", effort: "high", fast: true, fastKnown: true, input: 120_000, output: 24_000, cacheRead: 410_000, cacheWrite: 36_000, equivalentCostCents: 86 },
    { source: "cursor", timestamp: now - 25 * 60_000, model: "grok-4.6", effort: null, fast: false, fastKnown: true, input: 88_000, output: 16_000, cacheRead: 260_000, cacheWrite: 0, equivalentCostCents: 42 },
    { source: "cursor", timestamp: now - 3 * 60 * 60_000, model: "composer-2.5", effort: null, fast: true, fastKnown: true, input: 54_000, output: 11_000, cacheRead: 190_000, cacheWrite: 8_000, equivalentCostCents: 31 },
    { source: "codex", timestamp: now - 26 * 60 * 60_000, model: "gpt-5.6-terra", effort: "medium", fast: false, fastKnown: false, input: 40_000, output: 9_000, cacheRead: 120_000, cacheWrite: 0, equivalentCostCents: 18 },
  ];
  if (sharedPreview) previewEvents.unshift({ source: "cursor", timestamp: now - 60000, model: "grok-4.7", fastKnown: false,
    input: 24000, output: 1200, cacheRead: 84000, cacheWrite: 0, equivalentCostCents: 11.72,
    billingCurrency: "USD", billingAmount: "0.0000000000", billingKind: "official",
    billingBasis: { source: "cursor-dashboard-v2", usageType: "included" } });
  Object.entries(data.sources).filter(([key]) => key !== "all").forEach(([key, usage], index) => {
    const recent = previewEvents.find((event) => event.source === key);
    if (recent) {
      const { timestamp, input, output, cacheRead, cacheWrite, ...event } = recent;
      usage.lastEvent = { ...event, at: timestamp, tokens: { input, output, cacheRead, cacheWrite } };
    }
    const today = (key === "cursor" ? data : data[key])?.tokens?.today?.total;
    const pricedBucket = (bucket) => ({ ...bucket, pricedEquivalentCostCents: usage.costAvailable ? bucket.equivalentCostCents : null });
    usage.trends = { ...usage.trends, day: usage.trends.day.map(pricedBucket), month: usage.trends.month.map(pricedBucket), week: makeSeries(7, false, index + 1).map((bucket, day) => {
      const date = new Date(now);
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (6 - day));
      return { ...pricedBucket(bucket), start: +date, end: date.setDate(date.getDate() + 1), total: day === 6 ? today ?? bucket.total : bucket.total };
    }) };
  });
  const previewPricingCurrent = {
    id: 2,
    fetchedAt: now,
    status: "remote",
    note: "预览用当日官方价目表",
    modelsBySource: {
      cursor: {
        "grok-4.6": { standard: { short: { input: 2, cacheRead: 0.5, cacheWrite: 0, output: 6 } }, fast: { short: { input: 4, cacheRead: 1, cacheWrite: 0, output: 12 } } },
        "composer-2.5": { standard: { short: { input: 0.5, cacheRead: 0.2, cacheWrite: 0, output: 2.5 } }, fast: { short: { input: 3, cacheRead: 0.5, cacheWrite: 0, output: 15 } } },
      },
      codex: {
        "gpt-5.6-sol": {
          standard: { short: { input: 4, cacheRead: 0.4, cacheWrite: 5, output: 20 }, long: { input: 8, cacheRead: 0.8, cacheWrite: 10, output: 30 } },
          fast: { short: { input: 8, cacheRead: 0.8, cacheWrite: 10, output: 40 }, long: { input: 16, cacheRead: 1.6, cacheWrite: 20, output: 60 } },
        },
      },
    },
  };
  const previewPricingHistory = {
    id: 1,
    fetchedAt: now - 12 * 86_400_000,
    status: "remote",
    note: "预览用历史价目表",
    modelsBySource: {
      cursor: {
        "grok-4.6": { standard: { short: { input: 2.2, cacheRead: 0.55, cacheWrite: 0, output: 6.5 } }, fast: { short: { input: 4.4, cacheRead: 1.1, cacheWrite: 0, output: 13 } } },
      },
      codex: {
        "gpt-5.6-sol": { standard: { short: { input: 5, cacheRead: 0.5, cacheWrite: 6, output: 22 } }, fast: { short: { input: 10, cacheRead: 1, cacheWrite: 12, output: 44 } } },
      },
    },
  };
  previewPricingCurrent.modelsBySource.antigravity = Object.fromEntries(["gemini-helium", "gemini-4-hydrogen"].map(name =>
    [name, { standard: { short: { input: 1.5, output: 7.5, cacheRead: .075, cacheWrite: 1.5 } } }]));
  previewPricingCurrent.modelsBySource.devin = { "swe-2": { standard: { short: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3 } } } };
  previewPricingCurrent.modelsBySource.zcode = { "glm-5.3": { standard: { short: { input: 1.4, output: 4.4, cacheRead: .26, cacheWrite: 1.4 } } } };
  previewPricingCurrent.modelsBySource.kimi = {
    "k3-256k": { standard: { short: { input: 3, output: 15, cacheRead: .3, cacheWrite: 3, cacheWrite1h: 6 } } },
    "k3.1-pro": { standard: { short: { input: 2, output: 10, cacheRead: .2, cacheWrite: 2 } } },
    "k3.1-pro-highspeed": { speedLabel: "HighSpeed", standard: { short: { input: 4, output: 20, cacheRead: .2, cacheWrite: 4 } } },
    "kimi-k2.7-code-highspeed": { speedLabel: "HighSpeed", standard: { short: { input: 1.9, output: 8, cacheRead: .38, cacheWrite: null } } },
  };
  const flattenPreviewPricing = (snapshot, source = "all") => {
    const rows = [];
    for (const [catalog, models] of Object.entries(snapshot.modelsBySource || {})) {
      if (source !== "all" && source !== catalog) continue;
      for (const [name, model] of Object.entries(models)) {
        for (const speed of ["standard", "fast"]) {
          const tier = model[speed];
          if (!tier?.short) continue;
          rows.push({ source: catalog, model: name, speed, speedLabel: model.speedLabel || (speed === "fast" ? "Fast" : "非 Fast"), context: "default", contextLabel: tier.long ? "默认上下文" : "全部上下文", ...tier.short });
          if (tier.long) rows.push({ source: catalog, model: name, speed, speedLabel: speed === "fast" ? "Fast" : "非 Fast", context: "long", contextLabel: "长上下文", ...tier.long });
        }
      }
    }
    return rows;
  };
  const previewCycles = [
    { key: "reset:current", label: "当前 · 8月12日 – 9月11日", startAt: now - 11 * 86_400_000, endAt: now + 19 * 86_400_000, current: true, sampleCount: 24 },
    { key: "reset:prev", label: "7月13日 – 8月12日", startAt: now - 41 * 86_400_000, endAt: now - 11 * 86_400_000, current: false, sampleCount: 20 },
  ];
  for (const cycle of previewCycles) {
    cycle.reference = { startAt: cycle.startAt, endAt: cycle.endAt, estimated: false };
    const stamp = (at) => new Date(at).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
    cycle.label = `${cycle.current ? "当前 · " : ""}${stamp(cycle.startAt)} – ${stamp(cycle.endAt)}`;
    cycle.startRemaining = 92;
    cycle.endRemaining = cycle.current ? 39.1 : 33.1;
  }
  const previewSeries = (cycleKey) => {
    const current = cycleKey !== "reset:prev";
    const start = current ? now - 11 * 86_400_000 : now - 41 * 86_400_000;
    return Array.from({ length: current ? 24 : 20 }, (_unused, index) => {
      const used = 8 + index * (current ? 2.3 : 3.1);
      return { at: start + index * (current ? 11 * 86_400_000 / 23 : 30 * 86_400_000 / 19), usedPercent: used, remainingPercent: Math.max(0, 100 - used) };
    });
  };
  const previewTimeline = (pool = "cursor-models", cycleKey = "reset:current") => {
    if (sharedPreview && ["cursor-models", "cursor-weekly", "other-models"].includes(pool)) pool = "cursor-weekly";
    const antigravityWindow = data.antigravity.quota.windows.find(w => w.id === pool);
    let cycles = previewCycles, series = previewSeries(cycleKey);
    if (pool === "cursor-weekly") {
      cycles = [0,1].map(index=>{
        const endAt = data.cursorModels.resetsAt - index * 7 * 86400000, startAt = endAt - 7 * 86400000;
        return { key: index ? "reset:prev" : "reset:current", current: !index, label: `${index ? "上期" : "当前"} · 共享周额度`,
          startAt, endAt, sampleCount: 24, startRemaining: 100, endRemaining: index ? 40 : data.cursorModels.percentRemaining,
          reference: { startAt, endAt, estimated: false } };
      });
      const cycle = cycles.find(c=>c.key===cycleKey) || cycles[0];
      series = Array.from({length:24},(_,index)=>({at:cycle.startAt+index/23*(Math.min(now,cycle.endAt)-cycle.startAt),
        usedPercent: index/23*(100-cycle.endRemaining), remainingPercent:100-index/23*(100-cycle.endRemaining)}));
    }
    if (pool.startsWith("antigravity-") || pool.startsWith("zcode-") || pool.startsWith("devin-") || pool.startsWith("kimi-")) {
      const window = antigravityWindow ?? (pool.startsWith("zcode-") ? data.zcode.quota.windows.find(w => w.id === pool) : pool.startsWith("kimi-") ? data.kimi.quota.windows.find(w => w.id === pool) : data.devin.quota.windows.find(w => `devin-${w.windowMinutes}` === pool));
      const start = window.paceStartAt ?? (window.kind === "token-bucket" ? window.startsAt : null);
      const duration = start != null ? window.resetsAt - start : (window.windowMinutes || 30 * 1440) * 60000;
      const gemini = antigravityWindow?.group === "Gemini Models";
      cycles = (window.period === "one_time" ? [0] : [0, 1]).map(index => {
        const endAt = window.resetsAt - index * duration, startAt = endAt - duration;
        const reference = { startAt, endAt, estimated: true };
        if (pool.startsWith("kimi-month-")) reference.basis = "previous-reset";
        return { key: index ? "reset:prev" : "reset:current", current: !index,
          label: `${index ? "上期" : "当前"} · ${window.name}`, startAt, endAt, sampleCount: 24,
          startRemaining: gemini ? 98 : 100, endRemaining: index ? 60 : window.percentRemaining,
          ...(gemini && !index ? { openingFullSample: { at: startAt - 240_000, usedPercent: 0, remainingPercent: 100 } } : {}),
          reference: pool.startsWith("antigravity-") || pool.startsWith("zcode-") || (reference.basis && index) ? null : reference };
      });
      const cycle = cycles.find(c => c.key === cycleKey) || cycles[0];
      const firstSampleAt = cycle.startAt + (gemini ? 120_000 : 0);
      series = Array.from({ length: 24 }, (_, index) => {
        const remainingPercent = cycle.startRemaining - index / 23 * (cycle.startRemaining - cycle.endRemaining);
        return { at: firstSampleAt + index / 23 * (Math.min(now, cycle.endAt) - firstSampleAt),
          remainingPercent, usedPercent: 100 - remainingPercent };
      });
    }
    const selected = cycles.find((item) => item.key === cycleKey) || cycles[0];
    const local = /^(antigravity-|devin-|kimi-|zcode-(?:300|10080)$)/.test(pool);
    const supportsEquivalent = local || /^(codex|claude)-/.test(pool) || ["cursor-models", "cursor-weekly", "other-models"].includes(pool);
    const source = pool.startsWith("other-models") ? "cursor" : pool.split("-")[0];
    const antigravityModels = { "Gemini Models": ["gemini-4-neon", "gemini-4-helium", "gemini-4-hydrogen"],
      "Claude and GPT models": ["claude-opus-5-5", "claude-sonnet-5-5", "gpt-oss-120b"], "Gemini 4 Argon": ["gemini-4-argon"] };
    const modelNames = { codex: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra"],
      claude: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-1"],
      antigravity: antigravityModels[antigravityWindow?.group],
      devin: ["swe-2", "claude-opus-5-5", "claude-sonnet-5-5"],
      kimi: ["kimi-k3", "kimi-k2.7-code-highspeed", "kimi-k3.1-pro"],
      zcode: ["glm-5.3", "glm-5.2", "glm-5.3-flash"],
      cursor: ["composer-2.5", "grok-4.7", "gpt-5.5"] };
    const cents = antigravityWindow?.group === "Claude and GPT models"
      ? (selected?.current ? 2_410 : 4_620) : (selected?.current ? 7_260 : 12_840);
    const usedPercent = 100 - selected?.endRemaining;
    const cycleApiUsage = supportsEquivalent ? {
      scope: local ? "local" : "pool", modelGroup: antigravityWindow?.group, cents, usedPercent,
      theoreticalCents: (!local || antigravityWindow) && usedPercent > 0 ? cents * 100 / usedPercent : null,
      sampledAt: series.at(-1)?.at,
      pricedRecords: selected?.current ? 182 : 230,
      totalRecords: selected?.current ? 190 : 230,
      models: modelNames[source].map((model, index, models) => ({ source, model, costCents: models.length === 1 ? cents : cents * [0.64, 0.26, 0.10][index] })),
    } : null;
    return {
    pools: [
      { id: "cursor-models", label: "Cursor 模型池", hasData: !sharedPreview },
      { id: "cursor-weekly", label: "X 共享周额度", hasData: sharedPreview },
      { id: "other-models", label: "Cursor 三方模型池", hasData: !sharedPreview },
      { id: "codex-300", label: "Codex 5 小时", hasData: true },
      { id: "codex-10080", label: "Codex 每周", hasData: true },
      { id: "claude-300", label: "Claude 5 小时", hasData: true },
      { id: "claude-10080", label: "Claude 每周", hasData: true },
      ...data.antigravity.quota.windows.map(w => ({ id: w.id, label: `Antigravity ${w.name}`, source: "antigravity", hasData: true })),
      ...data.zcode.quota.windows.map(w => ({ id: w.id, label: `ZCode ${w.name}`, source: "zcode", hasData: true })),
      ...data.kimi.quota.windows.map(w => ({ id: w.id, label: `Kimi Code ${w.name}`, source: "kimi", hasData: true })),
      { id: "devin-1440", label: "Devin 每日", hasData: true },
      { id: "devin-10080", label: "Devin 每周", hasData: true },
      { id: "deepseek-balance-CNY", label: "DeepSeek CNY 余额", hasData: true },
    ],
    pool,
    cycles,
    cycle: selected,
    cycleApiUsage,
    series,
  }; };
  data.quotaTimeline = previewTimeline();
  if (previewQuery.get("shortLimit") === "absent") {
    data.codex.quota.primary = null;
    data.codex.quota.shortLimit = "absent";
    data.codex.quota.windows = [data.codex.quota.secondary];
  }
  const previewWindowState = { fullscreen: new URLSearchParams(location.search).get("fullscreen") === "1" };
  const listeners = { snapshot: [], settings: [], windowState: [] };
  window.widget = {
    getSnapshot: async () => ({ ok: true, loading: false, data }),
    refresh: async () => null,
    refreshPricing: async () => null,
    getSettings: async () => previewSettings,
    getWindowState: async () => previewWindowState,
    getModelUsage: async (range) => previewModelUsage(range),
    getReceipt: async ({ date, source = "all", period = "day", ...options }) => {
      const today = new Date(now);
      const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
      const rows = [
        { source: "cursor", model: "claude-opus-4-6", costCents: 1456, input: 400000, cacheRead: 42000000, cacheWrite: 120000, output: 180000, count: 38, unpriced: 0 },
        { source: "cursor", model: "grok-4.6", costCents: 176, input: 100000, cacheRead: 6000000, cacheWrite: 0, output: 62800, count: 12, unpriced: 0 },
        { source: "codex", model: "gpt-5.6", costCents: 62, input: 100000, cacheRead: 12931400, cacheWrite: 0, output: 50000, count: 13, unpriced: 0 },
        ...["gemini-4-helium", "gemini-4-hydrogen"].map(model => ({ source: "antigravity", model, costCents: 16.5,
          input: 50000, cacheRead: 200000, cacheWrite: 0, output: 10000, count: 4, unpriced: 0 })),
        { source: "zcode", model: "glm-5.3", effort: "high", costCents: 33.2, input: 100000, cacheRead: 400000, cacheWrite: 0, output: 20000, count: 8, unpriced: 0 },
        { source: "kimi", model: "kimi-for-coding", costCents: null, input: 12000, cacheRead: 80000, cacheWrite: 0, output: 8000, count: 12, unpriced: 12 },
        { source: "devin", model: "swe-2-high", costCents: 1110, input: 1000000, cacheRead: 2000000, cacheWrite: 0, output: 500000, count: 30, unpriced: 0 },
      ].filter((r) => source === "all" || r.source === source);
      rows.forEach((row) => { row.effort = row.source === "codex" ? "high" : "medium"; row.fast = row.source === "codex"; });
      const bounds = window.ReceiptModel.range(date, period);
      const sampleTime = +new Date(`${todayKey}T12:00:00`);
      return window.ReceiptModel.build(sampleTime >= bounds.start && sampleTime < bounds.end ? rows : [], { date, source, period, ...options });
    },
    getTrendUsage: async (payload) => {
      const range = window.TrendRange.spec(payload);
      const series = makeSeries(range.boundaries.length - 1, false).map((row, index) => ({
        ...row, start: range.boundaries[index], end: range.boundaries[index + 1],
        ...window.TrendRange.labels(range.boundaries[index], range.boundaries[index + 1], range.bucket),
      }));
      const source = (label) => ({ label, costAvailable: true, costCoveragePercent: 100, trends: { custom: series } });
      return { range, sources: { all: source("全部"), cursor: source("Cursor"), codex: source("Codex"), claude: source("Claude Code"), devin: source("Devin"), kimi: source("Kimi Code"), zcode: source("ZCode"), antigravity: source("Antigravity") } };
    },
    getQuotaTimeline: async (payload = {}) => {
      const pool = payload.pool || previewSettings.quotaLevelPool;
      const result = previewTimeline(pool, payload.cycleKey || "reset:current");
      if (!pool.startsWith("deepseek-balance-")) return result;
      const range = payload.range || "day";
      const bounds = window.ReceiptModel.range(new Date(now).toLocaleDateString("en-CA"), range);
      const endAt = Math.min(now, bounds.end);
      const series = Array.from({ length: 32 }, (_, i) => ({ at: bounds.start + i / 31 * (endAt - bounds.start),
        balance: 40 - i * .18 + (i > 16 ? 8 : 0), toppedUp: 34 - i * .18 + (i > 16 ? 8 : 0), granted: 6 }));
      const cycle = { key: "preview-balance", startAt: bounds.start, endAt: bounds.end, label: bounds.label || "当前自然周期",
        startRemaining: series[0].balance, endRemaining: series.at(-1).balance };
      return { ...result, kind: "balance", currency: "CNY", range, cycle, cycles: [cycle], series,
        change: series.at(-1).balance - series[0].balance };
    },
    queryUsageEvents: async (payload = {}) => {
      const source = payload.source && payload.source !== "all" ? payload.source : null;
      const query = String(payload.query || "").trim().toLowerCase();
      const filtered = previewEvents.filter((event) => (
        (!source || event.source === source)
        && (!query || event.model.toLowerCase().includes(query) || String(event.effort || "").includes(query))
      ));
      const offset = Number(payload.offset) || 0;
      const limit = Number(payload.limit) || 40;
      return { total: filtered.length, offset, limit, events: filtered.slice(offset, offset + limit) };
    },
    getPricingCatalog: async (payload = {}) => {
      const snapshot = Number(payload.snapshotId) === 1 ? previewPricingHistory : previewPricingCurrent;
      return {
        snapshots: [
          { id: 2, fetchedAt: previewPricingCurrent.fetchedAt, status: "remote" },
          { id: 1, fetchedAt: previewPricingHistory.fetchedAt, status: "remote" },
        ],
        selectedId: snapshot.id,
        snapshot: { id: snapshot.id, fetchedAt: snapshot.fetchedAt, status: snapshot.status, note: snapshot.note, modelCount: Object.values(snapshot.modelsBySource).reduce((sum, models) => sum + Object.keys(models).length, 0), rowCount: flattenPreviewPricing(snapshot).length },
        rows: flattenPreviewPricing(snapshot, payload.source || "all"),
      };
    },
    saveTextFile: async ({ name, content }) => {
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name || "export.txt";
      link.click();
      URL.revokeObjectURL(url);
      return { ok: true };
    },
    toggleFullscreen: async (force) => {
      previewWindowState.fullscreen = typeof force === "boolean" ? force : !previewWindowState.fullscreen;
      listeners.windowState.forEach((callback) => callback(previewWindowState));
      return previewWindowState;
    },
    saveSettings: async (partial) => { Object.assign(previewSettings, partial); listeners.settings.forEach((callback) => callback(previewSettings)); },
    setPointerPresence: async () => null,
    setOpacity: async () => null,
    hide: async () => null,
    openDashboard: async () => null,
    quit: async () => null,
    onSnapshot: (callback) => { listeners.snapshot.push(callback); return () => {}; },
    onSettings: (callback) => { listeners.settings.push(callback); return () => {}; },
    onWindowState: (callback) => { listeners.windowState.push(callback); return () => {}; },
    onWindowMotion: () => () => {},
  };
  // Synthetic-only entry point for startup/cache UI regression checks.
  window.previewSnapshot = next => listeners.snapshot.forEach(callback => callback(next));
}

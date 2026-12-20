function rate(input, output, cacheRead, cacheWrite = null, cacheWrite12h = null) {
  return { input, output, cacheRead, cacheWrite, cacheWrite12h };
}

function longContext(short, fast) {
  const scale = (source, input, output) => rate(source.input * input, source.output * output,
    source.cacheRead * input, source.cacheWrite * input, source.cacheWrite12h * input);
  return {
    provider: "openai", apiRateVerified: true,
    standard: { short, long: scale(short, 2, 1.5) },
    ...(fast ? { fast: { short: scale(short, 2, 2), long: scale(short, 4, 3) } } : {}),
  };
}

function legacyTier(standard, fast, long = standard) {
  return { provider: "openai", apiRateVerified: true, standard: { short: standard, long },
    ...(fast ? { fast: { short: fast, long: long === standard ? fast : null } } : {}) };
}

// OpenAI Standard/Fast tables: https://developers.openai.com/api/docs/pricing.md
const models = {
  "gpt-6.3-astra": longContext(rate(8, 40, .4, 10, 20), true),
  "gpt-6.2-astra": longContext(rate(8, 40, .4, 10, 20), true),
  "gpt-6.2-sol": longContext(rate(2, 10, .1, 2.5, 5), true),
  "gpt-6-astra": longContext(rate(10, 50, 1, 12.5, 25), true),
  "gpt-6.1-sol": longContext(rate(2, 10, .1, 2.5, 5), true),
  "gpt-6.1-terra": longContext(rate(1, 5, .05, 1.25, 2.5), true),
  "gpt-6-sol": longContext(rate(2, 10, .2, 2.5, 5), true),
  "gpt-6-luna": longContext(rate(.1, .5, .01, .125, .25), true),
  "gpt-5.6-sol": longContext(rate(4, 20, .4, 5, 10), true),
  "gpt-5.6-terra": longContext(rate(2, 12, .2, 2.5, 5), true),
  "gpt-5.6-luna": longContext(rate(.2, 1.2, .02, .25, .5), true),
  "gpt-5.5": legacyTier(rate(5, 30, .5), rate(12.5, 75, 1.25), rate(10, 45, 1)),
  "gpt-5.4": legacyTier(rate(2.5, 15, .25), rate(5, 30, .5), rate(5, 22.5, .5)),
  "gpt-5.4-mini": legacyTier(rate(.75, 4.5, .075), rate(1.5, 9, .15)),
  "gpt-5.3-codex": legacyTier(rate(1.75, 14, .175), rate(3.5, 28, .35)),
  "gpt-5.2": legacyTier(rate(1.75, 14, .175), rate(3.5, 28, .35)),
};

function parse(text) {
  const parsed = {};
  let speed = null;
  let columns = [];
  const readRate = (row, name) => {
    const get = (field) => {
      const cell = row[columns.indexOf(name + field)];
      return /^\$\s*\d+(?:\.\d+)?$/.test(cell || "") ? Number(cell.slice(1)) : null;
    };
    const input = get("input");
    const output = get("output");
    return input == null || output == null ? null : rate(input, output, get("cached input"), get("30m write"), get("12h write"));
  };
  for (const line of String(text).split(/\r?\n/)) {
    if (/^#+\s/.test(line)) {
      const title = line.match(/^#+\s+(Standard|Fast) pricing data\s*$/i);
      speed = title?.[1].toLowerCase() || null;
      columns = [];
    }
    if (!speed || !line.startsWith("|")) continue;
    const row = line.trim().slice(1, -1).split("|").map((value) => value.replace(/[`*]/g, "").trim());
    const header = row.map((value) => value.toLowerCase());
    if (header.includes("model")) { columns = header; continue; }
    const key = row[columns.indexOf("model")]?.toLowerCase().match(/^(gpt-[a-z0-9.-]+)(?: \(<272k context length\))?$/)?.[1];
    if (!key) continue;
    const contextual = columns.includes("short context input");
    const short = readRate(row, contextual ? "short context " : "");
    if (!short) continue;
    const long = contextual ? readRate(row, "long context ") : short;
    const model = parsed[key] ||= { provider: "openai", apiRateVerified: true };
    model[speed] = { short, long };
  }
  return Object.fromEntries(Object.entries(parsed).filter(([, model]) => model.standard));
}

module.exports = { models, parse };

const URL = 'https://docs.z.ai/guides/overview/pricing.md';
// Official USD list prices / million tokens, verified 2026-10-24.
// Cache creation has no separate rate; ordinary input is an explicit estimate.
const rates = {
  'glm-5.3': [1.4, .26, 4.4], 'glm-5.3-flash': [.15, .03, .5], 'glm-5.3-flashx': [.37, .075, 1.25],
  'glm-5.2': [1.4, .26, 4.4], 'glm-5.1': [1.4, .26, 4.4], 'glm-5': [1, .2, 3.2],
  'glm-4.7': [.6, .11, 2.2], 'glm-4.6': [.6, .11, 2.2],
};
const entry = ([input, cacheRead, output]) => ({ standard: { short: { input, cacheRead, output, cacheWrite: input } } });
const models = () => Object.fromEntries(Object.entries(rates).map(([name, rate]) => [name, entry(rate)]));
function parse(text) {
  const result = {};
  for (const line of text.split('\n')) {
    const cells = line.split('|').map(v => v.replace(/[`*_]/g, '').trim());
    const name = cells[1]?.toLowerCase();
    if (!/^glm-[\d.]+(?:-flashx?)?$/.test(name || '')) continue;
    const read = n => /^\$[\d.]+$/.test(n) ? Number(n.slice(1)) : null;
    const values = [read(cells[2]), read(cells[3]), read(cells[5])];
    if (values.every(n => n != null && Number.isFinite(n) && n >= 0)) result[name] = entry(values);
  }
  if (!Object.keys(result).length) throw new Error('ZCode 官方价目无法解析');
  return result;
}
module.exports = { URL, models, parse };

// Official Hub SQLite metadata only. The protobuf reader skips all unselected
// bytes, including system prompts, messages, tool definitions and headers.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { DevinUsageScanner } = require('./devin.cjs');
const { normalizeGeminiEvent } = require('./antigravity-pricing.cjs');
const checkpoints = require('./scan-checkpoint.cjs');
// Only the generator and its model envelopes carry large inline prompt/tool fields.
// Skip those bytes in place and keep the smaller bound for steps and counters.
const MAX_GENERATOR_BYTES = 32 * 1024 * 1024;
const MAX_METADATA_BYTES = 4 * 1024 * 1024;
const hash = v => createHash('sha256').update(String(v)).digest('hex');
const conversationsPath = () => process.env.ANTIGRAVITY_CONVERSATIONS_DIR || path.join(require('./antigravity.cjs').homePath(), 'conversations');
function varint(bytes, offset) {
  let value = 0n;
  for (let n = 0; n < 10 && offset < bytes.length; n++) {
    const b = bytes[offset++]; value |= BigInt(b & 127) << BigInt(n * 7);
    if (!(b & 128)) return [value, offset];
  }
  throw Error('invalid protobuf');
}
function fields(bytes, selected, maxBytes = MAX_METADATA_BYTES) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array) || bytes.length > maxBytes) throw Error('invalid metadata');
  bytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const result = new Map(); let p = 0, count = 0;
  while (p < bytes.length) {
    if (++count > 100000) throw Error('invalid metadata');
    let tag; [tag, p] = varint(bytes, p); const field = Number(tag >> 3n), wire = Number(tag & 7n);
    if (field < 1 || field > 536870911) throw Error('invalid field');
    let value;
    if (wire === 0) { let v; [v, p] = varint(bytes, p); if (selected.has(field)) {
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('counter too large'); value = Number(v);
    } } else if (wire === 2) {
      let size; [size, p] = varint(bytes, p); if (size > BigInt(bytes.length - p)) throw Error('truncated metadata');
      const end = p + Number(size); if (selected.has(field)) value = bytes.subarray(p, end); p = end;
    } else if (wire === 1 || wire === 5) { p += wire === 1 ? 8 : 4; }
    else throw Error('invalid wire');
    if (p > bytes.length) throw Error('truncated metadata');
    if (selected.has(field)) { if (!result.has(field)) result.set(field, []); result.get(field).push(value); }
  }
  return result;
}
const get = (m, n) => m.get(n)?.[0];
const text = (m, n) => { const b = get(m, n); return Buffer.isBuffer(b) && b.length <= 512 ? b.toString('utf8') : null; };
function timestamp(bytes) {
  if (!bytes) return null;
  const m = fields(bytes, new Set([1, 2])), seconds = get(m, 1), nanos = get(m, 2) ?? 0;
  return Number.isSafeInteger(seconds) && seconds > 0 && Number.isSafeInteger(nanos) && nanos >= 0 && nanos < 1e9
    && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 + Math.floor(nanos / 1e6) : null;
}
function indices(m) {
  const values = [];
  for (const raw of m.get(2) || []) {
    if (typeof raw === 'number') values.push(raw);
    else { let p = 0; while (p < raw.length) { let n; [n, p] = varint(raw, p); if (n > 0xffffffffn) throw Error('invalid step'); values.push(Number(n)); } }
  }
  return [...new Set(values)];
}
function usage(bytes) {
  // ModelUsageStats is the Hub's normalized, disjoint input/cache counters.
  // output_tokens already includes thinking_output_tokens; never add it again.
  const m = fields(bytes, new Set([1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13]));
  const number = n => { const v = get(m, n) ?? 0; if (!Number.isSafeInteger(v) || v < 0) throw Error('invalid counter'); return v; };
  const input = number(2), output = number(3), cacheWrite = number(4), cacheRead = number(5), reasoning = number(9);
  const response = number(10);
  if (reasoning > output || response > output || reasoning + response > output) throw Error('invalid output breakdown');
  return { input, output, cacheRead, cacheWrite, reasoning,
    modelEnum: get(m, 1), requestId: text(m, 11) || text(m, 12) || text(m, 7), tier: text(m, 13) };
}
function eventsFromMetadata(row, stepAt) {
  const generator = fields(row.data, new Set([1, 2, 4]), MAX_GENERATOR_BYTES);
  const steps = indices(generator).map(i => stepAt(i)).filter(Boolean);
  if (!steps.length) return [];
  const times = steps.map(s => fields(s.metadata, new Set([1, 7, 8])));
  // Don't import a live streaming record with a growing counter. A completed
  // step or finished generation is immutable request evidence, not file mtime.
  if (!times.some(m => timestamp(get(m, 8)) || timestamp(get(m, 7)))) return [];
  const created = times.map(m => timestamp(get(m, 1))).filter(Number.isFinite);
  if (!created.length) throw Error('missing request time');
  const at = Math.min(...created), execution = text(generator, 4);
  const result = new Map();
  for (const bytes of generator.get(1) || []) {
    const modelMeta = fields(bytes, new Set([4, 17, 19, 22]), MAX_GENERATOR_BYTES);
    const rawModel = text(modelMeta, 22) || text(modelMeta, 19) || 'unknown';
    const model = /^[\w.\-/:]{1,160}$/.test(rawModel) ? rawModel : 'unknown';
    const attempts = (modelMeta.get(17) || []).map(b => fields(b, new Set([2, 4])))
      .filter(m => get(m, 2)).map((m, index) => ({ ...usage(get(m, 2)), trace: text(m, 4), index }));
    const main = get(modelMeta, 4) ? usage(get(modelMeta, 4)) : null;
    // retry_infos includes the successful/final attempt, not just failures.
    // Prefer its individual facts; the top-level usage is a duplicate/summary.
    // If it identifies an additional response, preserve that separate request.
    if (!attempts.length && main) attempts.push({ ...main, index: 0 });
    else if (main?.requestId && !attempts.some(u => u.requestId === main.requestId)) attempts.push({ ...main, index: attempts.length });
    for (const u of attempts) {
      if (!(u.input + u.output + u.cacheRead + u.cacheWrite)) continue;
      const identity = u.requestId ? `response:${u.requestId}` : u.trace ? `trace:${u.trace}`
        : execution ? `execution:${execution}:generator:${row.idx}:attempt:${u.index}` : null;
      // No request identity means fork/retry deduplication is unprovable.
      if (!identity) throw Error('missing request identity');
      const eventKey = `antigravity:request:${hash(identity)}`;
      const fastKnown = ['fast', 'standard', 'default'].includes(u.tier);
      result.set(eventKey, normalizeGeminiEvent({ source: 'antigravity', eventKey, timestamp: at, model: main?.modelEnum != null && u.modelEnum != null && main.modelEnum !== u.modelEnum ? 'unknown' : model, count: 1, pool: 'antigravity',
        input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite, reasoning: u.reasoning,
        fastKnown, fast: fastKnown && u.tier === 'fast', effort: null,
        tierSource: fastKnown ? 'local-request-observed' : null, costCents: null, pricingStatus: 'unavailable' }));
    }
  }
  return [...result.values()];
}
function scanDatabase(file) {
  if (!fs.existsSync(file)) return { events: [], files: 0, scanErrors: [] };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
    db.exec('PRAGMA query_only=ON'); db.exec('BEGIN');
    const stepAt = db.prepare('SELECT metadata FROM steps WHERE idx = ?');
    const events = new Map(), errors = new Set();
    // Never select step_payload, error text, render_info or conversation titles.
    // Keep oversized blobs out of JS without silently dropping the row or checkpointing a partial scan.
    const requests = db.prepare('SELECT idx, CASE WHEN length(data) <= ? THEN data END AS data FROM gen_metadata ORDER BY idx');
    for (const row of requests.iterate(MAX_GENERATOR_BYTES)) {
      try { for (const event of eventsFromMetadata(row, i => stepAt.get(i))) events.set(event.eventKey, event); }
      catch { errors.add('Antigravity 部分请求元数据暂不可读，已保留可读记录和历史'); }
    }
    db.exec('COMMIT');
    return { events: [...events.values()], files: 1, scanErrors: [...errors] };
  } catch { return { events: [], files: 1, scanErrors: ['Antigravity 会话计量库暂不可读或版本不支持，已保留历史'] }; }
  finally { db?.close(); }
}
class AntigravityUsageScanner {
  constructor(directory = conversationsPath()) { this.directory = directory; this.scanners = new Map(); }
  checkpoint() { return { files: [...this.scanners].map(([file, s]) => [file, s.checkpoint()]) }; }
  restore(saved) { this.scanners = new Map((saved.files || []).map(([file, state]) => { const s = new DevinUsageScanner(file, scanDatabase); s.restore(state); return [file, s]; })); }
  scan() {
    let names;
    try { names = fs.readdirSync(this.directory).filter(n => /^[a-zA-Z0-9_-]{1,100}\.db$/.test(n)); }
    catch (e) { return { events: [], files: 0, scanErrors: e.code === 'ENOENT' ? [] : ['Antigravity 本机计量目录暂不可读，已保留历史'] }; }
    const events = new Map(), scanErrors = new Set(); let files = 0;
    for (const name of names) {
      const file = path.join(this.directory, name);
      if (!this.scanners.has(file)) this.scanners.set(file, new DevinUsageScanner(file, scanDatabase));
      const result = this.scanners.get(file).scan(); files += result.files;
      for (const event of result.events) events.set(event.eventKey, event);
      for (const error of result.scanErrors) scanErrors.add(error);
    }
    return { events: [...events.values()], files, scanErrors: [...scanErrors] };
  }
}
let scanner;
function scanIncrementalUsage(history) {
  const directory = conversationsPath();
  if (!scanner || scanner.directory !== directory) scanner = new AntigravityUsageScanner(directory);
  checkpoints.restore(scanner, history, 'antigravity', [directory, 1]);
  return scanner.scan();
}
function commitScan(history) { checkpoints.commit(scanner, history, 'antigravity', [scanner?.directory, 1]); }
module.exports = { fields, timestamp, usage, eventsFromMetadata, scanDatabase, conversationsPath, AntigravityUsageScanner, scanIncrementalUsage, commitScan };

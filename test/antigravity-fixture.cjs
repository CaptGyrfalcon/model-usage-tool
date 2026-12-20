const { DatabaseSync } = require('node:sqlite');
const vi = value => { let n = BigInt(value), bytes = []; do { const b = Number(n & 127n); n >>= 7n; bytes.push(b | (n ? 128 : 0)); } while (n); return Buffer.from(bytes); };
const field = (n, value) => {
  if (typeof value === 'number' || typeof value === 'bigint') return Buffer.concat([vi(n * 8), vi(value)]);
  const b = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return Buffer.concat([vi(n * 8 + 2), vi(b.length), b]);
};
const message = (...fields) => Buffer.concat(fields);
const time = ms => message(field(1, Math.floor(ms / 1000)), field(2, (ms % 1000) * 1e6));
function usage({ id = 'response-one', input = 100, output = 30, cacheRead = 200, cacheWrite = 0, reasoning = 10, modelEnum = 1, tier } = {}) {
  return message(field(1, modelEnum), field(2, input), field(3, output), field(4, cacheWrite), field(5, cacheRead),
    field(9, reasoning), field(10, output - reasoning), field(11, id), field(8, field(2, 'PRIVATE HEADER TOKEN')), ...(tier ? [field(13, tier)] : []));
}
function generator({ model = 'gemini-4-hydrogen', id = 'response-one', attempts = null, execution = 'execution-one', stepIndex = 1, ...counts } = {}) {
  const final = usage({ id, ...counts });
  const retries = attempts || [final];
  return message(field(1, message(field(1, 'PRIVATE SYSTEM PROMPT'), field(2, 'PRIVATE MESSAGE'), field(4, final),
    field(22, model), ...retries.map(u => field(17, message(field(2, u)))), field(9, 'PRIVATE TOOL ARGUMENT'))),
    field(2, vi(stepIndex)), field(4, execution), field(9, 'PRIVATE PROMPT DEBUG'));
}
function step(now, complete = true) { return message(field(1, time(now)), ...(complete ? [field(7, time(now + 1000)), field(8, time(now + 1000))] : []), field(4, 'PRIVATE TOOL RESULT')); }
function database(file, now = Date.now()) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,metadata BLOB,step_payload BLOB)');
  db.prepare('INSERT INTO gen_metadata VALUES(?,?)').run(0, generator());
  db.prepare('INSERT INTO steps VALUES(?,?,?)').run(1, step(now), Buffer.from('PRIVATE CONVERSATION BODY'));
  return db;
}
module.exports = { vi, field, message, time, usage, generator, step, database };

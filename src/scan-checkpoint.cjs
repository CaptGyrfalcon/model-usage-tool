const fs = require('node:fs');
const { createHash } = require('node:crypto');
const scanners = new WeakMap();

// Check only small boundary blocks, never persist transcript text. Identity,
// timestamps and boundary hashes detect rotation, truncation and in-place edits.
function boundary(file, offset) {
  const fd = fs.openSync(file, 'r');
  try {
    const hash = createHash('sha256');
    for (const start of new Set([0, Math.max(0, offset - 256)])) {
      const bytes = Buffer.alloc(Math.min(256, Math.max(0, offset - start)));
      const read = fs.readSync(fd, bytes, 0, bytes.length, start);
      hash.update(bytes.subarray(0, read));
    }
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function readLines(file, states, initial) {
  const stat = fs.statSync(file);
  const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
  let state = states.get(file);
  const changed = state && (state.mtimeMs !== stat.mtimeMs || state.ctimeMs !== stat.ctimeMs);
  if (state && (state.identity !== identity || stat.size < state.offset
    || (changed && (stat.size <= state.size || boundary(file, state.offset) !== state.boundary)))) state = null;
  if (state && !changed && stat.size === state.offset) return { state, lines: [] };
  if (!state) state = { ...initial, offset: 0 };
  const bytes = Buffer.alloc(stat.size - state.offset);
  const fd = fs.openSync(file, 'r');
  let read;
  try { read = fs.readSync(fd, bytes, 0, bytes.length, state.offset); }
  finally { fs.closeSync(fd); }
  const end = bytes.subarray(0, read).lastIndexOf(10) + 1;
  const lines = end ? bytes.subarray(0, end).toString('utf8').split(/\r?\n/).slice(0, -1) : [];
  state.offset += end;
  Object.assign(state, { identity, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    boundary: boundary(file, state.offset) });
  states.set(file, state);
  return { state, lines };
}

// Restore once per scanner/history pair. A cursor belongs to the same database
// as its imported events; copying it to a fresh history would skip those events.
function restore(scanner, history, source, scope) {
  if (!history || scanner.checkpointHistory === history) return;
  scanner.checkpointHistory = history;
  if (!scanners.has(history)) scanners.set(history, new Map());
  scanners.get(history).set(source, scanner);
  const initial = JSON.stringify(scanner.checkpoint());
  scanner.committedState = initial;
  const saved = history.loadCache(`scan-checkpoint:${source}:v1`)?.value;
  if (saved?.version === 1 && saved.scope === JSON.stringify(scope)) {
    try {
      scanner.restore(saved.state);
      scanner.committedState = JSON.stringify(saved.state);
      scanner.lastCheckpoint = JSON.stringify(saved);
    } catch { scanner.restore(JSON.parse(initial)); }
  }
}

function commit(scanner, history, source, scope) {
  if (!scanner || !history || scanner.checkpointHistory !== history) return;
  const value = { version: 1, scope: JSON.stringify(scope), state: scanner.checkpoint() };
  const json = JSON.stringify(value);
  if (json === scanner.lastCheckpoint) return;
  // Call only after all events/observations from this scan have been committed.
  history.saveCache(`scan-checkpoint:${source}:v1`, value);
  scanner.lastCheckpoint = json;
  scanner.committedState = JSON.stringify(value.state);
}

function rollback(history, source) {
  const scanner = scanners.get(history)?.get(source);
  if (scanner?.committedState) scanner.restore(JSON.parse(scanner.committedState));
}

module.exports = { readLines, restore, commit, rollback };

const fs = require('node:fs');
const { createHash } = require('node:crypto');
const scanners = new WeakMap();
const committed = new WeakMap();
const SNAPSHOT_TABLE = 'codex_checkpoint_snapshots';
const SPLIT_THRESHOLD = 1000;

function loadSplit(history, saved) {
  if (!saved.sessionSnapshotsStored) return saved;
  const { scope, snapshotCount } = saved;
  const select = history.db.prepare(`SELECT snapshot_key, value FROM ${SNAPSHOT_TABLE} WHERE scope = ? ORDER BY snapshot_key`);
  const lookup = history.db.prepare(`SELECT value FROM ${SNAPSHOT_TABLE} WHERE scope = ? AND snapshot_key = ?`);
  // Feed restore one row at a time. The lookup closes over the scope and SQL
  // statement only, and never becomes part of the serialized checkpoint.
  saved.state.sessionSnapshots = (function* () {
    let count = 0;
    for (const row of select.iterate(scope)) {
      yield [row.snapshot_key, JSON.parse(row.value)];
      count++;
    }
    if (!Number.isSafeInteger(snapshotCount) || count !== snapshotCount) throw new Error('Invalid split checkpoint');
  })();
  saved.state.loadSessionSnapshot = key => JSON.parse(lookup.get(scope, key).value);
  return saved;
}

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
  if (state && !changed && stat.size === state.size && state.tailChecked) return { state, lines: [], changed: false };
  if (!state) state = { ...initial, offset: 0 };
  const bytes = Buffer.alloc(stat.size - state.offset);
  const fd = fs.openSync(file, 'r');
  let read = 0;
  try {
    while (read < bytes.length) {
      const count = fs.readSync(fd, bytes, read, bytes.length - read, state.offset + read);
      if (!count) break;
      read += count;
    }
  }
  finally { fs.closeSync(fd); }
  const end = bytes.subarray(0, read).lastIndexOf(10) + 1;
  const lines = end ? bytes.subarray(0, end).toString('utf8').split(/\r?\n/).slice(0, -1) : [];
  state.offset += end;
  Object.assign(state, { identity, size: stat.size, tailChecked: read === bytes.length,
    mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    boundary: boundary(file, state.offset) });
  states.set(file, state);
  return { state, lines, changed: true };
}

// Restore once per scanner/history pair. A cursor belongs to the same database
// as its imported events; copying it to a fresh history would skip those events.
function restore(scanner, history, source, scope) {
  if (!history || scanner.checkpointHistory === history) return;
  scanner.checkpointHistory = history;
  if (!scanners.has(history)) scanners.set(history, new Map());
  scanners.get(history).set(source, scanner);
  const initial = JSON.stringify({ version: 1, scope: JSON.stringify(scope), state: scanner.checkpoint() });
  let json = initial;
  const saved = history.loadCache(`scan-checkpoint:${source}:v1`)?.value;
  if (saved?.version === 1 && saved.scope === JSON.stringify(scope)) {
    try {
      scanner.restore(loadSplit(history, saved).state);
      if (saved.sessionSnapshotsStored) saved.state.sessionSnapshots = [];
      json = JSON.stringify(saved);
    } catch { scanner.restore(JSON.parse(initial).state); }
  }
  // Keep only the compact metadata for split checkpoints; rollback reloads rows.
  if (saved?.sessionSnapshotsStored && json !== initial) {
    scanner.dirtySessionSnapshots.clear();
  }
  committed.set(scanner, { json, revision: scanner.checkpointRevision, scope: JSON.stringify(scope), saved: json !== initial });
}

function commit(scanner, history, source, scope) {
  if (!scanner || !history || scanner.checkpointHistory !== history) return;
  const previous = committed.get(scanner);
  const scopeKey = JSON.stringify(scope);
  if (previous?.saved && Number.isSafeInteger(scanner.checkpointRevision)
    && previous.revision === scanner.checkpointRevision && previous.scope === scopeKey) return;
  const split = source === 'codex' && history.db && scanner.dirtySessionSnapshots
    && (scanner.sessionSnapshots.size >= SPLIT_THRESHOLD || JSON.parse(previous?.json || '{}').sessionSnapshotsStored);
  const value = { version: 1, scope: scopeKey, state: scanner.checkpoint(split ? { omitSessionSnapshots: true } : undefined) };
  if (split) {
    const migrating = !JSON.parse(previous?.json || '{}').sessionSnapshotsStored;
    const dirty = migrating ? scanner.sessionSnapshots.keys() : scanner.dirtySessionSnapshots;
    value.state.sessionSnapshots = [];
    value.sessionSnapshotsStored = true;
    value.snapshotCount = scanner.sessionSnapshots.size;
    const json = JSON.stringify(value);
    history.db.exec('BEGIN IMMEDIATE');
    try {
      history.db.exec(`CREATE TABLE IF NOT EXISTS ${SNAPSHOT_TABLE} (scope TEXT NOT NULL, snapshot_key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(scope, snapshot_key))`);
      if (migrating) history.db.prepare(`DELETE FROM ${SNAPSHOT_TABLE} WHERE scope = ?`).run(scopeKey);
      const put = history.db.prepare(`INSERT INTO ${SNAPSHOT_TABLE}(scope, snapshot_key, value) VALUES(?,?,?) ON CONFLICT(scope, snapshot_key) DO UPDATE SET value=excluded.value`);
      for (const key of dirty) put.run(scopeKey, key, JSON.stringify(scanner.sessionSnapshots.get(key)));
      history.saveCacheSerialized(`scan-checkpoint:${source}:v1`, json);
      history.db.exec('COMMIT');
    } catch (error) {
      try { history.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    scanner.dirtySessionSnapshots.clear();
    committed.set(scanner, { json, revision: scanner.checkpointRevision, scope: scopeKey, saved: true });
    return;
  }
  const json = JSON.stringify(value);
  if (json === previous?.json && previous.saved) {
    previous.revision = scanner.checkpointRevision;
    return;
  }
  // Call only after all events/observations from this scan have been committed.
  const key = `scan-checkpoint:${source}:v1`;
  if (history.saveCacheSerialized) history.saveCacheSerialized(key, json);
  else history.saveCache(key, value);
  committed.set(scanner, { json, revision: scanner.checkpointRevision, scope: scopeKey, saved: true });
}

function rollback(history, source) {
  const scanner = scanners.get(history)?.get(source);
  const state = scanner && committed.get(scanner);
  if (state) {
    const saved = loadSplit(history, JSON.parse(state.json));
    scanner.restore(saved.state);
    if (saved.sessionSnapshotsStored) scanner.dirtySessionSnapshots.clear();
    state.revision = scanner.checkpointRevision;
  }
}

module.exports = { readLines, restore, commit, rollback };

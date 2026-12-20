// SQL-only persistent revisions observe every connection and roll back with data.
// Parameter evidence and unrelated cache writes do not invalidate usage/prices.
class HistoryReadCache {
  constructor(db) {
    this.db = db;
    this.entries = new Map();
    // Keep one current range per source, including a bounded number of large
    // active views. Never retain old generations or duplicate an all-source view.
    this.largeEntries = new Map();
    this.epochs = new Map();
    this.maxRows = 100_000;
    this.maxEntryRows = 50_000;
    db.exec(`CREATE TABLE IF NOT EXISTS widget_read_revisions (
      kind TEXT NOT NULL, source TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(kind,source))`);
    const bump = (kind, source) => `INSERT INTO widget_read_revisions VALUES ('${kind}',${source},1)
      ON CONFLICT(kind,source) DO UPDATE SET revision=revision+1;`;
    for (const [table, kind, source] of [
      ["usage_events", "events", "source"],
      ["quota_samples", "quota", "source"],
      ["codex_quota_observations", "quota", null],
      ["pricing_snapshots", "pricing", null],
    ]) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
      const changed = columns.map(name => {
        const quoted = `"${name.replaceAll('"', '""')}"`;
        return `OLD.${quoted} IS NOT NEW.${quoted}`;
      }).join(" OR ");
      for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
        const upgradeEventTrigger = table === "usage_events" && operation === "UPDATE";
        if (upgradeEventTrigger) db.exec("DROP TRIGGER IF EXISTS widget_revision_v1_usage_events_UPDATE");
        const version = upgradeEventTrigger ? 2 : 1;
        const row = operation === "DELETE" ? "OLD" : "NEW";
        const sourceSql = source ? `${row}.${source}` : table === "codex_quota_observations" ? "'codex'" : "'*'";
        db.exec(`CREATE TRIGGER IF NOT EXISTS widget_revision_v${version}_${table}_${operation}
          AFTER ${operation} ON ${table}
          ${operation === "UPDATE" ? `WHEN ${changed}` : ""}
          BEGIN
            ${bump(kind, sourceSql)}
            ${operation === "UPDATE" && source ? `INSERT INTO widget_read_revisions SELECT '${kind}',OLD.${source},1
              WHERE OLD.${source} IS NOT NEW.${source}
              ON CONFLICT(kind,source) DO UPDATE SET revision=revision+1;` : ""}
          END`);
      }
    }
    // Switching from legacy quota samples to provenance observations changes
    // the meaning of the quota query even when neither table changed.
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
      const row = operation === "DELETE" ? "OLD" : "NEW";
      const when = operation === 'UPDATE'
        ? "OLD.key='codex-provenance-samples-v1' OR NEW.key='codex-provenance-samples-v1'"
        : `${row}.key='codex-provenance-samples-v1'`;
      db.exec(`CREATE TRIGGER IF NOT EXISTS widget_revision_v1_provenance_${operation}
        AFTER ${operation} ON app_cache WHEN ${when}
        BEGIN ${bump('quota', "'*'")} END`);
    }
    this.changeStatement = db.prepare('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version');
    this.revisionStatement = db.prepare('SELECT kind,source,revision FROM widget_read_revisions');
    this.revisions = new Map();
    this.sync();
  }

  invalidate(kind, source) {
    this.epochs.set(kind, (this.epochs.get(kind) || 0) + 1);
    for (const [key, entry] of this.entries) {
      if (entry.kind === kind && (source == null || !entry.sources || entry.sources.includes(source))) this.entries.delete(key);
    }
    for (const [key, entry] of this.largeEntries) {
      if (entry.kind === kind && (source == null || !entry.sources || entry.sources.includes(source))) this.largeEntries.delete(key);
    }
  }

  revision(kind) { this.sync(); return this.epochs.get(kind) || 0; }

  get(kind, key, sources, read) {
    // Never retain uncommitted rows: rollback itself does not fire triggers.
    // Older SQLite runtimes without this property use uncached reads safely.
    if (this.db.isTransaction !== false) return read();
    this.sync();
    const cacheKey = `${kind}:${key}`;
    let entry = this.entries.get(cacheKey) || this.largeEntry(kind, cacheKey);
    if (!entry) {
      const value = read();
      if ((kind === "events" || kind === "quota") && Array.isArray(value)) value.forEach(Object.freeze);
      entry = { kind, sources, value };
      this.retain(cacheKey, entry);
    }
    return entry.value;
  }

  sync() {
    if (this.db.isTransaction !== false) return;
    const { local, external } = this.changeStatement.get();
    if (local === this.local && external === this.external) return;
    const next = new Map();
    for (const { kind, source, revision } of this.revisionStatement.all()) {
      const key = JSON.stringify([kind, source]);
      next.set(key, revision);
      if (this.revisions.get(key) !== revision) this.invalidate(kind, source === '*' ? null : source);
    }
    for (const key of this.revisions.keys()) if (!next.has(key)) {
      const [kind, source] = JSON.parse(key);
      this.invalidate(kind, source === '*' ? null : source);
    }
    this.revisions = next;
    this.local = local;
    this.external = external;
  }

  retain(key, entry) {
    this.entries.delete(key);
    this.largeEntries.delete(key);
    if (Array.isArray(entry.value) && entry.value.length > this.maxEntryRows) {
      this.retainLarge(key, entry);
      return;
    }
    this.entries.set(key, entry);
    let rows = 0;
    for (const item of this.entries.values()) if (Array.isArray(item.value)) rows += item.value.length;
    while (this.entries.size > 64 || rows > this.maxRows) {
      const oldest = this.entries.keys().next().value;
      const value = this.entries.get(oldest).value;
      const evicted = this.entries.get(oldest);
      if (Array.isArray(value)) rows -= value.length;
      this.entries.delete(oldest);
      if (evicted.start != null) this.retainLarge(oldest, evicted);
    }
  }

  largeEntry(kind, key) {
    return this.largeEntries.get(key);
  }

  retainLarge(key, entry) {
    this.largeEntries.delete(key);
    this.largeEntries.set(key, entry);
    while (this.largeEntries.size > 8) this.largeEntries.delete(this.largeEntries.keys().next().value);
  }

  range(kind, key, sources, start, end, read) {
    if (this.db.isTransaction !== false) return read(start, end);
    this.sync();
    const cacheKey = `${kind}:${key}`;
    let entry = this.entries.get(cacheKey) || this.largeEntry(kind, cacheKey);
    if (!entry || start < entry.start || end > entry.end) {
      let value, lower = start, upper = end;
      if (entry && start <= entry.end && end >= entry.start) {
        lower = Math.min(start, entry.start); upper = Math.max(end, entry.end);
        value = [...(start < entry.start ? read(start, entry.start) : []), ...entry.value,
          ...(end > entry.end ? read(entry.end, end) : [])];
      } else value = read(start, end);
      value.forEach(Object.freeze);
      entry = { kind, sources, start: lower, end: upper, value };
      this.retain(cacheKey, entry);
    }
    const lowerBound = timestamp => {
      let lo = 0, hi = entry.value.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (entry.value[mid].timestamp < timestamp) lo = mid + 1; else hi = mid; }
      return lo;
    };
    return entry.value.slice(lowerBound(start), lowerBound(end));
  }
}

module.exports = { HistoryReadCache };

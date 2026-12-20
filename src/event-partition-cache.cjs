// UTC-day partitions only affect reuse; callers keep their exact time bounds.
// SQL triggers cover other connections, deletes, source moves and date moves.
const DAY = 86400000;
class EventPartitionCache {
  constructor(db) {
    this.db = db; this.entries = new Map(); this.maxRows = 200000; this.maxEntries = 512;
    db.exec(`CREATE TABLE IF NOT EXISTS widget_event_days (
      source TEXT NOT NULL, day INTEGER NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(source,day))`);
    const changed = db.prepare('PRAGMA table_info(usage_events)').all().map(({name}) => {
      const column = `"${name.replaceAll('"', '""')}"`;
      return `OLD.${column} IS NOT NEW.${column}`;
    }).join(' OR ');
    const bump = row => `INSERT INTO widget_event_days VALUES(${row}.source,
      CAST(${row}.timestamp / ${DAY} AS INTEGER) - CASE WHEN ${row}.timestamp < 0 AND ${row}.timestamp % ${DAY} != 0 THEN 1 ELSE 0 END,1)
      ON CONFLICT(source,day) DO UPDATE SET revision=revision+1;`;
    db.exec('DROP TRIGGER IF EXISTS widget_event_days_v1_UPDATE');
    for (const op of ['INSERT','UPDATE','DELETE']) db.exec(`CREATE TRIGGER IF NOT EXISTS widget_event_days_${op === 'UPDATE' ? 'v2' : 'v1'}_${op}
      AFTER ${op} ON usage_events ${op === 'UPDATE' ? `WHEN ${changed}` : ''}
      BEGIN ${op === 'INSERT' ? bump('NEW') : op === 'DELETE' ? bump('OLD') : bump('OLD') + bump('NEW')} END`);
    this.revision = db.prepare('SELECT revision FROM widget_event_days WHERE source=? AND day=?');
    this.summaries = new Map();
  }

  // Keep compact rollups separate from the row cache. A read transaction pins
  // both revisions and rows to one snapshot, including across external writes.
  summarize(kind, start, end, read, { local = false } = {}) {
    if (!(end > start)) return [];
    if (this.db.isTransaction !== false) return [read(start, end)];
    this.db.exec('BEGIN');
    try {
      const last = this.db.prepare('SELECT MAX(timestamp) AS t FROM usage_events WHERE timestamp < ?').get(end).t;
      if (last == null || last < start) return [];
      end = Math.min(end, last + 1);
      const versions = new Map();
      for (const row of this.db.prepare('SELECT day,source,revision FROM widget_event_days ORDER BY source,day').iterate()) {
        if (!versions.has(row.day)) versions.set(row.day, []);
        versions.get(row.day).push([row.source, row.revision]);
      }
      // Seek to occupied days, including pre-trigger history and sparse imports.
      const first = this.db.prepare(`SELECT timestamp ${local ? `,
        date(timestamp / 1000, 'unixepoch', 'localtime') AS date,
        unixepoch(date(timestamp / 1000, 'unixepoch', 'localtime', '+1 day'), 'utc') * 1000 AS midnight` : ''}
        FROM usage_events WHERE timestamp >= ? ORDER BY timestamp LIMIT 1`);
      const parts = [];
      const lower = start;
      while (start < end) {
        const row = first.get(start);
        if (!row || row.timestamp >= end) break;
        start = row.timestamp;
        const day = Math.floor(start / DAY);
        const to = Math.min(end, local ? row.midnight : (day + 1) * DAY);
        if (!(to > start)) return [read(lower, end)];
        const revisions = [];
        for (let i = day; i * DAY < to; i++) revisions.push(versions.get(i));
        const key = JSON.stringify([kind, local ? row.date : day]);
        const signature = JSON.stringify([start, to, revisions]);
        let entry = this.summaries.get(key);
        if (entry?.signature !== signature) entry = { signature, value: read(start, to) };
        this.summaries.delete(key);
        this.summaries.set(key, entry);
        if (this.summaries.size > 1024) this.summaries.delete(this.summaries.keys().next().value);
        parts.push(entry.value);
        start = to;
      }
      return parts;
    } finally {
      this.db.exec('ROLLBACK');
    }
  }
  range(source, start, end, read) {
    if (this.db.isTransaction !== false || !Number.isFinite(start) || !Number.isFinite(end)) return read(start,end);
    const result = [];
    for (let from = start; from < end;) {
      const day = Math.floor(from / DAY), to = Math.min(end, (day + 1) * DAY);
      const key = JSON.stringify([source,day]), revision = this.revision.get(source,day)?.revision || 0;
      let entry = this.entries.get(key);
      if (!entry || entry.revision !== revision || to < entry.start || from > entry.end) entry = { revision, start: from, end: to, rows: read(from,to) };
      else if (from < entry.start || to > entry.end) {
        entry = { revision, start: Math.min(from,entry.start), end: Math.max(to,entry.end), rows: [
          ...(from < entry.start ? read(from,entry.start) : []), ...entry.rows,
          ...(to > entry.end ? read(entry.end,to) : []),
        ] };
      }
      entry.rows.forEach(Object.freeze);
      this.entries.delete(key); this.entries.set(key,entry);
      for (const row of entry.rows) if (row.timestamp >= from && row.timestamp < to) result.push(row);
      from = to;
    }
    let size = 0; for (const entry of this.entries.values()) size += entry.rows.length;
    while (this.entries.size > this.maxEntries || size > this.maxRows) {
      const oldest = this.entries.keys().next().value;
      size -= this.entries.get(oldest).rows.length; this.entries.delete(oldest);
    }
    return result;
  }
}
module.exports = { EventPartitionCache };

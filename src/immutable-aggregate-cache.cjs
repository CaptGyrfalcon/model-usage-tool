// Only immutable history rows can be reused. Compare the selected rows, rather
// than rounding time: rolling-window boundaries and corrected rows invalidate
// immediately, even if the event count stays the same.
class ImmutableAggregateCache {
  constructor(limit = 32, maxIdentities = 200_000) {
    this.limit = limit;
    this.entries = [];
    this.maxIdentities = maxIdentities;
    this.identities = new WeakMap();
    this.nextIdentity = 0;
  }

  get(key, rows, build) {
    const index = this.entries.findIndex(entry => entry.key === key && entry.ids.length === rows.length
      && entry.ids.every((id, i) => id === this.identities.get(rows[i])));
    if (index >= 0) {
      const [entry] = this.entries.splice(index, 1);
      this.entries.push(entry);
      return structuredClone(entry.value);
    }
    const value = build();
    if (rows.length <= this.maxIdentities && rows.every(row => Object.isFrozen(row) && (!row.tokenUsage || Object.isFrozen(row.tokenUsage)))) {
      // Exact numeric identities do not keep older generations of rows alive.
      const ids = Float64Array.from(rows, row => {
        if (!this.identities.has(row)) this.identities.set(row, ++this.nextIdentity);
        return this.identities.get(row);
      });
      this.entries.push({ key, ids, value: structuredClone(value) });
      let size = this.entries.reduce((sum, entry) => sum + entry.ids.length, 0);
      while (this.entries.length > this.limit || size > this.maxIdentities) size -= this.entries.shift().ids.length;
    }
    return value;
  }
}

module.exports = { ImmutableAggregateCache };

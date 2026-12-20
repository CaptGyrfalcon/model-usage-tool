const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { CURSOR_EVENT_KEY_PREFIX, cursorEventKeyFromLegacy, codexOrigins } = require("./identity.cjs");
const { quotaModelFilter } = require("./antigravity-pricing.cjs");

const APP_DIR = path.join(os.homedir(), "AppData", "Roaming", "cursor-usage-widget");
const HISTORY_DB_PATH = path.join(APP_DIR, "usage-history.sqlite");
const LEGACY_HISTORY_PATH = path.join(APP_DIR, "history.json");
const eventRowOrder = new WeakMap();
const officialEventCache = new WeakMap();
const officialPriceByEvent = new WeakMap();
const apiCostSql = "json_extract(api_price, '$.equivalentCostCents')";
const quotaConsumptionRange = `source = ? AND timestamp >= ? AND timestamp < ?
  AND (source != 'codex' OR lower(model) NOT LIKE '%spark%')`;
const localQuotaUsagePools = new Map([
  ["devin-1440", "devin"], ["devin-10080", "devin"],
  ["kimi-300", "kimi"], ["kimi-10080", "kimi"], ["kimi-month-total", "kimi"], ["kimi-month-code", "kimi"],
  ["zcode-300", "zcode"], ["zcode-10080", "zcode"],
]);
const apiPriceEvidence = ["model", "timestamp", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
  "cache_write_1h_tokens", "fast", "service_tier", "pricing_snapshot_id", "billing_kind", "billing_currency",
  "billing_date", "billing_amount", "billing_basis", "fx_rate", "fx_date", "fx_source"];
const codexUnificationWhere = `source = 'codex'
  AND quota_equivalent_cost_cents IS NOT NULL AND (
    equivalent_cost_cents IS NULL
    OR ABS(equivalent_cost_cents - quota_equivalent_cost_cents) > 0.000001
    OR ABS(COALESCE(equivalent_cost_low_cents, -1) - COALESCE(quota_equivalent_cost_low_cents, -1)) > 0.000001
    OR ABS(COALESCE(equivalent_cost_high_cents, -1) - COALESCE(quota_equivalent_cost_high_cents, -1)) > 0.000001)`;

function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function quotaQuietMs(windowMinutes) {
  const minutes = Number(windowMinutes);
  const quietMinutes = !Number.isFinite(minutes) || minutes <= 0 ? 30 : minutes <= 360 ? 5 : minutes <= 1440 ? 15 : 30;
  return quietMinutes * 60_000;
}

function quotaPoint(sample) {
  return {
    timestamp: Number(sample.timestamp),
    usedPercent: sample.usedPercent ?? sample.used_percent ?? null,
    windowMinutes: sample.windowMinutes ?? sample.window_minutes ?? null,
    resetsAt: sample.resetsAt ?? sample.resets_at ?? null,
    startsAt: sample.startsAt ?? sample.starts_at ?? null,
    planType: sample.planType || sample.plan_type || null,
  };
}

function quotaValueSame(left, right) {
  return left == null ? right == null : right != null && Number(left) === Number(right);
}

// Flat readings stay on the chart, but not at every refresh. A percent, window,
// reset, start, or known plan change is kept immediately.
function quotaSampleKept(previous, next) {
  if (!previous) return true;
  const percentSame = previous.usedPercent == null ? next.usedPercent == null
    : next.usedPercent != null && Math.abs(Number(previous.usedPercent) - Number(next.usedPercent)) < 0.01;
  const planChanged = previous.planType && next.planType && previous.planType !== next.planType;
  const unchanged = percentSame && !planChanged
    && quotaValueSame(previous.windowMinutes, next.windowMinutes)
    && quotaValueSame(previous.resetsAt, next.resetsAt)
    && quotaValueSame(previous.startsAt, next.startsAt);
  return !(unchanged && next.timestamp >= previous.timestamp && next.timestamp - previous.timestamp < quotaQuietMs(next.windowMinutes));
}

function upsertCost(column) {
  return `CASE
    WHEN usage_events.billing_kind = 'estimated' AND excluded.billing_kind = 'estimated' THEN excluded.${column}
    WHEN usage_events.pricing_status = 'unavailable' THEN excluded.${column}
    WHEN excluded.tier_source = 'response' AND COALESCE(usage_events.tier_source, '') != 'response' THEN COALESCE(excluded.${column}, usage_events.${column})
    ELSE COALESCE(usage_events.${column}, excluded.${column})
  END`;
}

function eventFilter({ sources, query = "" } = {}) {
  const sourceList = Array.isArray(sources) ? sources.filter(Boolean) : sources ? [sources] : [];
  const clauses = ["1 = 1"];
  const params = [];
  if (sourceList.length) {
    clauses.push(`source IN (${sourceList.map(() => "?").join(",")})`);
    params.push(...sourceList);
  }
  const needle = String(query || "").trim();
  if (needle) {
    const like = `%${needle.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    const origins = Object.keys(codexOrigins).filter(key => codexOrigins[key].toLowerCase().includes(needle.toLowerCase()));
    const subqueries = origins.map(() => "(source='codex' AND event_key GLOB ?)");
    clauses.push(["(model LIKE ? ESCAPE '\\' OR IFNULL(effort, '') LIKE ? ESCAPE '\\'", ...subqueries].join(" OR ") + ")");
    params.push(like, like);
    for (const key of origins) params.push("codex:extra:" + key + ":*");
  }
  const where = clauses.join(" AND ");
  return { where, params };
}

function eventFromRow(row) {
  const kind = row.source === "codex" && row.event_key?.startsWith("codex:extra:") && row.event_key.split(":")[2];
  return {
    ...(kind && Object.hasOwn(codexOrigins, kind) ? { usageOrigin: codexOrigins[kind] } : {}),
    source: row.source,
    eventKey: row.event_key,
    accountKey: row.account_key || null,
    timestamp: Number(row.timestamp),
    model: row.model,
    effort: row.effort,
    fast: row.fast === 1,
    fastKnown: row.fast != null,
    tierSource: row.tier_source || null,
    pool: row.pool,
    input: Number(row.input_tokens) || 0,
    output: Number(row.output_tokens) || 0,
    cacheRead: Number(row.cache_read_tokens) || 0,
    cacheWrite: Number(row.cache_write_tokens) || 0,
    reasoning: Number(row.reasoning_tokens) || 0,
    equivalentCostCents: row.equivalent_cost_cents,
    equivalentCostLowCents: row.equivalent_cost_low_cents,
    equivalentCostHighCents: row.equivalent_cost_high_cents,
    inputCostCents: row.input_cost_cents,
    cacheReadCostCents: row.cache_read_cost_cents,
    cacheWriteCostCents: row.cache_write_cost_cents,
    outputCostCents: row.output_cost_cents,
    billingCurrency: row.billing_currency,
    billingAmount: row.billing_amount,
    billingDate: row.billing_date,
    billingKind: row.billing_kind,
    billingBasis: row.billing_basis ? JSON.parse(row.billing_basis) : null,
    fxRate: row.fx_rate,
    fxDate: row.fx_date,
    fxSource: row.fx_source,
    pricingStatus: row.pricing_status,
    count: row.request_count,
  };
}

function publicApiEvent(event, serialized) {
  const { quotaEquivalentCostCents, quotaEquivalentCostLowCents, quotaEquivalentCostHighCents,
    equivalentCostLowCents, equivalentCostHighCents, ...row } = event;
  const price = serialized ? JSON.parse(serialized) : {};
  return { ...row, costCents: null, equivalentCostCents: null, inputCostCents: null, outputCostCents: null,
    cacheCostCents: null, cacheReadCostCents: null, cacheWriteCostCents: null, pricingStatus: "unavailable", ...price };
}

class UsageHistory {
  constructor(dbPath = HISTORY_DB_PATH) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS usage_events (
        source TEXT NOT NULL,
        event_key TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        model TEXT NOT NULL,
        effort TEXT,
        fast INTEGER,
        pool TEXT,
        service_tier TEXT,
        tier_source TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cost_cents REAL,
        input_cost_cents REAL,
        cache_read_cost_cents REAL,
        cache_write_cost_cents REAL,
        cache_cost_cents REAL,
        output_cost_cents REAL,
        equivalent_cost_cents REAL,
        equivalent_cost_low_cents REAL,
        equivalent_cost_high_cents REAL,
        quota_equivalent_cost_cents REAL,
        quota_equivalent_cost_low_cents REAL,
        quota_equivalent_cost_high_cents REAL,
        pricing_snapshot_id INTEGER,
        pricing_status TEXT,
        request_count INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (source, event_key)
      );
      CREATE INDEX IF NOT EXISTS idx_usage_events_time ON usage_events(timestamp);
      CREATE INDEX IF NOT EXISTS idx_usage_events_source_time ON usage_events(source, timestamp);
      CREATE TABLE IF NOT EXISTS quota_samples (
        source TEXT NOT NULL,
        pool TEXT NOT NULL,
        bucket INTEGER NOT NULL,
        timestamp INTEGER NOT NULL,
        used_percent REAL,
        window_minutes INTEGER,
        resets_at INTEGER,
        starts_at INTEGER,
        PRIMARY KEY (source, pool, bucket)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_samples_time ON quota_samples(source, timestamp);
      CREATE TABLE IF NOT EXISTS balance_samples (
        source TEXT NOT NULL, account_key TEXT NOT NULL, currency TEXT NOT NULL,
        timestamp INTEGER NOT NULL, total REAL NOT NULL, topped_up REAL NOT NULL, granted REAL NOT NULL,
        PRIMARY KEY (source, account_key, currency, timestamp)
      );
      CREATE TABLE IF NOT EXISTS codex_quota_observations (
        sample_key TEXT PRIMARY KEY, pool TEXT NOT NULL, timestamp INTEGER NOT NULL,
        used_percent REAL, window_minutes INTEGER, resets_at INTEGER, plan_type TEXT,
        origin TEXT NOT NULL, origin_path TEXT, session_id TEXT, record_index INTEGER,
        record_fingerprint TEXT, quality TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_codex_observations_time ON codex_quota_observations(timestamp);
      CREATE INDEX IF NOT EXISTS idx_codex_observations_session_time ON codex_quota_observations(session_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_codex_observations_pool_time ON codex_quota_observations(pool, quality, timestamp);
      CREATE TABLE IF NOT EXISTS app_cache (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cursor_local_turns (
        account_key TEXT NOT NULL, turn_key TEXT NOT NULL, composer_key TEXT NOT NULL,
        timestamp INTEGER NOT NULL, model TEXT NOT NULL, fast INTEGER NOT NULL,
        effort TEXT, context TEXT, observed_at INTEGER NOT NULL,
        PRIMARY KEY (account_key,turn_key)
      );
      CREATE TABLE IF NOT EXISTS cursor_local_calls (
        account_key TEXT NOT NULL, call_key TEXT NOT NULL, turn_key TEXT NOT NULL,
        timestamp INTEGER NOT NULL, PRIMARY KEY (account_key,call_key)
      );
      CREATE INDEX IF NOT EXISTS idx_cursor_local_calls_time ON cursor_local_calls(account_key,timestamp);
      CREATE TABLE IF NOT EXISTS cursor_local_call_intervals (
        account_key TEXT NOT NULL, call_key TEXT NOT NULL, turn_key TEXT NOT NULL,
        start_timestamp INTEGER NOT NULL, end_timestamp INTEGER NOT NULL,
        PRIMARY KEY (account_key,call_key,start_timestamp)
      );
      CREATE INDEX IF NOT EXISTS idx_cursor_local_intervals_time
        ON cursor_local_call_intervals(account_key,start_timestamp,end_timestamp);
      CREATE TABLE IF NOT EXISTS pricing_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fetched_at INTEGER NOT NULL,
        status TEXT NOT NULL,
        source_urls TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
    `);
    this.ensureUsageColumns();
    if (!this.db.prepare("PRAGMA table_info(balance_samples)").all().some((column) => column.name === "origin")) {
      this.db.exec("ALTER TABLE balance_samples ADD COLUMN origin TEXT NOT NULL DEFAULT 'observed'");
    }
    if (!this.db.prepare("PRAGMA table_info(quota_samples)").all().some((column) => column.name === "starts_at")) {
      this.db.exec("ALTER TABLE quota_samples ADD COLUMN starts_at INTEGER");
    }
    if (!this.db.prepare("PRAGMA table_info(quota_samples)").all().some((column) => column.name === "plan_type")) {
      this.db.exec("ALTER TABLE quota_samples ADD COLUMN plan_type TEXT");
    }
    this.migrateCursorSnapshotEvents();
    this.insertEvent = this.db.prepare(`
      INSERT INTO usage_events (
        source, event_key, timestamp, model, effort, fast, pool, service_tier, tier_source,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
        reasoning_tokens, cost_cents, input_cost_cents, cache_read_cost_cents,
        cache_write_cost_cents, cache_cost_cents,
        output_cost_cents, equivalent_cost_cents, equivalent_cost_low_cents,
        equivalent_cost_high_cents, quota_equivalent_cost_cents,
        quota_equivalent_cost_low_cents, quota_equivalent_cost_high_cents,
        pricing_snapshot_id, pricing_status, request_count, cache_write_1h_tokens,
        billing_currency, billing_amount, billing_date, fx_rate, fx_date, fx_source, billing_kind, billing_basis, account_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, event_key) DO UPDATE SET
        timestamp = CASE
          WHEN excluded.source = 'codex' THEN MIN(usage_events.timestamp, excluded.timestamp)
          ELSE excluded.timestamp
        END,
        model = excluded.model,
        effort = excluded.effort,
        fast = CASE
          WHEN excluded.tier_source = 'response' THEN excluded.fast
          WHEN usage_events.tier_source = 'response' THEN usage_events.fast
          ELSE COALESCE(excluded.fast, usage_events.fast)
        END,
        pool = COALESCE(excluded.pool, usage_events.pool),
        service_tier = CASE
          WHEN excluded.tier_source = 'response' THEN excluded.service_tier
          WHEN usage_events.tier_source = 'response' THEN usage_events.service_tier
          ELSE COALESCE(excluded.service_tier, usage_events.service_tier)
        END,
        tier_source = CASE
          WHEN excluded.tier_source = 'response' THEN 'response'
          WHEN usage_events.tier_source = 'response' THEN 'response'
          ELSE COALESCE(excluded.tier_source, usage_events.tier_source)
        END,
        input_tokens = excluded.input_tokens,
        output_tokens = excluded.output_tokens,
        cache_read_tokens = excluded.cache_read_tokens,
        cache_write_tokens = excluded.cache_write_tokens,
        reasoning_tokens = excluded.reasoning_tokens,
        cost_cents = COALESCE(usage_events.cost_cents, excluded.cost_cents),
        input_cost_cents = ${upsertCost("input_cost_cents")},
        cache_read_cost_cents = ${upsertCost("cache_read_cost_cents")},
        cache_write_cost_cents = ${upsertCost("cache_write_cost_cents")},
        cache_cost_cents = ${upsertCost("cache_cost_cents")},
        output_cost_cents = ${upsertCost("output_cost_cents")},
        equivalent_cost_cents = ${upsertCost("equivalent_cost_cents")},
        equivalent_cost_low_cents = ${upsertCost("equivalent_cost_low_cents")},
        equivalent_cost_high_cents = ${upsertCost("equivalent_cost_high_cents")},
        quota_equivalent_cost_cents = ${upsertCost("quota_equivalent_cost_cents")},
        quota_equivalent_cost_low_cents = ${upsertCost("quota_equivalent_cost_low_cents")},
        quota_equivalent_cost_high_cents = ${upsertCost("quota_equivalent_cost_high_cents")},
        pricing_snapshot_id = CASE
          WHEN usage_events.pricing_status IS NULL OR usage_events.pricing_status = 'unavailable'
            THEN COALESCE(excluded.pricing_snapshot_id, usage_events.pricing_snapshot_id)
          ELSE COALESCE(usage_events.pricing_snapshot_id, excluded.pricing_snapshot_id)
        END,
        pricing_status = CASE
          WHEN usage_events.pricing_status IS NULL OR usage_events.pricing_status = 'unavailable'
            THEN excluded.pricing_status
          ELSE COALESCE(usage_events.pricing_status, excluded.pricing_status)
        END,
        request_count = excluded.request_count,
        cache_write_1h_tokens = COALESCE(excluded.cache_write_1h_tokens, usage_events.cache_write_1h_tokens),
        billing_currency = COALESCE(usage_events.billing_currency, excluded.billing_currency),
        billing_amount = CASE WHEN usage_events.billing_kind = 'estimated' AND excluded.billing_kind = 'estimated'
          THEN excluded.billing_amount ELSE COALESCE(usage_events.billing_amount, excluded.billing_amount) END,
        billing_date = COALESCE(usage_events.billing_date, excluded.billing_date),
        fx_rate = COALESCE(usage_events.fx_rate, excluded.fx_rate),
        fx_date = COALESCE(usage_events.fx_date, excluded.fx_date),
        fx_source = COALESCE(usage_events.fx_source, excluded.fx_source),
        billing_kind = COALESCE(usage_events.billing_kind, excluded.billing_kind),
        billing_basis = COALESCE(usage_events.billing_basis, excluded.billing_basis),
        account_key = COALESCE(usage_events.account_key, excluded.account_key)
      -- A later token_count can repeat the same cumulative key with a
      -- different last_token_usage. Match collapseCumulativeEvents across
      -- refresh boundaries, while accepting tier evidence for the same usage.
      WHERE excluded.source <> 'codex' OR excluded.event_key NOT GLOB 'codex:v2:*'
        OR excluded.timestamp <= usage_events.timestamp
        OR (excluded.input_tokens = usage_events.input_tokens
          AND excluded.output_tokens = usage_events.output_tokens
          AND excluded.cache_read_tokens = usage_events.cache_read_tokens
          AND excluded.cache_write_tokens = usage_events.cache_write_tokens
          AND excluded.reasoning_tokens = usage_events.reasoning_tokens)
    `);
    this.insertQuota = this.db.prepare(`
      INSERT INTO quota_samples (source, pool, bucket, timestamp, used_percent, window_minutes, resets_at, starts_at, plan_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, pool, bucket) DO UPDATE SET
        timestamp = excluded.timestamp,
        used_percent = excluded.used_percent,
        window_minutes = excluded.window_minutes,
        plan_type = COALESCE(excluded.plan_type, quota_samples.plan_type),
        starts_at = CASE WHEN quota_samples.resets_at IS excluded.resets_at
          THEN COALESCE(excluded.starts_at, quota_samples.starts_at) ELSE excluded.starts_at END,
        resets_at = excluded.resets_at
    `);
    this.latestQuotaSample = this.db.prepare(`SELECT timestamp, used_percent, window_minutes, resets_at, starts_at, plan_type
      FROM quota_samples WHERE source = ? AND pool = ? ORDER BY bucket DESC LIMIT 1`);
    this.codexObservationByKey = this.db.prepare("SELECT sample_key FROM codex_quota_observations WHERE sample_key = ?");
    this.latestValidCodexObservation = this.db.prepare(`SELECT timestamp, used_percent, window_minutes, resets_at, plan_type
      FROM codex_quota_observations WHERE pool = ? AND quality = 'valid'
      ORDER BY timestamp DESC, sample_key DESC LIMIT 1`);
    this.insertCodexObservation = this.db.prepare(`INSERT INTO codex_quota_observations (
      sample_key, pool, timestamp, used_percent, window_minutes, resets_at, plan_type,
      origin, origin_path, session_id, record_index, record_fingerprint, quality
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    this.touchCodexObservation = this.db.prepare(`UPDATE codex_quota_observations
      SET origin_path = ?, quality = ? WHERE sample_key = ?`);
    this.cursorEventProgress = this.db.prepare(`
      SELECT input_tokens + output_tokens + cache_read_tokens + cache_write_tokens AS total_tokens,
             COALESCE(cost_cents, equivalent_cost_cents, 0) AS total_cost,
             pricing_status, account_key
      FROM usage_events WHERE source = 'cursor' AND event_key = ?
    `);
    this.deleteCursorEvent = this.db.prepare("DELETE FROM usage_events WHERE source = 'cursor' AND event_key = ?");
    // These small indexes contain only work still pending, including legacy
    // rows. SQLite maintains them for writes from every connection.
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS widget_pending_price_v1 ON usage_events(timestamp)
        WHERE pricing_status = 'unavailable'
          OR (equivalent_cost_cents IS NULL AND pricing_status IS NULL)
          OR (source = 'codex' AND quota_equivalent_cost_cents IS NULL);
      CREATE INDEX IF NOT EXISTS widget_pending_cache_v1 ON usage_events(timestamp)
        WHERE cache_cost_cents IS NOT NULL
          AND (cache_read_cost_cents IS NULL OR cache_write_cost_cents IS NULL)
          AND pricing_snapshot_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS widget_pending_codex_model_v1 ON usage_events(model)
        WHERE source = 'codex' AND equivalent_cost_cents IS NULL
          AND (pricing_status IS NULL OR pricing_status = 'unavailable');
      CREATE INDEX IF NOT EXISTS widget_pending_codex_equivalent_v1 ON usage_events(source)
        WHERE ${codexUnificationWhere};
    `);
    this.unifyCodexDollarEquivalent();
    this.normalizeUnknownTierCosts();
    this.migrateLegacyHistory();
    this.readCache = new (require("./history-read-cache.cjs").HistoryReadCache)(this.db);
    this.eventPartitions = new (require('./event-partition-cache.cjs').EventPartitionCache)(this.db);
    this.repriceEmptyApiPrices();
  }

  repriceEmptyApiPrices() {
    const markerKey = "api-price-reprice-v4"; // Retry missing prices after adding Gemini Helium.
    if (this.loadCache(markerKey)) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (!this.loadCache(markerKey)) {
        this.db.exec("UPDATE usage_events SET api_price = NULL WHERE api_price = '{}'");
        this.saveCache(markerKey, { at: Date.now() });
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  normalizeUnknownTierCosts() {
    // Existing unknown-tier estimates already selected the standard price;
    // retire their speculative Fast upper bounds without altering tier evidence.
    return this.db.prepare(`UPDATE usage_events SET
      equivalent_cost_low_cents = equivalent_cost_cents,
      equivalent_cost_high_cents = equivalent_cost_cents,
      quota_equivalent_cost_low_cents = quota_equivalent_cost_cents,
      quota_equivalent_cost_high_cents = quota_equivalent_cost_cents
      WHERE fast IS NULL AND pricing_status LIKE '%tier-unknown%'
        AND (equivalent_cost_low_cents IS NOT equivalent_cost_cents
          OR equivalent_cost_high_cents IS NOT equivalent_cost_cents
          OR quota_equivalent_cost_low_cents IS NOT quota_equivalent_cost_cents
          OR quota_equivalent_cost_high_cents IS NOT quota_equivalent_cost_cents)
    `).run().changes;
  }

  ensureUsageColumns() {
    const existing = new Set(this.db.prepare("PRAGMA table_info(usage_events)").all().map((row) => row.name));
    const columns = {
      account_key: "TEXT",
      input_cost_cents: "REAL",
      billing_currency: "TEXT",
      billing_amount: "TEXT",
      billing_date: "TEXT",
      billing_kind: "TEXT",
      billing_basis: "TEXT",
      fx_rate: "REAL",
      fx_date: "TEXT",
      fx_source: "TEXT",
      cache_read_cost_cents: "REAL",
      cache_write_cost_cents: "REAL",
      cache_cost_cents: "REAL",
      output_cost_cents: "REAL",
      equivalent_cost_cents: "REAL",
      equivalent_cost_low_cents: "REAL",
      equivalent_cost_high_cents: "REAL",
      pricing_snapshot_id: "INTEGER",
      pricing_status: "TEXT",
      pool: "TEXT",
      service_tier: "TEXT",
      tier_source: "TEXT",
      quota_equivalent_cost_cents: "REAL",
      quota_equivalent_cost_low_cents: "REAL",
      quota_equivalent_cost_high_cents: "REAL",
      cache_write_1h_tokens: "INTEGER",
      api_price: "TEXT",
    };
    for (const [name, type] of Object.entries(columns)) {
      if (!existing.has(name)) this.db.exec(`ALTER TABLE usage_events ADD COLUMN ${name} ${type}`);
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS widget_pending_api_price ON usage_events(source) WHERE api_price IS NULL;
      CREATE TRIGGER IF NOT EXISTS widget_api_price_evidence_changed
      AFTER UPDATE OF ${apiPriceEvidence.join(", ")}, pricing_status, equivalent_cost_cents ON usage_events
      WHEN old.api_price IS NOT NULL AND (${apiPriceEvidence.map((field) => `old.${field} IS NOT new.${field}`).join(" OR ")}
        OR (new.source = 'cursor' AND (old.pricing_status = 'api-total-unallocated' OR new.pricing_status = 'api-total-unallocated')
          AND (old.pricing_status IS NOT new.pricing_status OR old.equivalent_cost_cents IS NOT new.equivalent_cost_cents)))
      BEGIN
        UPDATE usage_events SET api_price = NULL WHERE source = new.source AND event_key = new.event_key;
      END;
      UPDATE usage_events SET pool = CASE
        WHEN source = 'codex' THEN 'codex'
        WHEN source = 'claude' THEN 'claude'
        WHEN lower(model) LIKE 'cursor-grok%' OR lower(model) LIKE 'grok-4%'
          OR lower(model) LIKE 'composer%' OR lower(model) LIKE 'vega%'
          OR lower(model) LIKE 'default%' THEN 'cursor-models'
        WHEN source = 'cursor' THEN 'other-models'
        ELSE pool
      END
      WHERE pool IS NULL
    `);
  }

  prepareApiPrices({ retryUnknown = false } = {}) {
    const pending = this.db.prepare("SELECT rowid, * FROM usage_events WHERE api_price IS NULL LIMIT 512");
    if (retryUnknown) this.db.exec("UPDATE usage_events SET api_price = NULL WHERE api_price = '{}'");
    if (!pending.get()) return;
    const { officialApiPrice, builtInSnapshot } = require("./pricing.cjs");
    const fallback = builtInSnapshot();
    const latest = this.latestPricingSnapshot();
    const snapshots = new Map();
    const update = this.db.prepare("UPDATE usage_events SET api_price = ? WHERE rowid = ? AND api_price IS NULL");
    for (;;) {
      this.db.exec("BEGIN IMMEDIATE");
      let batch;
      try {
        batch = pending.all();
        for (const row of batch) {
          const id = row.pricing_snapshot_id;
          if (!snapshots.has(id)) snapshots.set(id, this.pricingSnapshot(id) || latest);
          const event = { ...eventFromRow(row), serviceTier: row.service_tier, cacheWrite1h: row.cache_write_1h_tokens };
          const locked = snapshots.get(id);
          const price = officialApiPrice(event, locked, fallback)
            || (latest && latest !== locked ? officialApiPrice(event, latest, fallback) : null);
          update.run(JSON.stringify(price || {}), row.rowid);
        }
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
      if (batch.length < 512) break;
    }
  }

  getApiEvents(options) {
    this.prepareApiPrices();
    return this.getEvents({ ...options, copy: false }).map((event) => {
      let publicEvent = officialEventCache.get(event);
      if (!publicEvent) {
        publicEvent = Object.freeze(publicApiEvent(event, officialPriceByEvent.get(event)));
        officialEventCache.set(event, publicEvent);
      }
      return publicEvent;
    });
  }

  migrateCursorSnapshotEvents({ force = false } = {}) {
    const markerKey = "cursor-stable-event-key-v2";
    const previous = this.loadCache(markerKey);
    if (!force && previous) return previous.value;
    const rows = this.db.prepare(`
      SELECT rowid AS row_id, event_key, input_tokens, output_tokens,
             cache_read_tokens, cache_write_tokens,
             COALESCE(cost_cents, equivalent_cost_cents, 0) AS total_cost
      FROM usage_events WHERE source = 'cursor'
    `).all();
    const legacyRows = rows.filter((row) => !String(row.event_key).startsWith(CURSOR_EVENT_KEY_PREFIX));
    if (!legacyRows.length) {
      const result = { migrated: 0, removed: 0, duplicateGroups: 0, backupPath: null };
      this.saveCache(markerKey, result);
      return result;
    }
    const groups = new Map();
    for (const row of rows) {
      const targetKey = cursorEventKeyFromLegacy(row.event_key);
      if (!targetKey) continue;
      if (!groups.has(targetKey)) groups.set(targetKey, []);
      groups.get(targetKey).push(row);
    }
    const winner = (items) => items.reduce((best, row) => {
      if (!best) return row;
      const rowTokens = Number(row.input_tokens) + Number(row.output_tokens) + Number(row.cache_read_tokens) + Number(row.cache_write_tokens);
      const bestTokens = Number(best.input_tokens) + Number(best.output_tokens) + Number(best.cache_read_tokens) + Number(best.cache_write_tokens);
      if (rowTokens !== bestTokens) return rowTokens > bestTokens ? row : best;
      if (Number(row.total_cost) !== Number(best.total_cost)) return Number(row.total_cost) > Number(best.total_cost) ? row : best;
      return Number(row.row_id) > Number(best.row_id) ? row : best;
    }, null);
    const backupPath = this.dbPath === ":memory:" ? null : path.join(
      path.dirname(this.dbPath),
      `usage-history.pre-cursor-dedupe-${Date.now()}.sqlite`
    );
    if (backupPath) {
      const escaped = backupPath.replaceAll("'", "''");
      this.db.exec(`VACUUM INTO '${escaped}'`);
    }
    let removed = 0;
    let duplicateGroups = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [targetKey, items] of groups) {
        const keep = winner(items);
        if (items.length > 1) duplicateGroups += 1;
        for (const row of items) {
          if (row.row_id === keep.row_id) continue;
          this.db.prepare("DELETE FROM usage_events WHERE rowid = ?").run(row.row_id);
          removed += 1;
        }
        this.db.prepare("UPDATE usage_events SET event_key = ? WHERE rowid = ?").run(targetKey, keep.row_id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    const result = { migrated: legacyRows.length, removed, duplicateGroups, backupPath };
    this.saveCache(markerKey, result);
    return result;
  }

  migrateCodexCumulativeEvents(events) {
    const mappings = new Map();
    for (const event of events || []) {
      if (event?.source !== "codex" || !String(event.eventKey || "").startsWith("codex:v2:")) continue;
      for (const legacyKey of event.legacyEventKeys || []) {
        if (legacyKey && legacyKey !== event.eventKey) mappings.set(String(legacyKey), String(event.eventKey));
      }
    }
    if (!mappings.size) return { migrated: 0, removed: 0, duplicateGroups: 0, backupPath: null };

    const selectLegacy = this.db.prepare(`
      SELECT rowid AS row_id, event_key, timestamp
      FROM usage_events
      WHERE source = 'codex' AND event_key = ?
    `);
    const groups = new Map();
    for (const [legacyKey, targetKey] of mappings) {
      const row = selectLegacy.get(legacyKey);
      if (!row) continue;
      if (!groups.has(targetKey)) groups.set(targetKey, []);
      groups.get(targetKey).push(row);
    }
    if (!groups.size) return { migrated: 0, removed: 0, duplicateGroups: 0, backupPath: null };

    const backupPath = this.dbPath === ":memory:" ? null : path.join(
      path.dirname(this.dbPath),
      `usage-history.pre-codex-dedupe-${Date.now()}.sqlite`
    );
    if (backupPath) {
      const escaped = backupPath.replaceAll("'", "''");
      this.db.exec(`VACUUM INTO '${escaped}'`);
    }

    const selectTarget = this.db.prepare(`
      SELECT rowid AS row_id FROM usage_events
      WHERE source = 'codex' AND event_key = ?
    `);
    const deleteRow = this.db.prepare("DELETE FROM usage_events WHERE rowid = ?");
    const updateKey = this.db.prepare("UPDATE usage_events SET event_key = ? WHERE rowid = ?");
    let migrated = 0;
    let removed = 0;
    let duplicateGroups = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [targetKey, rows] of groups) {
        const target = selectTarget.get(targetKey);
        migrated += rows.length;
        if (rows.length > 1 || target) duplicateGroups += 1;
        if (target) {
          for (const row of rows) {
            deleteRow.run(row.row_id);
            removed += 1;
          }
          continue;
        }
        const keep = rows.reduce((best, row) => !best || Number(row.timestamp) < Number(best.timestamp) ? row : best, null);
        for (const row of rows) {
          if (row.row_id === keep.row_id) continue;
          deleteRow.run(row.row_id);
          removed += 1;
        }
        updateKey.run(targetKey, keep.row_id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { migrated, removed, duplicateGroups, backupPath };
  }

  upsertEvents(events, { transaction = true } = {}) {
    if (!Array.isArray(events) || !events.length) return 0;
    let count = 0;
    if (transaction) this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const event of events) {
        if (!event?.source || !event?.eventKey || !Number.isFinite(Number(event.timestamp))) continue;
        if (String(event.source) === "cursor") {
          const existing = this.cursorEventProgress.get(String(event.eventKey));
          if (existing) {
            if (!existing.account_key && event.accountKey) {
              this.db.prepare("UPDATE usage_events SET account_key = ? WHERE source = 'cursor' AND event_key = ?")
                .run(event.accountKey, event.eventKey);
            }
            const incomingTokens = finite(event.input) + finite(event.output) + finite(event.cacheRead) + finite(event.cacheWrite);
            const incomingCost = finite(event.costCents ?? event.equivalentCostCents);
            const hasMoreProgress = incomingTokens > finite(existing.total_tokens)
              || (incomingTokens === finite(existing.total_tokens) && incomingCost > finite(existing.total_cost) + 1e-9);
            const newlyPriced = existing.pricing_status === "unavailable" && event.equivalentCostCents != null;
            if (!hasMoreProgress && !newlyPriced) continue;
            this.deleteCursorEvent.run(String(event.eventKey));
          }
        }
        this.insertEvent.run(
          String(event.source),
          String(event.eventKey),
          Math.trunc(Number(event.timestamp)),
          String(event.model || "unknown"),
          event.effort == null ? null : String(event.effort),
          event.fastKnown === false ? null : event.fast ? 1 : 0,
          event.pool == null ? null : String(event.pool),
          event.serviceTier == null ? null : String(event.serviceTier),
          event.tierSource == null ? null : String(event.tierSource),
          Math.max(0, Math.trunc(finite(event.input))),
          Math.max(0, Math.trunc(finite(event.output))),
          Math.max(0, Math.trunc(finite(event.cacheRead))),
          Math.max(0, Math.trunc(finite(event.cacheWrite))),
          Math.max(0, Math.trunc(finite(event.reasoning))),
          event.costCents == null ? null : finite(event.costCents),
          event.inputCostCents == null ? null : finite(event.inputCostCents),
          event.cacheReadCostCents == null ? null : finite(event.cacheReadCostCents),
          event.cacheWriteCostCents == null ? null : finite(event.cacheWriteCostCents),
          event.cacheCostCents == null ? null : finite(event.cacheCostCents),
          event.outputCostCents == null ? null : finite(event.outputCostCents),
          event.equivalentCostCents == null ? null : finite(event.equivalentCostCents),
          event.equivalentCostLowCents == null ? null : finite(event.equivalentCostLowCents),
          event.equivalentCostHighCents == null ? null : finite(event.equivalentCostHighCents),
          event.quotaEquivalentCostCents == null ? null : finite(event.quotaEquivalentCostCents),
          event.quotaEquivalentCostLowCents == null ? null : finite(event.quotaEquivalentCostLowCents),
          event.quotaEquivalentCostHighCents == null ? null : finite(event.quotaEquivalentCostHighCents),
          event.pricingSnapshotId == null ? null : Math.trunc(finite(event.pricingSnapshotId)),
          event.pricingStatus == null ? null : String(event.pricingStatus),
          String(event.eventKey).startsWith("codex:review-turn:") ? 0 : Math.max(1, Math.trunc(finite(event.count, 1))),
          event.cacheWrite1h == null ? null : Math.max(0, Math.trunc(finite(event.cacheWrite1h))),
          event.billingCurrency || null,
          event.billingAmount == null ? null : String(event.billingAmount),
          event.billingDate || null,
          event.fxRate == null ? null : Number(event.fxRate),
          event.fxDate || null,
          event.fxSource || null,
          event.billingKind || (event.billingAmount != null ? 'official' : null),
          event.billingBasis ? JSON.stringify(event.billingBasis) : null,
          event.accountKey || null
        );
        count += 1;
      }
      if (transaction) this.db.exec("COMMIT");
    } catch (error) {
      if (transaction) this.db.exec("ROLLBACK");
      throw error;
    }
    return count;
  }

  applyCodexAccounting(snapshot, { version = require("./codex-accounting.cjs").VERSION, model = null, backupPath: requestedBackupPath = null } = {}) {
    if (this.loadCache(version)) return { updated: 0, alreadyApplied: true };
    const { priceEvent, modelKey } = require("./pricing.cjs");
    const { modelForEvent } = require("./codex-accounting.cjs");
    const targets = model == null ? null : new Set(Array.isArray(model) ? model : [model]);
    const backupPath = this.dbPath === ":memory:" ? null : requestedBackupPath || `${this.dbPath}.before-${version}-${Date.now()}.sqlite`;
    if (backupPath) this.db.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
    const columns = ["input_cost_cents", "cache_read_cost_cents", "cache_write_cost_cents", "cache_cost_cents", "output_cost_cents",
      "equivalent_cost_cents", "equivalent_cost_low_cents", "equivalent_cost_high_cents", "quota_equivalent_cost_cents",
      "quota_equivalent_cost_low_cents", "quota_equivalent_cost_high_cents", "pricing_status"];
    const keys = ["inputCostCents","cacheReadCostCents","cacheWriteCostCents","cacheCostCents","outputCostCents",
      "equivalentCostCents","equivalentCostLowCents","equivalentCostHighCents","quotaEquivalentCostCents",
      "quotaEquivalentCostLowCents","quotaEquivalentCostHighCents","pricingStatus"];
    const update = this.db.prepare(`UPDATE usage_events SET model=?, ${columns.map(c=>`${c}=?`).join(",")} WHERE source='codex' AND event_key=?`);
    this.db.exec("BEGIN IMMEDIATE");
    let updated = 0;
    let reclassified = 0;
    try {
      if (this.loadCache(version)) {
        this.db.exec("COMMIT");
        return { updated: 0, alreadyApplied: true };
      }
      for (const event of this.getEvents({sources:"codex", end: Number.MAX_SAFE_INTEGER})) {
        const corrected = modelForEvent(event.model, event.timestamp);
        if (targets && !targets.has(modelKey(corrected))) continue;
        const p = priceEvent(event,snapshot);
        update.run(corrected, ...keys.map(k=>p[k] ?? null),event.eventKey);
        updated += 1;
        if (corrected !== event.model) reclassified += 1;
      }
      this.saveCache(version,{at:Date.now(),backupPath,model,updated,reclassified});this.db.exec("COMMIT");
    } catch(e) {this.db.exec("ROLLBACK");throw e;}
    return { updated, reclassified, backupPath };
  }

  backfillUnpricedCodexModel(snapshot, model) {
    const { priceEvent, modelKey } = require("./pricing.cjs");
    const target = String(model || "").toLowerCase();
    if (!target) return 0;
    const read = () => this.db.prepare(`SELECT * FROM usage_events INDEXED BY widget_pending_codex_model_v1
      WHERE source = 'codex' AND equivalent_cost_cents IS NULL
        AND (pricing_status IS NULL OR pricing_status = 'unavailable')
        AND (lower(model) = ? OR lower(model) LIKE ? OR lower(model) = ? OR lower(model) LIKE ?)`)
      .all(target, `${target}-%`, `cursor-${target}`, `cursor-${target}-%`)
      .filter((row) => modelKey(row.model) === target);
    const rows = this.readCache ? this.readCache.get('events', `unpriced-model:${target}`, ['codex'], read) : read();
    if (!rows.length) return 0;
    const columns = ["input_cost_cents", "cache_read_cost_cents", "cache_write_cost_cents", "cache_cost_cents", "output_cost_cents",
      "equivalent_cost_cents", "equivalent_cost_low_cents", "equivalent_cost_high_cents", "quota_equivalent_cost_cents",
      "quota_equivalent_cost_low_cents", "quota_equivalent_cost_high_cents", "pricing_status"];
    const keys = ["inputCostCents", "cacheReadCostCents", "cacheWriteCostCents", "cacheCostCents", "outputCostCents",
      "equivalentCostCents", "equivalentCostLowCents", "equivalentCostHighCents", "quotaEquivalentCostCents",
      "quotaEquivalentCostLowCents", "quotaEquivalentCostHighCents", "pricingStatus"];
    const update = this.db.prepare(`UPDATE usage_events SET ${columns.map((column) => `${column} = ?`).join(", ")}
      WHERE source = 'codex' AND event_key = ? AND equivalent_cost_cents IS NULL
        AND (pricing_status IS NULL OR pricing_status = 'unavailable')`);
    this.db.exec("BEGIN IMMEDIATE");
    let updated = 0;
    try {
      for (const row of rows) {
        const event = { ...eventFromRow(row), cacheWrite1h: row.cache_write_1h_tokens };
        const priced = priceEvent(event, snapshot);
        if (priced.equivalentCostCents == null) continue;
        priced.pricingStatus = `first-import-${priced.pricingStatus}`;
        updated += Number(update.run(...keys.map((key) => priced[key] ?? null), row.event_key).changes);
      }
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    return updated;
  }

  applyAntigravityGeminiAccounting(snapshot, { backupPath: requestedBackupPath = null } = {}) {
    const { GEMINI_HISTORY_VERSION: version, GEMINI_ALIASES, normalizeGeminiEvent } = require('./antigravity-pricing.cjs');
    if (this.loadCache(version)) return { alreadyApplied: true, updated: 0 };
    const { priceEvent } = require('./pricing.cjs');
    const aliases = Object.keys(GEMINI_ALIASES);
    const select = this.db.prepare(`SELECT * FROM usage_events WHERE source='antigravity' AND lower(model) LIKE 'gemini-%'
      AND (fast IS NOT 0 OR service_tier IS NOT 'standard' OR tier_source IS NOT 'user-confirmed'
        OR lower(model) IN (${aliases.map(() => '?').join(',')}))`);
    const backupPath = this.dbPath !== ':memory:' && select.get(...aliases)
      ? requestedBackupPath || `${this.dbPath}.before-${version}-${Date.now()}.sqlite` : null;
    if (backupPath) this.db.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
    const correct = this.db.prepare(`UPDATE usage_events SET model=?, fast=0, service_tier=?, tier_source=?, pricing_status=?
      WHERE source='antigravity' AND event_key=?`);
    const setPrice = this.db.prepare(`UPDATE usage_events SET input_cost_cents=?, cache_read_cost_cents=?,
      cache_write_cost_cents=?, cache_cost_cents=?, output_cost_cents=?, equivalent_cost_cents=?,
      equivalent_cost_low_cents=?, equivalent_cost_high_cents=?, pricing_snapshot_id=?
      WHERE source='antigravity' AND event_key=?`);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.loadCache(version)) {
        this.db.exec('COMMIT');
        return { alreadyApplied: true, updated: 0 };
      }
      let updated = 0;
      let reclassified = 0;
      let backfilled = 0;
      for (const old of this.readEvents({ rows: select.all(...aliases) })) {
        const event = normalizeGeminiEvent(old);
        const renamed = event.model !== old.model;
        const needsPrice = renamed || old.equivalentCostCents == null;
        const priced = needsPrice ? priceEvent(event, snapshot) : null;
        if (renamed && priced.equivalentCostCents == null) throw new Error('Antigravity 模型归类缺少标准原价');
        let status = old.pricingStatus?.replace(/-tier-unknown$/, '') ?? null;
        if (priced?.equivalentCostCents != null) {
          status = old.equivalentCostCents == null ? `first-import-${priced.pricingStatus}` : priced.pricingStatus;
          setPrice.run(priced.inputCostCents, priced.cacheReadCostCents, priced.cacheWriteCostCents,
            priced.cacheCostCents, priced.outputCostCents, priced.equivalentCostCents, priced.equivalentCostLowCents,
            priced.equivalentCostHighCents, priced.pricingSnapshotId, event.eventKey);
          if (old.equivalentCostCents == null) backfilled += 1;
        }
        correct.run(event.model, event.serviceTier, event.tierSource, status, event.eventKey);
        updated += 1;
        if (renamed) reclassified += 1;
      }
      const result = { updated, reclassified, backfilled, backupPath };
      this.saveCache(version, { at: Date.now(), ...result });
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  applyCursorTierEvidence(accountKey, corrections) {
    const { priceEvent } = require('./pricing.cjs');
    const columns = ['input_cost_cents','cache_read_cost_cents','cache_write_cost_cents','cache_cost_cents',
      'output_cost_cents','equivalent_cost_cents','equivalent_cost_low_cents','equivalent_cost_high_cents','pricing_status'];
    const keys = ['inputCostCents','cacheReadCostCents','cacheWriteCostCents','cacheCostCents',
      'outputCostCents','equivalentCostCents','equivalentCostLowCents','equivalentCostHighCents','pricingStatus'];
    const update = this.db.prepare(`UPDATE usage_events SET fast=?,tier_source=?,effort=COALESCE(?,effort),
      ${columns.map(c=>`${c}=?`).join(',')} WHERE source='cursor' AND event_key=? AND account_key=? AND fast IS NULL`);
    let count = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const { eventKey, evidence } of corrections || []) {
        if (!eventKey?.startsWith('cursor:v3:') || !['user-confirmed','local-request-observed'].includes(evidence?.tierSource)
          || evidence.fastKnown !== true || typeof evidence.fast !== 'boolean') continue;
        const event = this.getEvent('cursor', eventKey);
        if (!accountKey || !event || event.accountKey !== accountKey || event.fastKnown) continue;
        const snapshot = this.pricingSnapshot(event.pricingSnapshotId);
        if (!snapshot) throw new Error('Cursor 原价格快照缺失，未修改历史');
        const priced = priceEvent({ ...event, ...evidence }, snapshot);
        if (priced.equivalentCostCents == null) throw new Error('Cursor 原价格快照无法计价，未修改历史');
        count += Number(update.run(evidence.fast ? 1 : 0, evidence.tierSource,
          evidence.effort || null, ...keys.map(k=>priced[k] ?? null), eventKey, accountKey).changes);
      }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return count;
  }

  getEvents({ sources, start = 0, end = Date.now() + 60_000, copy = true } = {}) {
    if (!this.readCache) return this.readEvents({ sources, start, end });
    if (this.db.isTransaction !== false) return this.readEvents({ sources, start, end });
    const revision = this.readCache.revision('events');
    let list = [...new Set(Array.isArray(sources) ? sources.filter(Boolean) : sources ? [sources] : [])].sort();
    if (!list.length) list = this.readCache.get('events', 'source-list', null,
      () => this.db.prepare('SELECT DISTINCT source FROM usage_events ORDER BY source').all().map(row => row.source));
    let selected = [];
    for (const source of list) {
      const bounds = this.readCache.get('events', `bounds:${source}`, [source], () => ({
        first: this.db.prepare('SELECT timestamp FROM usage_events WHERE source=? ORDER BY timestamp LIMIT 1').get(source)?.timestamp,
        last: this.db.prepare('SELECT timestamp FROM usage_events WHERE source=? ORDER BY timestamp DESC LIMIT 1').get(source)?.timestamp,
      }));
      if (bounds.first == null) continue;
      const lower = Math.max(Math.trunc(start), bounds.first);
      const upper = Math.min(Math.trunc(end), bounds.last + 1);
      if (!(upper > lower)) continue;
      const rows = this.readCache.range('events', `rows:${source}`, [source], lower, upper,
        (from, to) => this.eventPartitions.range(source, from, to,
          (start, end) => this.readEvents({ sources: source, start, end })));
      if (list.length === 1) selected = rows;
      else for (const row of rows) selected.push(row);
    }
    // Reuse canonical source rows, including SQL row order for equal timestamps.
    if (list.length > 1) selected.sort((a, b) => a.timestamp - b.timestamp || eventRowOrder.get(a) - eventRowOrder.get(b));
    if (this.readCache.revision('events') !== revision) {
      // An external import may race the separate source/range reads. Fall back
      // to one SQL snapshot instead of returning a mixture of revisions.
      const fresh = this.readEvents({ sources, start, end });
      if (!copy) fresh.forEach(Object.freeze);
      return fresh;
    }
    // Internal statistics read frozen rows; public callers receive detached rows.
    return copy ? selected.map(event => ({ ...event, ...(event.billingBasis ? { billingBasis: structuredClone(event.billingBasis) } : {}) })) : selected;
  }

  // Long model ranges need neither billing metadata nor a second in-memory
  // copy of every historical event. Project one UTC day in stable event order.
  apiModelDays(start, end, summarize) {
    const query = this.db.prepare(`
      SELECT source, event_key, timestamp, model, effort, fast, request_count,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, api_price
      FROM usage_events WHERE timestamp >= ? AND timestamp < ? ORDER BY timestamp, rowid`);
    return this.eventPartitions.summarize('api-models', start, end, (from, to) => {
      const rows = [];
      for (const row of query.iterate(from, to)) {
        rows.push(publicApiEvent({
          source: row.source, eventKey: row.event_key, timestamp: row.timestamp, model: row.model,
          effort: row.effort, fast: row.fast === 1, fastKnown: row.fast != null, count: row.request_count,
          input: row.input_tokens, output: row.output_tokens, cacheRead: row.cache_read_tokens,
          cacheWrite: row.cache_write_tokens, reasoning: row.reasoning_tokens,
        }, row.api_price));
      }
      return summarize(rows);
    });
  }

  // Group the contribution graph by local day. Local dates match the UI's
  // natural days; request_count is already zero for Codex review turns.
  dailyModelUsage(start, end, { api = false } = {}) {
    if (api) this.prepareApiPrices();
    const cost = api ? apiCostSql : "equivalent_cost_cents";
    const lower = Math.trunc(Number(start));
    // Advancing the wall clock alone cannot change a historical aggregate.
    const latest = this.db.prepare('SELECT MAX(timestamp) AS t FROM usage_events').get().t;
    const upper = Math.min(Math.trunc(Number(end)), latest == null ? 0 : Number(latest) + 1);
    const read = (from, to) => {
      if (!(to > from)) return [];
      return this.db.prepare(`
        SELECT date(timestamp / 1000, 'unixepoch', 'localtime') AS day,
               source,
               model,
               SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS total,
               SUM(request_count) AS count,
               SUM(${cost}) AS cost_cents,
               SUM(CASE WHEN ${cost} IS NULL THEN request_count ELSE 0 END) AS unpriced
               ${api ? "" : `, SUM(CASE WHEN source = 'codex' AND lower(model) NOT LIKE '%spark%' THEN quota_equivalent_cost_cents END) AS quota_cents,
               SUM(CASE WHEN source = 'codex' AND lower(model) NOT LIKE '%spark%' AND quota_equivalent_cost_cents IS NULL THEN request_count ELSE 0 END) AS quota_unpriced`}
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?
        GROUP BY day, source, model
        ORDER BY day, source, model
      `).all(from, to).map((row) => ({
        day: row.day,
        source: row.source,
        model: row.model,
        total: Number(row.total) || 0,
        count: Number(row.count) || 0,
        costCents: row.cost_cents == null ? null : Number(row.cost_cents),
        unpriced: Number(row.unpriced) || 0,
        ...(api ? {} : { quotaCents: row.quota_cents == null ? null : Number(row.quota_cents), quotaUnpriced: Number(row.quota_unpriced) || 0 }),
      }));
    };
    if (!this.readCache || this.db.isTransaction !== false) return read(lower, upper);
    return this.readCache.get("events", `daily-models:${api}:${lower}:${upper}`, null,
      () => this.eventPartitions.summarize(`calendar:${api}`, lower, upper, read, { local: true }).flat());
  }

  dailyTokenTotals(start, end, options) {
    const days = new Map();
    for (const row of this.dailyModelUsage(start, end, options)) {
      const day = days.get(row.day) || { day: row.day, total: 0, count: 0, models: [] };
      day.total += row.total;
      day.count += row.count;
      day.models.push(row);
      days.set(row.day, day);
    }
    return [...days.values()];
  }

  readEvents({ sources, start = 0, end = Date.now() + 60_000, rows: suppliedRows } = {}) {
    const sourceList = Array.isArray(sources) ? sources.filter(Boolean) : sources ? [sources] : [];
    const whereSource = sourceList.length ? ` AND source IN (${sourceList.map(() => "?").join(",")})` : "";
    const rows = suppliedRows || this.db
      .prepare(`SELECT rowid AS _cache_rowid, * FROM usage_events WHERE timestamp >= ? AND timestamp < ?${whereSource} ORDER BY timestamp ASC, rowid ASC`)
      .all(Math.trunc(start), Math.trunc(end), ...sourceList);
    return rows.map((row) => {
      const event = {
      ...eventFromRow(row),
      source: row.source,
      eventKey: row.event_key,
      timestamp: row.timestamp,
      model: row.model,
      effort: row.effort,
      fast: row.fast === 1,
      fastKnown: row.fast != null,
      pool: row.pool,
      serviceTier: row.service_tier,
      tierSource: row.tier_source,
      input: row.input_tokens,
      output: row.output_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
      cacheWrite1h: row.cache_write_1h_tokens,
      reasoning: row.reasoning_tokens,
      costCents: row.cost_cents,
      inputCostCents: row.input_cost_cents,
      cacheReadCostCents: row.cache_read_cost_cents,
      cacheWriteCostCents: row.cache_write_cost_cents,
      cacheCostCents: row.cache_cost_cents,
      outputCostCents: row.output_cost_cents,
      equivalentCostCents: row.equivalent_cost_cents,
      equivalentCostLowCents: row.equivalent_cost_low_cents,
      equivalentCostHighCents: row.equivalent_cost_high_cents,
      quotaEquivalentCostCents: row.quota_equivalent_cost_cents,
      quotaEquivalentCostLowCents: row.quota_equivalent_cost_low_cents,
      quotaEquivalentCostHighCents: row.quota_equivalent_cost_high_cents,
      pricingSnapshotId: row.pricing_snapshot_id,
      pricingStatus: row.pricing_status,
      count: row.request_count,
      };
      eventRowOrder.set(event, row._cache_rowid || 0);
      if (row.api_price != null) officialPriceByEvent.set(event, row.api_price);
      return event;
    });
  }

  getUnpricedEvents(limit = 20_000) {
    const read = () => this.readUnpricedEvents(limit);
    const rows = this.readCache ? this.readCache.get('events', `unpriced:${limit}`, null, read) : read();
    return rows.map(row => ({ ...row }));
  }

  readUnpricedEvents(limit = 20_000) {
    const rows = this.db.prepare(`
      SELECT * FROM usage_events
      WHERE pricing_status = 'unavailable'
         OR (equivalent_cost_cents IS NULL AND pricing_status IS NULL)
         OR (source = 'codex' AND quota_equivalent_cost_cents IS NULL)
      ORDER BY timestamp ASC LIMIT ?
    `).all(Math.max(1, Math.trunc(finite(limit, 20_000))));
    return rows.map((row) => ({
      ...eventFromRow(row),
      source: row.source,
      eventKey: row.event_key,
      timestamp: row.timestamp,
      model: row.model,
      effort: row.effort,
      fast: row.fast === 1,
      fastKnown: row.fast != null,
      pool: row.pool,
      serviceTier: row.service_tier,
      tierSource: row.tier_source,
      input: row.input_tokens,
      output: row.output_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
      cacheWrite1h: row.cache_write_1h_tokens,
      reasoning: row.reasoning_tokens,
      costCents: row.cost_cents,
      cacheCostCents: row.cache_cost_cents,
      equivalentCostCents: row.equivalent_cost_cents,
      pricingSnapshotId: row.pricing_snapshot_id,
      count: row.request_count,
    }));
  }

  getEventsNeedingCacheBreakdown(limit = 20_000) {
    const read = () => this.readEventsNeedingCacheBreakdown(limit);
    const rows = this.readCache ? this.readCache.get('events', `cache-breakdown:${limit}`, null, read) : read();
    return rows.map(row => ({ ...row }));
  }

  readEventsNeedingCacheBreakdown(limit = 20_000) {
    const rows = this.db.prepare(`
      SELECT * FROM usage_events
      WHERE cache_cost_cents IS NOT NULL
        AND (cache_read_cost_cents IS NULL OR cache_write_cost_cents IS NULL)
        AND pricing_snapshot_id IS NOT NULL
      ORDER BY timestamp ASC LIMIT ?
    `).all(Math.max(1, Math.trunc(finite(limit, 20_000))));
    return rows.map((row) => ({
      source: row.source,
      eventKey: row.event_key,
      timestamp: row.timestamp,
      model: row.model,
      effort: row.effort,
      fast: row.fast === 1,
      fastKnown: row.fast != null,
      pool: row.pool,
      serviceTier: row.service_tier,
      tierSource: row.tier_source,
      input: row.input_tokens,
      output: row.output_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
      cacheWrite1h: row.cache_write_1h_tokens,
      reasoning: row.reasoning_tokens,
      costCents: row.cost_cents,
      cacheCostCents: row.cache_cost_cents,
      equivalentCostCents: row.equivalent_cost_cents,
      pricingSnapshotId: row.pricing_snapshot_id,
      count: row.request_count,
    }));
  }

  unifyCodexDollarEquivalent() {
    const cacheable = this.readCache && this.db.isTransaction === false;
    if (cacheable && this.codexUnifiedRevision === this.readCache.revision('events')) return 0;
    const result = this.db.prepare(`
      UPDATE usage_events SET
        input_cost_cents = CASE
          WHEN equivalent_cost_cents > 0 THEN input_cost_cents * quota_equivalent_cost_cents / equivalent_cost_cents
          ELSE input_cost_cents
        END,
        cache_read_cost_cents = CASE
          WHEN equivalent_cost_cents > 0 THEN cache_read_cost_cents * quota_equivalent_cost_cents / equivalent_cost_cents
          ELSE cache_read_cost_cents
        END,
        cache_write_cost_cents = CASE
          WHEN equivalent_cost_cents > 0 THEN cache_write_cost_cents * quota_equivalent_cost_cents / equivalent_cost_cents
          ELSE cache_write_cost_cents
        END,
        cache_cost_cents = CASE
          WHEN equivalent_cost_cents > 0 THEN cache_cost_cents * quota_equivalent_cost_cents / equivalent_cost_cents
          ELSE cache_cost_cents
        END,
        output_cost_cents = CASE
          WHEN equivalent_cost_cents > 0 THEN output_cost_cents * quota_equivalent_cost_cents / equivalent_cost_cents
          ELSE output_cost_cents
        END,
        equivalent_cost_cents = quota_equivalent_cost_cents,
        equivalent_cost_low_cents = quota_equivalent_cost_low_cents,
        equivalent_cost_high_cents = quota_equivalent_cost_high_cents,
        pricing_status = CASE
          WHEN pricing_status LIKE '%credit-multiplier%' THEN pricing_status
          ELSE COALESCE(pricing_status, 'official-rate') || '-credit-multiplier'
        END
      WHERE ${codexUnificationWhere}
    `).run();
    if (cacheable) this.codexUnifiedRevision = this.readCache.revision('events');
    return Number(result.changes || 0);
  }

  savePricingSnapshot(snapshot) {
    const result = this.db.prepare(`
      INSERT INTO pricing_snapshots (fetched_at, status, source_urls, data_json)
      VALUES (?, ?, ?, ?)
    `).run(
      Math.trunc(finite(snapshot?.fetchedAt, Date.now())),
      String(snapshot?.status || "unknown"),
      JSON.stringify(snapshot?.sourceUrls || []),
      JSON.stringify({ ...snapshot, id: undefined }),
    );
    return Number(result.lastInsertRowid);
  }

  latestPricingSnapshot() {
    const row = this.db.prepare("SELECT id, data_json FROM pricing_snapshots ORDER BY id DESC LIMIT 1").get();
    if (!row) return null;
    try {
      return { ...JSON.parse(row.data_json), id: Number(row.id) };
    } catch {
      return null;
    }
  }

  pricingSnapshot(id) {
    if (id == null) return null;
    if (this.readCache) return this.readCache.get("pricing", String(id), null, () => this.readPricingSnapshot(id));
    return this.readPricingSnapshot(id);
  }

  readPricingSnapshot(id) {
    const row = this.db.prepare("SELECT id, data_json FROM pricing_snapshots WHERE id = ?").get(Math.trunc(finite(id)));
    if (!row) return null;
    try {
      return { ...JSON.parse(row.data_json), id: Number(row.id) };
    } catch {
      return null;
    }
  }

  getEvent(source, eventKey) {
    const row = this.db.prepare("SELECT * FROM usage_events WHERE source = ? AND event_key = ?").get(String(source), String(eventKey));
    if (!row) return null;
    return this.readEvents({ rows: [row] })[0];
  }

  latestTimestamp(source) {
    const row = this.db.prepare("SELECT MAX(timestamp) AS timestamp FROM usage_events WHERE source = ?").get(source);
    return row?.timestamp == null ? null : Number(row.timestamp);
  }

  getQuotaConsumption({ source = "codex", start = 0, end = Date.now() + 1 } = {}) {
    // The month planner needs timestamps and quota costs, not full token/model rows.
    const upper = Math.min(end, (this.latestTimestamp(source) ?? -1) + 1);
    const read = () => this.db.prepare(`SELECT timestamp, quota_equivalent_cost_cents
      FROM usage_events WHERE ${quotaConsumptionRange} ORDER BY timestamp ASC
    `).all(source, start, upper).map((row) => ({
      source, timestamp: Number(row.timestamp),
      quotaEquivalentCostCents: row.quota_equivalent_cost_cents == null ? null : Number(row.quota_equivalent_cost_cents),
    }));
    const rows = this.readCache ? this.readCache.get('events', `quota-consumption:${source}:${start}:${upper}`, [source], read) : read();
    return rows.map(row => ({ ...row }));
  }

  getCycleApiUsage({ pool, cycle, now, cursorAccount, lastSample, antigravityGroup }) {
    if (!Number.isFinite(cycle?.startAt) || !Number.isFinite(cycle?.endAt)) return null;
    const end = Math.min(cycle.endAt, now + 1);
    if (!(end > cycle.startAt)) return null;
    const weekly = pool === "cursor-weekly";
    const cursor = weekly || pool === "cursor-models" || pool === "other-models";
    const matchedSource = cursor ? "cursor" : /^(codex|claude)-(?:300|10080)$/.exec(pool)?.[1];
    const localSource = /^antigravity-quota-[a-f0-9]{24}$/.test(pool) ? "antigravity" : localQuotaUsagePools.get(pool);
    const source = matchedSource || localSource;
    if (!source || (cursor && !cursorAccount)) return null;
    const matchesModel = source === "antigravity" ? quotaModelFilter(antigravityGroup) : null;
    if (source === "antigravity" && !matchesModel) return null;
    const observedWindow = localSource && ["antigravity", "zcode"].includes(localSource)
      && cycle.key?.startsWith("reset:") && cycle.windowMinutes > 0 && Number.isFinite(cycle.scheduledEndAt);
    if (!cycle.reference && !observedWindow) return null;
    const cursorScope = weekly
      ? `AND event_key GLOB 'cursor:v3:*' AND CASE WHEN json_valid(billing_basis)
          THEN json_extract(billing_basis, '$.usageType') END = 'included'`
      : "AND event_key NOT GLOB 'cursor:v3:*'";
    this.prepareApiPrices();
    const rows = this.db.prepare(`SELECT model, SUM(${apiCostSql}) AS costCents,
        COUNT(${apiCostSql}) AS pricedRecords, COUNT(*) AS totalRecords,
        MAX(CASE WHEN ${apiCostSql} > 0 THEN timestamp END) AS lastPricedAt
      FROM usage_events WHERE ${quotaConsumptionRange} AND request_count > 0
        ${cursor ? `AND account_key = ? AND pool = ? ${cursorScope}` : ""}
      GROUP BY model ORDER BY model`)
      .all(source, cycle.startAt, end, ...(cursor ? [cursorAccount, weekly ? "cursor-models" : pool] : []));
    const usedPercent = lastSample?.usedPercent;
    const validPercent = Number.isFinite(usedPercent) && usedPercent >= 0 && usedPercent <= 100;
    // Antigravity estimates from the local costs of the selected model group.
    // Other local sources have no mapping from requests to the selected pool.
    const usage = { scope: localSource ? "local" : "pool", ...(matchesModel ? { modelGroup: antigravityGroup } : {}),
      estimatedStart: Boolean(observedWindow || cycle.reference?.estimated),
      cents: null, pricedRecords: 0, totalRecords: 0, theoreticalCents: null,
      usedPercent: validPercent ? usedPercent : null, sampledAt: lastSample?.at ?? null, hasLaterUsage: false, models: [] };
    for (const row of rows) {
      if (matchesModel && !matchesModel(row.model)) continue;
      if (row.costCents != null) usage.cents = (usage.cents ?? 0) + row.costCents;
      usage.pricedRecords += row.pricedRecords;
      usage.totalRecords += row.totalRecords;
      if (usage.sampledAt != null && row.lastPricedAt > usage.sampledAt) usage.hasLaterUsage = true;
      usage.models.push({ source, model: row.model, costCents: row.costCents,
        count: row.totalRecords, unpriced: row.totalRecords - row.pricedRecords });
    }
    if ((!localSource || matchesModel) && usage.cents > 0 && usage.usedPercent > 0) {
      const theoretical = usage.cents * 100 / usage.usedPercent;
      if (Number.isFinite(theoretical)) usage.theoreticalCents = theoretical;
    }
    return usage;
  }

  getQuotaSamples({ source, start = 0, end = Number.MAX_SAFE_INTEGER, includeUnreliable = false, copy = true } = {}) {
    if (!this.readCache) return this.readQuotaSamples({ source, start, end, includeUnreliable });
    const samples = this.readCache.get("quota", JSON.stringify([source || null, includeUnreliable]), source ? [source] : null,
      () => this.readQuotaSamples({ source, start: Number.MIN_SAFE_INTEGER, includeUnreliable }));
    const lowerBound = timestamp => {
      let lo = 0, hi = samples.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (samples[mid].timestamp < timestamp) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const selected = samples.slice(lowerBound(start), lowerBound(end));
    return copy ? selected.map(sample => ({ ...sample })) : selected;
  }

  readQuotaSamples({ source, start = 0, end = Number.MAX_SAFE_INTEGER, includeUnreliable = false } = {}) {
    if (this.loadCache("codex-provenance-samples-v1")) {
      // The combined timeline shares immutable Codex rows with the provider
      // view. A write to another provider no longer decodes every observation.
      let codex = [];
      if (!source && this.readCache && this.db.isTransaction === false) {
        codex = this.getQuotaSamples({ source: "codex", start, end, includeUnreliable, copy: false });
      } else if (!source || source === "codex") {
        codex = this.db.prepare(`
          SELECT pool, timestamp, used_percent, window_minutes, resets_at, plan_type,
            sample_key, origin, origin_path, session_id, record_index, quality
          FROM codex_quota_observations WHERE timestamp >= ? AND timestamp < ?
            ${includeUnreliable ? "" : "AND quality = 'valid'"} ORDER BY timestamp, sample_key
        `).all(start, end).map(row => ({
          source: "codex", pool: row.pool, timestamp: row.timestamp, bucket: row.timestamp,
          usedPercent: row.used_percent, windowMinutes: row.window_minutes,
          resetsAt: row.resets_at, startsAt: null, planType: row.plan_type,
          sampleKey: row.sample_key, origin: row.origin, originPath: row.origin_path,
          sessionId: row.session_id, recordIndex: row.record_index,
          quality: row.quality,
        }));
      }
      if (source === "codex") return codex;
      const other = this.db.prepare(`
        SELECT * FROM quota_samples WHERE source != 'codex' AND timestamp >= ? AND timestamp < ?
          ${source ? "AND source = ?" : ""}
      `).all(start, end, ...(source ? [source] : [])).map(row => ({
        source: row.source, pool: row.pool, timestamp: row.timestamp, bucket: row.bucket,
        usedPercent: row.used_percent, windowMinutes: row.window_minutes,
        resetsAt: row.resets_at, startsAt: row.starts_at, planType: row.plan_type,
      }));
      return [...codex, ...other].sort((a, b) => a.timestamp - b.timestamp);
    }
    const samples = this.db.prepare(`
      SELECT source, pool, bucket, timestamp, used_percent, window_minutes, resets_at, starts_at, plan_type
      FROM quota_samples
      WHERE timestamp >= ? AND timestamp < ? ${source ? "AND source = ?" : ""}
      ORDER BY timestamp ASC
    `).all(start, end, ...(source ? [source] : [])).map((row) => ({
      source: row.source,
      pool: row.pool,
      bucket: Number(row.bucket),
      timestamp: Number(row.timestamp),
      usedPercent: row.used_percent == null ? null : Number(row.used_percent),
      windowMinutes: row.window_minutes == null ? null : Number(row.window_minutes),
      resetsAt: row.resets_at == null ? null : Number(row.resets_at),
      startsAt: row.starts_at == null ? null : Number(row.starts_at),
      planType: row.plan_type || null,
    }));
    // Recovered main-pool session observations supersede legacy snapshots in
    // their covered interval; those old rows could have come from Spark.
    const recovered = samples.filter((s) => s.source === "codex" && s.planType);
    const first = recovered[0]?.timestamp ?? Infinity;
    const last = recovered.at(-1)?.timestamp ?? -Infinity;
    return samples.filter((s) => s.source !== "codex" || s.planType || s.timestamp < first || s.timestamp > last);
  }

  queryEvents({ sources, query = "", offset = 0, limit = 40, api = false } = {}) {
    if (api) this.prepareApiPrices();
    const { where, params } = eventFilter({ sources, query });
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM usage_events WHERE ${where}`).get(...params)?.count || 0);
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 40)));
    const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));
    const rows = this.db.prepare(`
      SELECT * FROM usage_events
      WHERE ${where}
      ORDER BY timestamp DESC, source ASC, event_key ASC
      LIMIT ? OFFSET ?
    `).all(...params, safeLimit, safeOffset);
    return {
      total,
      offset: safeOffset,
      limit: safeLimit,
      events: rows.map((row) => api ? publicApiEvent(eventFromRow(row), row.api_price) : eventFromRow(row)),
    };
  }

  *iterateEvents(options = {}) {
    if (options.api) this.prepareApiPrices();
    const { where, params } = eventFilter(options);
    const statement = this.db.prepare(`SELECT * FROM usage_events WHERE ${where}
      ORDER BY timestamp DESC, source ASC, event_key ASC`);
    for (const row of statement.iterate(...params)) yield options.api ? publicApiEvent(eventFromRow(row), row.api_price) : eventFromRow(row);
  }

  listPricingSnapshots(limit = 24) {
    return this.db.prepare(`
      SELECT id, fetched_at, status
      FROM pricing_snapshots
      ORDER BY id DESC
      LIMIT ?
    `).all(Math.max(1, Math.trunc(finite(limit, 24)))).map((row) => ({
      id: Number(row.id),
      fetchedAt: Number(row.fetched_at),
      status: row.status,
    }));
  }

  quarantineCodexQuotaSamples(samples = []) {
    if (!samples.length) return 0;
    // Older scanners persisted separate pools without their limit ID. Only
    // quarantine observations matched to excluded source records, retaining
    // the original rows for recovery. Never infer a bad row from a low percent.
    const match = `source = 'codex' AND timestamp = ? AND window_minutes = ?
      AND used_percent = ? AND resets_at = ?`;
    this.db.exec("SAVEPOINT quarantine_codex_quota");
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS excluded_codex_quota_samples AS
        SELECT * FROM quota_samples WHERE 0`);
      const archive = this.db.prepare(`INSERT INTO excluded_codex_quota_samples
        SELECT * FROM quota_samples WHERE ${match}`);
      const remove = this.db.prepare(`DELETE FROM quota_samples WHERE ${match}`);
      let removed = 0;
      for (const sample of samples) {
        const values = [sample.timestamp, sample.windowMinutes, sample.usedPercent, sample.resetsAt];
        if (!values.every((value) => value != null && Number.isFinite(Number(value)))) continue;
        archive.run(...values);
        removed += Number(remove.run(...values).changes);
      }
      this.db.exec("RELEASE quarantine_codex_quota");
      return removed;
    } catch (error) {
      this.db.exec("ROLLBACK TO quarantine_codex_quota; RELEASE quarantine_codex_quota");
      throw error;
    }
  }

  saveQuotaSample(sample) {
    if (!sample?.source || !sample?.pool || !Number.isFinite(Number(sample.timestamp))) return;
    if (sample.source === "codex" && sample.sampleKey) {
      this.saveCodexObservation(sample);
      return;
    }
    const timestamp = Math.trunc(Number(sample.timestamp));
    const source = String(sample.source);
    const pool = String(sample.pool);
    const minutes = sample.windowMinutes == null ? null : Math.trunc(finite(sample.windowMinutes));
    const resetsAt = sample.resetsAt == null ? null : Math.trunc(finite(sample.resetsAt));
    const startsAt = sample.startsAt == null ? null : Math.trunc(finite(sample.startsAt));
    const usedPercent = sample.usedPercent == null ? null : finite(sample.usedPercent);
    const point = quotaPoint({ timestamp, usedPercent, windowMinutes: minutes, resetsAt, startsAt, planType: sample.planType || null });
    const latest = this.latestQuotaSample.get(source, pool);
    if (latest && !quotaSampleKept(quotaPoint(latest), point)) return;
    // Keep reset boundaries even when both observations fall in one five-minute bucket.
    const bucket = ["codex", "claude", "devin", "kimi", "zcode", "antigravity"].includes(source)
      || (source === "cursor" && pool.includes(":")) ? timestamp : Math.floor(timestamp / 300_000) * 300_000;
    this.insertQuota.run(source, pool, bucket, timestamp, usedPercent, minutes, resetsAt, startsAt, sample.planType || null);
  }

  saveCodexObservation(sample) {
    const quality = sample.quality || "unverified";
    if (this.codexObservationByKey.get(sample.sampleKey)) {
      this.touchCodexObservation.run(sample.originPath || null, quality, sample.sampleKey);
      return;
    }
    // Only chart-eligible readings are thinned. Conflicts and out-of-cycle
    // observations stay, so a later rescan can still explain why they were excluded.
    if (quality === "valid") {
      const latest = this.latestValidCodexObservation.get(String(sample.pool));
      if (latest && !quotaSampleKept(quotaPoint(latest), quotaPoint(sample))) return;
    }
    this.insertCodexObservation.run(sample.sampleKey, String(sample.pool), Math.trunc(sample.timestamp), sample.usedPercent,
      sample.windowMinutes, sample.resetsAt, sample.planType || null,
      sample.origin || "unknown", sample.originPath || null, sample.sessionId || null,
      sample.recordIndex ?? null, sample.recordFingerprint || null, quality);
  }

  compactQuotaSamples() {
    const events = Number(this.db.prepare("SELECT COUNT(*) AS n FROM usage_events").get().n);
    const observationsBefore = Number(this.db.prepare("SELECT COUNT(*) AS n FROM codex_quota_observations").get().n);
    const samplesBefore = Number(this.db.prepare("SELECT COUNT(*) AS n FROM quota_samples").get().n);
    const sampleCounts = (table, group) => Object.fromEntries(this.db.prepare(
      `SELECT ${group} AS key, COUNT(*) AS n FROM ${table} GROUP BY ${group}`
    ).all().map((row) => [row.key, Number(row.n)]));
    const observationsByPoolBefore = sampleCounts("codex_quota_observations", "pool");
    const samplesBySourceBefore = sampleCounts("quota_samples", "source");
    this.db.exec("BEGIN");
    try {
      this.compactCodexObservations();
      this.compactStoredQuotaSamples();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    const observationsAfter = Number(this.db.prepare("SELECT COUNT(*) AS n FROM codex_quota_observations").get().n);
    const samplesAfter = Number(this.db.prepare("SELECT COUNT(*) AS n FROM quota_samples").get().n);
    return {
      events,
      observations: { before: observationsBefore, after: observationsAfter, removed: observationsBefore - observationsAfter },
      samples: { before: samplesBefore, after: samplesAfter, removed: samplesBefore - samplesAfter },
      observationsByPool: { before: observationsByPoolBefore, after: sampleCounts("codex_quota_observations", "pool") },
      samplesBySource: { before: samplesBySourceBefore, after: sampleCounts("quota_samples", "source") },
    };
  }

  compactCodexObservations() {
    const rows = this.db.prepare(`SELECT sample_key, pool, timestamp, used_percent, window_minutes, resets_at, plan_type, quality
      FROM codex_quota_observations ORDER BY pool, timestamp, sample_key`).all();
    const remove = this.db.prepare("DELETE FROM codex_quota_observations WHERE sample_key = ?");
    let pool = null;
    let kept = null;
    for (const row of rows) {
      if (row.quality !== "valid") continue;
      const point = quotaPoint(row);
      if (row.pool !== pool || quotaSampleKept(kept, point)) {
        pool = row.pool;
        kept = point;
        continue;
      }
      remove.run(row.sample_key);
    }
  }

  compactStoredQuotaSamples() {
    const rows = this.db.prepare(`SELECT source, pool, bucket, timestamp, used_percent, window_minutes, resets_at, starts_at, plan_type
      FROM quota_samples ORDER BY source, pool, timestamp, bucket`).all();
    const remove = this.db.prepare("DELETE FROM quota_samples WHERE source = ? AND pool = ? AND bucket = ?");
    let group = null;
    let kept = null;
    for (const row of rows) {
      const point = quotaPoint(row);
      const key = `${row.source}\0${row.pool}`;
      if (key !== group || quotaSampleKept(kept, point)) {
        group = key;
        kept = point;
        continue;
      }
      remove.run(row.source, row.pool, row.bucket);
    }
  }

  saveBalanceSample(sample) {
    const values = [sample.timestamp, sample.total, sample.toppedUp, sample.granted];
    if (!sample.accountKey || !["CNY", "USD"].includes(sample.currency)
      || values.some((value) => value == null || !Number.isFinite(Number(value)))) throw new Error("余额采样无效");
    const origin = sample.origin || "observed";
    // A flat stretch only needs its start and a moving end. Connecting the last
    // change straight to the next one would draw a slope across time the
    // balance actually stayed still.
    if (origin === "observed") {
      const same = (row) => row && Number(row.total) === Number(sample.total)
        && Number(row.topped_up) === Number(sample.toppedUp)
        && Number(row.granted) === Number(sample.granted);
      const recent = this.db.prepare(`SELECT timestamp, total, topped_up, granted FROM balance_samples
        WHERE source = ? AND account_key = ? AND currency = ? AND origin = 'observed'
        ORDER BY timestamp DESC LIMIT 2`).all(sample.source, sample.accountKey, sample.currency);
      if (same(recent[0]) && recent[0].timestamp === sample.timestamp) return;
      if (same(recent[0]) && same(recent[1])) {
        const taken = this.db.prepare(`SELECT 1 FROM balance_samples
          WHERE source = ? AND account_key = ? AND currency = ? AND timestamp = ?`).get(
          sample.source, sample.accountKey, sample.currency, sample.timestamp);
        if (taken) return;
        this.db.prepare(`UPDATE balance_samples SET timestamp = ?
          WHERE source = ? AND account_key = ? AND currency = ? AND timestamp = ? AND origin = 'observed'`)
          .run(sample.timestamp, sample.source, sample.accountKey, sample.currency, recent[0].timestamp);
        return;
      }
    }
    this.db.prepare(`INSERT INTO balance_samples (source, account_key, currency, timestamp, total, topped_up, granted, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source, account_key, currency, timestamp)
      DO UPDATE SET total=excluded.total, topped_up=excluded.topped_up, granted=excluded.granted, origin=excluded.origin
      WHERE balance_samples.origin != 'observed' OR excluded.origin = 'observed'`)
      .run(sample.source, sample.accountKey, sample.currency, sample.timestamp, sample.total, sample.toppedUp, sample.granted, origin);
  }

  balanceBounds({ source = "deepseek", accountKey, currency, end = Date.now() + 1 } = {}) {
    if (!accountKey) return { minAt: null, maxAt: null };
    const row = this.db.prepare(`SELECT MIN(timestamp) AS minAt, MAX(timestamp) AS maxAt FROM balance_samples
      WHERE source = ? AND account_key = ? AND currency = ? AND timestamp < ?`).get(source, accountKey, currency, end);
    return { minAt: row?.minAt == null ? null : Number(row.minAt), maxAt: row?.maxAt == null ? null : Number(row.maxAt) };
  }

  listBalanceTimestamps({ source = "deepseek", accountKey, currency, end = Date.now() + 1 } = {}) {
    if (!accountKey) return [];
    return this.db.prepare(`SELECT timestamp FROM balance_samples
      WHERE source = ? AND account_key = ? AND currency = ? AND timestamp < ?
      ORDER BY timestamp`).all(source, accountKey, currency, end).map((row) => row.timestamp);
  }

  getBalanceSamples({ source = "deepseek", accountKey, currency, start = 0, end = Date.now() + 1 } = {}) {
    if (!accountKey) return [];
    return this.db.prepare(`SELECT timestamp AS at, currency, total AS balance, topped_up AS toppedUp, granted, origin
      FROM balance_samples WHERE source = ? AND account_key = ? AND currency = ? AND timestamp >= ? AND timestamp < ?
      ORDER BY timestamp`).all(source, accountKey, currency, start, end).map((row) => ({ ...row }));
  }

  saveCache(key, value) {
    this.saveCacheSerialized(key, JSON.stringify(value));
  }

  // Internal callers can reuse a canonical JSON string already needed for rollback.
  saveCacheSerialized(key, json) {
    this.cacheWriteStatement ||= this.db.prepare(`
      INSERT INTO app_cache (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    this.cacheWriteStatement.run(String(key), json, Date.now());
  }

  loadCache(key) {
    const row = this.db.prepare("SELECT value, updated_at FROM app_cache WHERE key = ?").get(String(key));
    if (!row) return null;
    try {
      return { value: JSON.parse(row.value), updatedAt: Number(row.updated_at) };
    } catch {
      return null;
    }
  }

  stats() {
    const read = () => this.readStats();
    return structuredClone(this.readCache ? this.readCache.get('events', 'stats', null, read) : read());
  }

  readStats() {
    const overall = this.db.prepare("SELECT COUNT(*) AS count, MIN(timestamp) AS earliest, MAX(timestamp) AS latest FROM usage_events").get();
    const sources = this.db.prepare("SELECT source, COUNT(*) AS count, MIN(timestamp) AS earliest, MAX(timestamp) AS latest FROM usage_events GROUP BY source").all();
    return {
      path: this.dbPath,
      count: Number(overall?.count || 0),
      earliest: overall?.earliest == null ? null : Number(overall.earliest),
      latest: overall?.latest == null ? null : Number(overall.latest),
      sources: Object.fromEntries(sources.map((row) => [row.source, {
        count: Number(row.count),
        earliest: Number(row.earliest),
        latest: Number(row.latest),
      }])),
    };
  }

  migrateLegacyHistory() {
    if (this.loadCache("legacy-history-migrated")) return;
    try {
      const history = JSON.parse(fs.readFileSync(LEGACY_HISTORY_PATH, "utf8"));
      for (const sample of history.samples || []) {
        const timestamp = Number(sample.t);
        if (!Number.isFinite(timestamp)) continue;
        if (Number.isFinite(Number(sample.autoPct))) {
          this.saveQuotaSample({ source: "cursor", pool: "cursor-models", timestamp, usedPercent: Number(sample.autoPct) });
        }
        if (Number.isFinite(Number(sample.apiPct))) {
          this.saveQuotaSample({ source: "cursor", pool: "other-models", timestamp, usedPercent: Number(sample.apiPct) });
        }
      }
    } catch {
      // Older installs may not have the JSON snapshot history.
    }
    this.saveCache("legacy-history-migrated", { at: Date.now() });
  }

  close() {
    this.db.close();
  }
}

let singleton;

function getHistory() {
  if (!singleton) singleton = new UsageHistory();
  return singleton;
}

module.exports = { APP_DIR, HISTORY_DB_PATH, UsageHistory, getHistory };

/**
 * Pure persistence-row logic: everything in the storage worker that needs
 * neither a database, a file system, nor a worker-thread port.
 *
 * worker.ts owns the side effects (opening SQLite, transactions, the message
 * loop); this module owns the decisions, so they are unit-testable without
 * spawning a worker:
 *
 *  - the schema and every SQL statement (static invariants are checked in
 *    test/persist/worker-core.test.ts: the upsert's placeholder count matches
 *    the column list, and every column the statements reference exists),
 *  - `classify`: the ONLY place driver errors become codes. SQL/driver error
 *    text can echo paths and serialized content, so nothing but a fixed
 *    PERSIST_ERROR_CODES entry ever leaves the persistence layer,
 *  - `deriveSessionRow`: a flush row -> the indexed columns + the gzip'd
 *    payload, including the activity-timestamp guard that stops a stale
 *    flush from an old plugin instance clobbering newer rows,
 *  - `decodeHydratedRow`: a stored row -> the hydrated session (or undefined
 *    when the payload must be skipped).
 *
 * Privacy: rows contain aggregate metadata only (keys/sizes/counts/estimates
 * plus the already content-free Analysis snapshots, compressed).
 */
import { gzipSync, gunzipSync } from "node:zlib"
import type { PersistErrorCode } from "../shared/error-codes.ts"
import { finiteOr } from "../shared/numeric.ts"
import type { PersistFlushRow, PersistHydratedSession } from "./protocol.ts"

// ---------------------------------------------------------------------------
// SQLite engine surface (structural: bun:sqlite and node:sqlite both fit)
// ---------------------------------------------------------------------------

export interface Statement {
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  run(...params: unknown[]): unknown
}
export interface Database {
  exec(sql: string): void
  prepare(sql: string): Statement
  close(): void
}
export type Engine = "bun:sqlite" | "node:sqlite"
export type SqliteFactory = (path: string) => { db: Database; engine: Engine }

// ---------------------------------------------------------------------------
// Schema (own tables only) and statements
// ---------------------------------------------------------------------------

export const SCHEMA_VERSION = "1"

export const DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS location (
  key TEXT PRIMARY KEY,
  directory TEXT NOT NULL,
  workspace_id TEXT,
  last_seen_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session (
  location_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  model_provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_variant TEXT,
  first_captured_at INTEGER NOT NULL,
  last_captured_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  snapshot_count INTEGER NOT NULL,
  hook_error_count INTEGER NOT NULL,
  last_error_code TEXT,
  last_error_at INTEGER,
  latest_estimated_input_tokens INTEGER NOT NULL,
  latest_system_tokens INTEGER NOT NULL,
  latest_message_tokens INTEGER NOT NULL,
  latest_tool_tokens INTEGER NOT NULL,
  latest_message_count INTEGER NOT NULL,
  peak_estimated_input_tokens INTEGER NOT NULL,
  usage_input INTEGER,
  usage_output INTEGER,
  usage_reasoning INTEGER,
  usage_cache_read INTEGER,
  usage_cache_write INTEGER,
  usage_captured_at INTEGER,
  tools_json TEXT,
  payload BLOB NOT NULL,
  payload_bytes INTEGER NOT NULL,
  raw_bytes INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (location_key, session_id)
);
CREATE INDEX IF NOT EXISTS session_active_idx ON session (last_active_at);
CREATE INDEX IF NOT EXISTS session_model_idx ON session (model_provider, model_id);
`

export const SESSION_COLUMNS = [
  "location_key", "session_id", "agent", "model_provider", "model_id", "model_variant",
  "first_captured_at", "last_captured_at", "last_active_at", "snapshot_count",
  "hook_error_count", "last_error_code", "last_error_at",
  "latest_estimated_input_tokens", "latest_system_tokens", "latest_message_tokens", "latest_tool_tokens", "latest_message_count",
  "peak_estimated_input_tokens",
  "usage_input", "usage_output", "usage_reasoning", "usage_cache_read", "usage_cache_write", "usage_captured_at",
  "tools_json", "payload", "payload_bytes", "raw_bytes", "updated_at",
] as const

const USAGE_GUARD =
  "excluded.usage_captured_at IS NOT NULL AND (session.usage_captured_at IS NULL OR excluded.usage_captured_at >= session.usage_captured_at)"

export const UPSERT_SESSION = `INSERT INTO session (${SESSION_COLUMNS.join(", ")}) VALUES (${SESSION_COLUMNS.map(() => "?").join(", ")})
ON CONFLICT (location_key, session_id) DO UPDATE SET
  agent = excluded.agent,
  model_provider = excluded.model_provider,
  model_id = excluded.model_id,
  model_variant = excluded.model_variant,
  first_captured_at = excluded.first_captured_at,
  last_captured_at = excluded.last_captured_at,
  last_active_at = excluded.last_active_at,
  snapshot_count = excluded.snapshot_count,
  hook_error_count = excluded.hook_error_count,
  last_error_code = excluded.last_error_code,
  last_error_at = excluded.last_error_at,
  latest_estimated_input_tokens = excluded.latest_estimated_input_tokens,
  latest_system_tokens = excluded.latest_system_tokens,
  latest_message_tokens = excluded.latest_message_tokens,
  latest_tool_tokens = excluded.latest_tool_tokens,
  latest_message_count = excluded.latest_message_count,
  peak_estimated_input_tokens = excluded.peak_estimated_input_tokens,
  usage_input = CASE WHEN ${USAGE_GUARD} THEN excluded.usage_input ELSE session.usage_input END,
  usage_output = CASE WHEN ${USAGE_GUARD} THEN excluded.usage_output ELSE session.usage_output END,
  usage_reasoning = CASE WHEN ${USAGE_GUARD} THEN excluded.usage_reasoning ELSE session.usage_reasoning END,
  usage_cache_read = CASE WHEN ${USAGE_GUARD} THEN excluded.usage_cache_read ELSE session.usage_cache_read END,
  usage_cache_write = CASE WHEN ${USAGE_GUARD} THEN excluded.usage_cache_write ELSE session.usage_cache_write END,
  usage_captured_at = CASE WHEN ${USAGE_GUARD} THEN excluded.usage_captured_at ELSE session.usage_captured_at END,
  tools_json = excluded.tools_json,
  payload = excluded.payload,
  payload_bytes = excluded.payload_bytes,
  raw_bytes = excluded.raw_bytes,
  updated_at = excluded.updated_at
WHERE excluded.updated_at >= session.updated_at`

export const UPSERT_LOCATION =
  "INSERT INTO location (key, directory, workspace_id, last_seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET directory = excluded.directory, workspace_id = excluded.workspace_id, last_seen_at = excluded.last_seen_at"

export const HYDRATE_SQL =
  "SELECT session_id, last_active_at, payload FROM session WHERE location_key = ? ORDER BY last_active_at DESC, session_id LIMIT ?"

export const STATS_TOTALS_SQL =
  "SELECT COUNT(DISTINCT location_key) AS locations, IFNULL(SUM(payload_bytes), 0) AS payloadBytes, IFNULL(SUM(raw_bytes), 0) AS rawBytes FROM session"
/** Database totals for the health query (bounded, indexed columns only). */
export const HEALTH_TOTALS_SQL =
  "SELECT COUNT(DISTINCT location_key) AS locations, COUNT(*) AS sessions, IFNULL(SUM(snapshot_count), 0) AS snapshots, IFNULL(SUM(payload_bytes), 0) AS payloadBytes, IFNULL(SUM(raw_bytes), 0) AS rawBytes FROM session"

/** Indexed session columns for the cross-location aggregate (the payload BLOB is never read). */
export const GLOBAL_STATS_SESSION_SQL =
  "SELECT location_key, session_id, agent, model_provider, model_id, model_variant, first_captured_at, last_captured_at, last_active_at, snapshot_count, latest_estimated_input_tokens, peak_estimated_input_tokens, usage_input, usage_output, usage_reasoning, usage_cache_read, usage_cache_write, usage_captured_at, tools_json FROM session"

/**
 * The last incremental vacuum, persisted so the once-a-day bound holds across
 * worker restarts and across the per-location workers sharing the file.
 */
export const LAST_VACUUM_KEY = "last_vacuum_at"
export const READ_META_SQL = "SELECT value FROM meta WHERE key = ?"
export const WRITE_META_SQL = "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"

/** Every location's directory, keyed by location key (one small row per location). */
export const LOCATION_DIRECTORIES_SQL = "SELECT key, directory FROM location"

/** Retention: one location's rows beyond its session cap (newest kept), addressed by rowid. */
export const RETENTION_LOCATION_CAP_SQL = `DELETE FROM session WHERE rowid IN (
  SELECT rowid FROM session WHERE location_key = ? ORDER BY last_active_at DESC, session_id LIMIT -1 OFFSET ?
)`

/** Retention: the single least-recently-active row across all locations, addressed by rowid. */
export const RETENTION_BYTE_BUDGET_SQL =
  "DELETE FROM session WHERE rowid IN (SELECT rowid FROM session ORDER BY last_active_at ASC, session_id, location_key LIMIT 1)"

/** Per-location summaries (bounded, newest first), joined against the sessions they own. */
export const GLOBAL_STATS_LOCATION_SQL =
  `SELECT l.key AS key, l.directory AS directory, l.workspace_id AS workspace_id, COUNT(*) AS sessions, IFNULL(SUM(s.snapshot_count), 0) AS snapshots, MAX(s.last_active_at) AS lastActiveAt
     FROM location l JOIN session s ON s.location_key = l.key GROUP BY l.key ORDER BY lastActiveAt DESC LIMIT 50`

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function classify(error: unknown, fallback: PersistErrorCode): PersistErrorCode {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes("SQLITE_BUSY") || message.includes("database is locked")) return "busy-timeout"
  if (message.includes("not a database") || message.includes("malformed") || message.includes("corrupt")) return "db-corrupt"
  if (
    message.includes("not a directory") ||
    message.includes("EACCES") ||
    message.includes("EPERM") ||
    message.includes("EROFS") ||
    message.includes("ENOSPC") ||
    message.includes("EISDIR")
  ) {
    return "db-open-failed"
  }
  return fallback
}

export function changes(result: unknown): number {
  if (typeof result === "object" && result !== null) {
    const value = (result as { changes?: unknown }).changes
    if (typeof value === "number" && Number.isFinite(value)) return value
  }
  return 0
}
export function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

/** Compact latest-snapshot tool ranking for global aggregation (metadata only, bounded). */

// ---------------------------------------------------------------------------
// Row derivation (flush) and payload decoding (hydrate)
// ---------------------------------------------------------------------------

/** Compact latest-snapshot tool ranking for global aggregation (metadata only, bounded). */
export const MAX_TOOL_ENTRIES = 25
export function toolsJsonFor(snapshots: readonly unknown[]): string | null {
  const latest = snapshots[snapshots.length - 1]
  if (typeof latest !== "object" || latest === null) return null
  const tools = (latest as { tools?: unknown }).tools
  if (typeof tools !== "object" || tools === null) return null
  const schema: unknown[][] = []
  const ranked = (tools as { ranked?: unknown }).ranked
  if (Array.isArray(ranked)) {
    for (const tool of ranked.slice(0, MAX_TOOL_ENTRIES)) {
      if (typeof tool === "object" && tool !== null) {
        const t = tool as { id?: unknown; estimatedTokens?: unknown }
        if (typeof t.id === "string") schema.push([t.id, finiteOr(t.estimatedTokens)])
      }
    }
  }
  const io: unknown[][] = []
  const ioRanked = ((tools as { io?: unknown }).io as { ranked?: unknown } | undefined)?.ranked
  if (Array.isArray(ioRanked)) {
    for (const entry of ioRanked.slice(0, MAX_TOOL_ENTRIES)) {
      if (typeof entry === "object" && entry !== null) {
        const e = entry as { name?: unknown; calls?: unknown; results?: unknown; estimatedTokens?: unknown }
        if (typeof e.name === "string") io.push([e.name, finiteOr(e.calls), finiteOr(e.results), finiteOr(e.estimatedTokens)])
      }
    }
  }
  return JSON.stringify({ s: schema, io })
}

export interface DerivedRow {
  readonly values: unknown[]
  readonly rawBytes: number
  readonly compressedBytes: number
}

export function deriveSessionRow(row: PersistFlushRow, locationKey: string, now: number): DerivedRow {
  const snapshots = Array.isArray(row.record.snapshots) ? row.record.snapshots : []
  const latest = snapshots[snapshots.length - 1] as
    | { agent?: unknown; model?: { providerID?: unknown; id?: unknown; variant?: unknown }; totals?: Record<string, unknown>; messages?: { total?: unknown } }
    | undefined
  const errors = row.record.errors ?? { count: 0 }
  let peak = 0
  let firstCapturedAt = 0
  let lastCapturedAt = 0
  for (const snapshot of snapshots) {
    const tokens = finiteOr((snapshot as { totals?: { estimatedInputTokens?: unknown } } | undefined)?.totals?.estimatedInputTokens)
    if (tokens > peak) peak = tokens
    const capturedAt = finiteOr((snapshot as { capturedAt?: unknown } | undefined)?.capturedAt)
    if (capturedAt > 0 && (firstCapturedAt === 0 || capturedAt < firstCapturedAt)) firstCapturedAt = capturedAt
    if (capturedAt > lastCapturedAt) lastCapturedAt = capturedAt
  }
  const usage = row.usage
  // The conflict guard uses the session's ACTIVITY instant (snapshot/error/
  // usage activity), never the write time: a stale flush from an old plugin
  // instance then loses against rows written by the newer instance.
  const updatedAt = Math.max(finiteOr(row.lastActiveAt), finiteOr(errors.lastAt), lastCapturedAt, usage ? finiteOr(usage.capturedAt) : 0)
  const raw = JSON.stringify({ v: 1, snapshots, errors })
  const rawBytes = Buffer.byteLength(raw, "utf8")
  const compressed = gzipSync(Buffer.from(raw, "utf8"))
  const values: unknown[] = [
    locationKey,
    row.sessionID,
    str(latest?.agent),
    str(latest?.model?.providerID),
    str(latest?.model?.id),
    typeof latest?.model?.variant === "string" ? latest.model.variant : null,
    firstCapturedAt,
    lastCapturedAt,
    finiteOr(row.lastActiveAt, now),
    snapshots.length,
    finiteOr(errors.count),
    typeof errors.lastCode === "string" ? errors.lastCode : null,
    typeof errors.lastAt === "number" ? errors.lastAt : null,
    finiteOr(latest?.totals?.estimatedInputTokens),
    finiteOr(latest?.totals?.systemTokens),
    finiteOr(latest?.totals?.messageTokens),
    finiteOr(latest?.totals?.toolTokens),
    finiteOr(latest?.messages?.total),
    peak,
    usage ? usage.input : null,
    usage ? usage.output : null,
    usage ? usage.reasoning : null,
    usage ? usage.cacheRead : null,
    usage ? usage.cacheWrite : null,
    usage ? usage.capturedAt : null,
    toolsJsonFor(snapshots),
    compressed,
    compressed.byteLength,
    rawBytes,
    updatedAt,
  ]
  return { values, rawBytes, compressedBytes: compressed.byteLength }
}
/**
 * Decodes one stored row into a hydrated session. Returns undefined for any
 * row that must be skipped: a missing session id, a payload that is not valid
 * gzip'd JSON, or one without a snapshot array. Never throws.
 */
export function decodeHydratedRow(row: unknown): PersistHydratedSession | undefined {
  const r = row as { session_id?: unknown; last_active_at?: unknown; payload?: unknown } | null | undefined
  const sessionID = str(r?.session_id)
  if (sessionID.length === 0) return undefined
  try {
    const payload = r?.payload
    const blob = payload instanceof Uint8Array ? payload : new Uint8Array(payload as ArrayBuffer)
    const parsed = JSON.parse(gunzipSync(Buffer.from(blob)).toString("utf8")) as {
      snapshots?: unknown
      errors?: { count?: unknown; lastAt?: unknown; lastCode?: unknown }
    } | null
    if (!Array.isArray(parsed?.snapshots)) return undefined
    const errors = parsed.errors
    return {
      sessionID,
      lastActiveAt: finiteOr(r?.last_active_at),
      snapshots: parsed.snapshots,
      errors: {
        count: finiteOr(errors?.count),
        ...(typeof errors?.lastAt === "number" ? { lastAt: errors.lastAt } : {}),
        ...(typeof errors?.lastCode === "string" ? { lastCode: errors.lastCode } : {}),
      },
    }
  } catch {
    return undefined
  }
}

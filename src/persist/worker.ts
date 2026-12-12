/**
 * Persistence worker entry: the ONLY place this plugin touches SQLite, the
 * filesystem, or zlib - and the only module that may talk to a parent port.
 *
 * The OpenCode server runs plugins under Bun, whose sqlite drivers are
 * synchronous-only - every statement here would block the server's event loop
 * if it ran on the main thread. The main-thread manager (./manager.ts)
 * therefore only enqueues O(1) dirty marks and posts plain objects; this
 * worker serializes, gzip-compresses, and writes them inside WAL transactions.
 *
 * This file is the effectful shell: opening the database (with corruption
 * recovery), transactions, retention, and the strictly FIFO message loop that
 * preserves per-session write ordering. Every decision - which fixed code a
 * driver error maps to, how a flush row becomes columns, how a stored row is
 * decoded - lives in the pure, worker-free ./worker-core.ts and is unit
 * tested there; the shell itself is covered by the real-worker integration
 * tests in test/persist/worker.test.ts.
 *
 * Crash consistency: WAL journal + synchronous=NORMAL + one transaction per
 * flush (batched upserts + maintenance commit or roll back atomically; a
 * power loss can drop the most recent un-checkpointed transactions but never
 * corrupts committed state).
 *
 * Concurrent-writer safety: each location's plugin instance runs its own
 * worker against the same database file; WAL plus a bounded busy_timeout
 * serializes overlapping writers (a location reload's old/new instances),
 * and every session upsert is guarded by the session's ACTIVITY timestamp,
 * so a late flush from an old instance can never clobber rows written by
 * its replacement. Usage columns additionally update only when the incoming
 * cumulative event is at least as fresh (replace-not-sum across restarts).
 *
 * Own data only: this database is the plugin's own file; OpenCode's own
 * database (opencode.db) is never opened. Retention deletes are scoped to
 * this schema's rows exclusively.
 */
import { chmodSync, mkdirSync, renameSync, statSync } from "node:fs"
import { join } from "node:path"
import { parentPort } from "node:worker_threads"
import type { PersistErrorCode } from "../shared/error-codes.ts"
import { buildGlobalStats, type StatsLocationRow, type StatsSessionRow } from "./stats.ts"
import { finiteOr } from "../shared/numeric.ts"
import {
  classify,
  changes,
  DDL,
  decodeHydratedRow,
  deriveSessionRow,
  GLOBAL_STATS_LOCATION_SQL,
  GLOBAL_STATS_SESSION_SQL,
  HEALTH_TOTALS_SQL,
  HYDRATE_SQL,
  LAST_VACUUM_KEY,
  READ_META_SQL,
  WRITE_META_SQL,
  LOCATION_DIRECTORIES_SQL,
  RETENTION_BYTE_BUDGET_SQL,
  RETENTION_LOCATION_CAP_SQL,
  SCHEMA_VERSION,
  STATS_TOTALS_SQL,
  UPSERT_LOCATION,
  UPSERT_SESSION,
  type Database,
  type Engine,
  type SqliteFactory,
  type Statement,
} from "./worker-core.ts"
import type {
  PersistBudgets,
  PersistFlushRow,
  PersistHealthResult,
  PersistHydratedSession,
  PersistHydrateResult,
  PersistInitResult,
  PersistFlushResult,
  PersistLocation,
  PersistRequest,
  PersistResponse,
} from "./protocol.ts"
import type { GlobalStatsPayload } from "../types.ts"

const port = parentPort
if (port === null) throw new Error("persist-worker requires a parent port")

// ---------------------------------------------------------------------------
// SQLite engine loading: bun:sqlite (host runtime), node:sqlite fallback.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

let sqliteFactory: SqliteFactory | undefined

async function loadSqliteFactory(): Promise<void> {
  const bun = (await import("bun:sqlite").catch(() => undefined)) as { Database: new (path: string) => Database } | undefined
  if (bun !== undefined) {
    sqliteFactory = path => ({ db: new bun.Database(path), engine: "bun:sqlite" })
    return
  }
  const node = (await import("node:sqlite").catch(() => undefined)) as { DatabaseSync: new (path: string) => Database } | undefined
  if (node !== undefined) {
    sqliteFactory = path => ({ db: new node.DatabaseSync(path), engine: "node:sqlite" })
  }
}

/** bun:sqlite's query() caches statements; keep a cache for node:sqlite too so flush loops reuse them. */
const statements = new Map<string, Statement>()
function stmt(sql: string): Statement {
  if (db === undefined) throw new Error("not initialized")
  let cached = statements.get(sql)
  if (cached === undefined) {
    cached = db.prepare(sql)
    statements.set(sql, cached)
  }
  return cached
}

// ---------------------------------------------------------------------------
// Schema (own tables only)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Worker state
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------

let db: Database | undefined
let dbPath = ""
let engine: Engine | "none" = "none"
let recoveredFromCorruption = false
let budgets: PersistBudgets = { maxSessionsPerLocation: 50, maxAgeMs: 30 * 24 * 60 * 60 * 1000, byteBudgetBytes: 32 * 1024 * 1024 }
let location: PersistLocation = { key: "", directory: "" }
let lastMaintenanceAt = 0
let lastMaintenanceDeleted = 0
let lastVacuumAt = 0
const VACUUM_INTERVAL_MS = 24 * 60 * 60 * 1000

// ---------------------------------------------------------------------------
// Port replies and file/stat helpers
// ---------------------------------------------------------------------------

function reply(response: PersistResponse): void {
  port?.postMessage(response)
}

function fail(id: number, code: PersistErrorCode): void {
  reply({ id, ok: false, code })
}

function fileBytes(): number {
  let total = 0
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      total += statSync(dbPath + suffix).size
    } catch {
      // Optional files (fresh WAL, checkpointed) may not exist.
    }
  }
  return total
}

/** The persisted last-vacuum instant (0 when never recorded or unreadable). */
function storedVacuumAt(): number {
  const row = stmt(READ_META_SQL).get(LAST_VACUUM_KEY) as { value?: unknown } | undefined
  const value = typeof row?.value === "string" ? Number(row.value) : Number.NaN
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** Retention enforcement (own rows only): age, per-location cap, global byte budget. */
function maintenanceDeleted(now: number): number {
  let deleted = 0
  deleted += changes(stmt("DELETE FROM session WHERE last_active_at < ?").run(now - budgets.maxAgeMs))
  // Rows are addressed by rowid, never by bare session_id: the primary key
  // is (location_key, session_id), and the same session id can exist under
  // two location keys (a moved session, a workspace discriminator). Matching
  // on session_id alone would trim another location's row too.
  deleted += changes(stmt(RETENTION_LOCATION_CAP_SQL).run(location.key, budgets.maxSessionsPerLocation))
  // Global byte budget: evict least-recently-active rows ONE at a time so
  // the total converges near the budget instead of overshooting to zero.
  for (let i = 0; i < 500; i++) {
    const total = finiteOr((stmt("SELECT IFNULL(SUM(payload_bytes), 0) AS c FROM session").get() as { c?: number } | undefined)?.c)
    if (total <= budgets.byteBudgetBytes) break
    const chunk = changes(stmt(RETENTION_BYTE_BUDGET_SQL).run())
    deleted += chunk
    if (chunk === 0) break
  }
  stmt("DELETE FROM location WHERE key NOT IN (SELECT DISTINCT location_key FROM session)").run()
  return deleted
}

// ---------------------------------------------------------------------------
// Request handlers
// ---------------------------------------------------------------------------

function initialize(request: { dbDirectory: string; location: PersistLocation; budgets: PersistBudgets }): PersistInitResult {
  if (sqliteFactory === undefined) {
    const error = new Error("no sqlite engine")
    error.name = "DbOpenFailed"
    throw error
  }
  budgets = request.budgets
  location = request.location
  mkdirSync(request.dbDirectory, { recursive: true })
  try {
    chmodSync(request.dbDirectory, 0o700)
  } catch {
    // Best effort (some filesystems reject chmod).
  }
  dbPath = join(request.dbDirectory, "context-doctor.db")
  recoveredFromCorruption = false
  for (let attempt = 0; attempt < 2; attempt++) {
    let candidate: Database | undefined
    try {
      // Opening is inside the try: a driver that rejects a corrupt file at
      // open time must reach the same move-aside recovery as one that
      // rejects it at the first statement.
      const opened = sqliteFactory(dbPath)
      candidate = opened.db
      // busy_timeout FIRST: converting the journal mode takes a write lock,
      // and a concurrent worker's init must wait rather than fail fast.
      candidate.exec("PRAGMA busy_timeout = 1500")
      for (let pragmaAttempt = 0; pragmaAttempt < 4; pragmaAttempt += 1) {
        try {
          candidate.exec("PRAGMA journal_mode = WAL")
          break
        } catch (error) {
          if (pragmaAttempt === 3 || classify(error, "init-failed") !== "busy-timeout") throw error
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + pragmaAttempt * 50)
        }
      }
      candidate.exec("PRAGMA synchronous = NORMAL")
      candidate.exec("PRAGMA auto_vacuum = INCREMENTAL")
      candidate.exec(DDL)
      candidate.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION)
      try {
        chmodSync(dbPath, 0o600)
      } catch {
        // Best effort.
      }
      db = candidate
      engine = opened.engine
      return {
        dbPath,
        engine: opened.engine,
        recoveredFromCorruption,
        schemaVersion: Number.parseInt(SCHEMA_VERSION, 10),
      }
    } catch (error) {
      try {
        candidate?.close()
      } catch {
        // Already closed.
      }
      candidate = undefined
      if (classify(error, "init-failed") === "db-corrupt" && attempt === 0) {
        // Own file only: move the unreadable database aside and start fresh.
        try {
          const aside = `${dbPath}.corrupt-${Date.now()}`
          renameSync(dbPath, aside)
          // The WAL, shared-memory and rollback-journal files belong to the corrupt database;
          // left in place, SQLite could replay them into the fresh file.
          for (const suffix of ["-wal", "-shm", "-journal"]) {
            try {
              renameSync(dbPath + suffix, aside + suffix)
            } catch {
              // Absent sidecars are the common case.
            }
          }
          recoveredFromCorruption = true
          statements.clear()
          continue
        } catch {
          throw error
        }
      }
      throw error
    }
  }
  throw new Error("unreachable")
}

function handleFlush(request: { sessions: readonly PersistFlushRow[]; maintenance: boolean }): PersistFlushResult {
  if (db === undefined) throw new Error("not initialized")
  const now = Date.now()
  let rawBytes = 0
  let compressedBytes = 0
  let written = 0
  let deleted = 0
  const ranMaintenance = request.maintenance
  db.exec("BEGIN IMMEDIATE")
  try {
    const locationStmt = stmt(UPSERT_LOCATION)
    const sessionStmt = stmt(UPSERT_SESSION)
    for (const row of request.sessions) {
      if (typeof row.sessionID !== "string" || row.sessionID.length === 0) continue
      locationStmt.run(location.key, location.directory, location.workspaceID ?? null, now)
      const derived = deriveSessionRow(row, location.key, now)
      rawBytes += derived.rawBytes
      compressedBytes += derived.compressedBytes
      sessionStmt.run(...derived.values)
      written += 1
    }
    let vacuumed = false
    if (ranMaintenance) {
      deleted = maintenanceDeleted(now)
      // Re-read inside the transaction: another location's worker may have
      // vacuumed since this one started. A recorded instant in the future (a
      // clock that stepped back) is ignored rather than deferring forever.
      const stored = storedVacuumAt()
      const previous = Math.max(lastVacuumAt, stored <= now ? stored : 0)
      if (now - previous > VACUUM_INTERVAL_MS) {
        db.exec("PRAGMA incremental_vacuum(64)")
        stmt(WRITE_META_SQL).run(LAST_VACUUM_KEY, String(now))
        vacuumed = true
      }
    }
    db.exec("COMMIT")
    // In-memory state only moves once the transaction committed: a rolled
    // back vacuum must not suppress the next attempt for a day.
    if (ranMaintenance) {
      if (vacuumed) lastVacuumAt = now
      lastMaintenanceAt = now
      lastMaintenanceDeleted = deleted
    }
    return { written, rawBytes, compressedBytes, maintenanceRan: ranMaintenance, deletedByMaintenance: deleted }
  } catch (error) {
    try {
      db.exec("ROLLBACK")
    } catch {
      // Connection already rolled back.
    }
    throw error
  }
}

function handleHydrate(request: { locationKey: string }): PersistHydrateResult {
  if (db === undefined) throw new Error("not initialized")
  const rows = stmt(HYDRATE_SQL).all(request.locationKey, budgets.maxSessionsPerLocation) as unknown[]
  const sessions: PersistHydratedSession[] = []
  let skipped = 0
  for (const raw of rows) {
    // A row that fails validation is skipped (counted), never fatal.
    const session = decodeHydratedRow(raw)
    if (session === undefined) skipped += 1
    else sessions.push(session)
  }
  return { sessions, skipped }
}

function handleHealth(): PersistHealthResult {
  if (db === undefined) throw new Error("not initialized")
  const totals = stmt(HEALTH_TOTALS_SQL).get() as Record<string, number> | undefined
  return {
    dbPath,
    engine,
    fileBytes: fileBytes(),
    locations: finiteOr(totals?.locations),
    sessions: finiteOr(totals?.sessions),
    snapshots: finiteOr(totals?.snapshots),
    payloadBytes: finiteOr(totals?.payloadBytes),
    rawBytes: finiteOr(totals?.rawBytes),
    ...(lastMaintenanceAt > 0 ? { lastMaintenanceAt } : {}),
    ...(lastMaintenanceDeleted > 0 ? { lastMaintenanceDeleted } : {}),
  }
}

function handleGlobalStats(topN: number): GlobalStatsPayload {
  if (db === undefined) throw new Error("not initialized")
  const sessionRows = stmt(GLOBAL_STATS_SESSION_SQL).all() as unknown as StatsSessionRow[]
  const locationRows = stmt(GLOBAL_STATS_LOCATION_SQL).all() as unknown as StatsLocationRow[]
  const totals = stmt(STATS_TOTALS_SQL).get() as Record<string, number> | undefined
  // Every location, not only the 50 newest summaries; keyed by location key.
  const directoryOfLocation = new Map<string, string>()
  for (const row of stmt(LOCATION_DIRECTORIES_SQL).all() as { key?: unknown; directory?: unknown }[]) {
    if (typeof row.key === "string" && typeof row.directory === "string") directoryOfLocation.set(row.key, row.directory)
  }
  return buildGlobalStats(sessionRows, {
    topN,
    budgets,
    generatedAt: Date.now(),
    locationCount: finiteOr(totals?.locations),
    payloadBytes: finiteOr(totals?.payloadBytes),
    rawBytes: finiteOr(totals?.rawBytes),
    directoryOfLocation,
    locations: locationRows.map(row => ({
      directory: row.directory,
      ...(row.workspace_id !== null && row.workspace_id !== undefined ? { workspaceID: row.workspace_id } : {}),
      sessions: finiteOr(row.sessions),
      snapshots: finiteOr(row.snapshots),
      lastActiveAt: finiteOr(row.lastActiveAt),
    })),
  })
}

// ---------------------------------------------------------------------------
// FIFO message loop (strictly serial: preserves per-session write ordering)
// ---------------------------------------------------------------------------

const queue: PersistRequest[] = []
let draining = false

port.on("message", (request: PersistRequest) => {
  queue.push(request)
  void drain()
})

async function drain(): Promise<void> {
  if (draining) return
  draining = true
  try {
    while (queue.length > 0) {
      const request = queue.shift()!
      try {
        if (request.kind === "init") {
          if (sqliteFactory === undefined) await loadSqliteFactory()
          const result = initialize(request)
          reply({ id: request.id, ok: true, kind: "init", result })
          continue
        }
        if (db === undefined) {
          fail(request.id, "init-failed")
          continue
        }
        switch (request.kind) {
          case "hydrate":
            reply({ id: request.id, ok: true, kind: "hydrate", result: handleHydrate(request) })
            break
          case "flush": {
            const result = handleFlush(request)
            reply({ id: request.id, ok: true, kind: "flush", result })
            break
          }
          case "globalStats": {
            const result = handleGlobalStats(request.topN)
            reply({ id: request.id, ok: true, kind: "globalStats", result })
            break
          }
          case "health":
            reply({ id: request.id, ok: true, kind: "health", result: handleHealth() })
            break
        }
      } catch (error) {
        const fallback: PersistErrorCode =
          request.kind === "flush"
            ? "flush-failed"
            : request.kind === "hydrate"
              ? "hydrate-failed"
              : request.kind === "init"
                ? "init-failed"
                : "query-failed"
        fail(request.id, classify(error, fallback))
      }
    }
  } finally {
    draining = false
  }
}

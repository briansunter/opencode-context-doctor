/**
 * Main-thread persistence manager.
 *
 * Hard rule: the context-hook / model critical path never waits on disk,
 * compression, or SQLite. `markDirty` is O(1) map bookkeeping (bounded by
 * the store's session cap) plus an unref'd debounce timer; serialization,
 * gzip, and all SQLite statements happen in the worker thread
 * (./worker.ts). Flushes are serialized (one in-flight batch; further
 * captures coalesce into the next batch), so per-session ordering is
 * preserved and the worker queue is bounded by construction.
 *
 * Failure model: any storage failure degrades explicitly - a fixed
 * PERSIST_ERROR_CODES code lands in diagnostics, and the in-memory store
 * keeps working unchanged (memory stays the source of truth; the next
 * capture schedules a retry).
 */
import { Worker } from "node:worker_threads"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { PersistErrorCode } from "../shared/error-codes.ts"
import type {
  PersistBudgets,
  PersistFlushResult,
  PersistFlushRow,
  PersistHealthResult,
  PersistHydrateResult,
  PersistInitResult,
  PersistLocation,
  PersistRequest,
  PersistResponse,
} from "./protocol.ts"
import type { SnapshotStore } from "../session/store.ts"
import type { GlobalStatsPayload, PersistenceHealth, PersistenceStatus } from "../types.ts"
import { persistDefaults } from "./defaults.ts"
import { unavailableGlobalStats } from "./stats.ts"

/** Retention/flush defaults; defined in ./defaults.ts, re-exported for existing importers. */
export { persistDefaults } from "./defaults.ts"

/** Canonical per-location key: directory plus optional workspace discriminator. */
export function locationKey(directory: string, workspaceID?: string): string {
  return workspaceID !== undefined && workspaceID.length > 0 ? `${directory}#${workspaceID}` : directory
}

/**
 * Default on-disk state directory for this plugin's OWN data (never inside
 * OpenCode's data directory, never its database): the XDG data home.
 */
export function defaultStorageDirectory(): string {
  const xdg = process.env.XDG_DATA_HOME
  const base = typeof xdg === "string" && xdg.length > 0 && xdg.startsWith("/") ? xdg : join(homedir(), ".local", "share")
  return join(base, "opencode-context-doctor")
}


export interface PersistenceOptions {
  /** Canonical location directory (per-location isolation key part 1). */
  readonly directory: string
  readonly workspaceID?: string
  /** Overrides the default user state directory (tests, explicit opt-out paths). */
  readonly storageDirectory?: string
  readonly budgets: PersistBudgets
  readonly debounceMs?: number
  readonly maintenanceIntervalMs?: number
  readonly now?: () => number
  /** Injectable transport factory for deterministic tests; defaults to a real worker. Throwing = spawn failure. */
  readonly backend?: () => PersistenceBackend
  readonly workerPath?: string
}

/**
 * The worker entry, resolved RELATIVE TO THIS FILE. This is a runtime file
 * dependency, not an `import`, so it is invisible to import-graph tooling: the
 * worker must stay a sibling of this module, and any packaging manifest must
 * ship it (test/architecture/package-files.test.ts checks both).
 */
export const WORKER_FILENAME = "worker.ts"

export function defaultWorkerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), WORKER_FILENAME)
}

export interface PersistenceBackend {
  post(message: PersistRequest): void
  onMessage(listener: (response: PersistResponse) => void): void
  terminate(): Promise<void>
}

export class RealWorkerBackend implements PersistenceBackend {
  private readonly worker: Worker
  constructor(workerPath: string) {
    this.worker = new Worker(workerPath)
  }
  post(message: PersistRequest): void {
    this.worker.postMessage(message)
  }
  onMessage(listener: (response: PersistResponse) => void): void {
    this.worker.on("message", listener as (value: unknown) => void)
  }
  async terminate(): Promise<void> {
    await this.worker.terminate()
  }
}

interface Pending {
  resolve: (value: never) => void
  reject: (error: PersistFailure) => void
  timer: ReturnType<typeof setTimeout>
}

/** Distributive Omit so request payloads keep their per-kind union shape. */
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never
type PersistRequestPayload = DistributiveOmit<PersistRequest, "id">

/** Rejection carries a fixed code only - never error text (privacy). */
export interface PersistFailure {
  readonly code: PersistErrorCode
}

export interface Persistence {
  /** O(1), synchronous, safe to call from the context hook. */
  markDirty(sessionID: string): void
  /** Restores persisted sessions into the store (live captures always win). Resolves once. */
  hydrate(): Promise<void>
  /** Serial flush; resolves when the current batch (if any) is written or failed. */
  flushNow(): Promise<void>
  /** Bounded on-demand aggregate across all locations (worker-side query). */
  globalStats(topN: number): Promise<GlobalStatsPayload>
  /** Sync health snapshot (local counters + last known worker totals). */
  health(): PersistenceHealth
  /** Refreshes worker totals with a bounded query, then returns health. */
  refreshHealth(): Promise<PersistenceHealth>
  /** Flushes the durable queue (bounded wait), then terminates the worker. */
  dispose(timeoutMs?: number): Promise<void>
  readonly location: PersistLocation
}

const REQUEST_TIMEOUT_MS: Record<PersistRequest["kind"], number> = {
  init: 10_000,
  hydrate: 15_000,
  flush: 10_000,
  globalStats: 5_000,
  health: 2_000,
}

export function createPersistence(store: SnapshotStore, options: PersistenceOptions): Persistence {
  const now = options.now ?? (() => Date.now())
  const directory = options.storageDirectory ?? defaultStorageDirectory()
  const loc: PersistLocation = {
    key: locationKey(options.directory, options.workspaceID),
    directory: options.directory,
    ...(options.workspaceID !== undefined ? { workspaceID: options.workspaceID } : {}),
  }
  const debounceMs = options.debounceMs ?? persistDefaults.debounceMs
  const maintenanceIntervalMs = options.maintenanceIntervalMs ?? persistDefaults.maintenanceIntervalMs

  let status: PersistenceStatus = "pending"
  let lastErrorCode: string | undefined
  let lastErrorAt: number | undefined
  let disposed = false
  /** Set during dispose: blocks new work but allows the final forced flush. */
  let disposing = false
  let hydrated = false
  const dirty = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let flushInFlight: Promise<void> | undefined
  let lastMaintenanceTrigger = 0

  // Local counters (survive worker restarts/replies; feed diagnostics).
  let flushes = 0
  let flushFailures = 0
  let flushedSessions = 0
  let lastFlushAt: number | undefined
  let writtenRawBytes = 0
  let writtenCompressedBytes = 0
  let hydratedSessions = 0
  let hydratedAt: number | undefined
  let workerHealth: PersistHealthResult | undefined
  let initInfo: PersistInitResult | undefined

  let backend: PersistenceBackend | undefined
  let seq = 0
  const pending = new Map<number, Pending>()

  const recordError = (code: PersistErrorCode): void => {
    lastErrorCode = code
    lastErrorAt = now()
  }

/** Distributive Omit so request payloads keep their per-kind union shape. */
  const request = <T>(payload: PersistRequestPayload): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      if (backend === undefined) {
        reject({ code: "disabled" } satisfies PersistFailure)
        return
      }
      seq += 1
      const id = seq
      const timer_ = setTimeout(() => {
        pending.delete(id)
        recordError("timeout")
        reject({ code: "timeout" } satisfies PersistFailure)
      }, REQUEST_TIMEOUT_MS[payload.kind])
      timer_.unref?.()
      pending.set(id, {
        resolve: resolve as (value: never) => void,
        reject,
        timer: timer_,
      })
      backend!.post({ ...payload, id } as PersistRequest)
    })
  }

  const handleResponse = (response: PersistResponse): void => {
    const waiter = pending.get(response.id)
    if (waiter === undefined) return
    pending.delete(response.id)
    clearTimeout(waiter.timer)
    if (response.ok) {
      ;(waiter.resolve as (value: unknown) => void)(response.result)
    } else {
      recordError(response.code)
      waiter.reject({ code: response.code } satisfies PersistFailure)
    }
  }

  const schedule = (): void => {
    if (disposed || disposing || status !== "active" || timer !== undefined || flushInFlight !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void flush()
    }, debounceMs)
    timer.unref?.()
  }

  const collect = (): PersistFlushRow[] => {
    const rows: PersistFlushRow[] = []
    for (const sessionID of dirty) {
      const entry = store.get(sessionID)
      if (entry === undefined) continue // evicted before flush; retention converges the database
      const live = entry.usage.live
      rows.push({
        sessionID,
        lastActiveAt: entry.lastActiveAt,
        ...(live !== undefined ? { usage: { ...live.tokens, capturedAt: live.capturedAt } } : {}),
        record: { snapshots: entry.snapshots, errors: entry.errors },
      })
    }
    dirty.clear()
    return rows
  }

  const flush = async (): Promise<void> => {
    if (flushInFlight !== undefined) return flushInFlight
    if (status !== "active") return
    if (disposed && !disposing) return
    const rows = collect()
    if (rows.length === 0) return
    const shouldMaintain = now() - lastMaintenanceTrigger >= maintenanceIntervalMs
    if (shouldMaintain) lastMaintenanceTrigger = now()
    flushInFlight = (async () => {
      try {
        const result = await request<PersistFlushResult>({ kind: "flush", location: loc, sessions: rows, maintenance: shouldMaintain })
        flushes += 1
        flushedSessions += result.written
        lastFlushAt = now()
        writtenRawBytes += result.rawBytes
        writtenCompressedBytes += result.compressedBytes
        if (result.deletedByMaintenance > 0) void refreshTotalsQuiet()
      } catch {
        // Settled by dispose: the manager is gone, there is nothing to retry.
        if (disposed) return
        flushFailures += 1
        // Memory remains the source of truth: restore the dirty marks this
        // batch consumed so the debounced retry actually re-writes them.
        for (const row of rows) dirty.add(row.sessionID)
        schedule()
      } finally {
        flushInFlight = undefined
        // Anything dirtied during the in-flight batch (or restored by a
        // failure) goes through the debounced scheduler - flushNow flushes
        // the currently pending batch, it never chases new marks (a caller
        // draining with a late responder must not deadlock).
        if (!disposed && !disposing && dirty.size > 0) schedule()
      }
    })()
    return flushInFlight
  }

  const refreshTotalsQuiet = async (): Promise<void> => {
    try {
      workerHealth = await request<PersistHealthResult>({ kind: "health" })
    } catch {
      // Fixed code already recorded; cached totals stay stale.
    }
  }

  const health = (): PersistenceHealth => {
    const mode: PersistenceHealth["mode"] = status === "disabled" || backend === undefined ? "none" : "sqlite-worker"
    return {
      status,
      mode,
      ...(backend !== undefined ? { directory } : {}),
      ...(initInfo?.dbPath !== undefined ? { dbPath: initInfo.dbPath } : {}),
      ...(initInfo?.engine !== undefined ? { engine: initInfo.engine } : {}),
      ...(lastErrorCode !== undefined ? { lastErrorCode } : {}),
      ...(lastErrorAt !== undefined ? { lastErrorAt } : {}),
      flushes,
      flushFailures,
      flushedSessions,
      ...(lastFlushAt !== undefined ? { lastFlushAt } : {}),
      dirtySessions: dirty.size,
      hydratedSessions,
      ...(hydratedAt !== undefined ? { hydratedAt } : {}),
      retention: {
        maxAgeMs: options.budgets.maxAgeMs,
        byteBudgetBytes: options.budgets.byteBudgetBytes,
        maxSessionsPerLocation: options.budgets.maxSessionsPerLocation,
      },
      ...(workerHealth !== undefined
        ? {
            totals: {
              locations: workerHealth.locations,
              sessions: workerHealth.sessions,
              snapshots: workerHealth.snapshots,
              fileBytes: workerHealth.fileBytes,
              payloadBytes: workerHealth.payloadBytes,
              rawBytes: workerHealth.rawBytes,
              ...(workerHealth.rawBytes > 0 ? { compressionRatio: Math.round((workerHealth.rawBytes / Math.max(1, workerHealth.payloadBytes)) * 100) / 100 } : {}),
            },
          }
        : writtenCompressedBytes > 0
          ? {
              totals: {
                locations: 0,
                sessions: 0,
                snapshots: 0,
                fileBytes: 0,
                payloadBytes: writtenCompressedBytes,
                rawBytes: writtenRawBytes,
                compressionRatio: Math.round((writtenRawBytes / writtenCompressedBytes) * 100) / 100,
              },
            }
          : {}),
    }
  }

  const unavailableStats = (reason: string): GlobalStatsPayload => unavailableGlobalStats(reason, options.budgets, now())

  const init = new Promise<void>(resolve => {
    try {
      backend = options.backend?.() ?? new RealWorkerBackend(options.workerPath ?? defaultWorkerPath())
    } catch {
      status = "disabled"
      recordError("worker-spawn-failed")
      resolve()
      return
    }
    backend.onMessage(handleResponse)
    request<PersistInitResult>({ kind: "init", dbDirectory: directory, location: loc, budgets: options.budgets })
      .then(result => {
        initInfo = result
        status = "active"
        if (result.recoveredFromCorruption) recordError("db-corrupt")
        // Anything captured while the worker was booting is already marked
        // dirty; give it its debounce window now that writes are possible.
        schedule()
      })
      .catch(() => {
        status = "degraded"
      })
      .finally(() => resolve())
  })

  const persistence: Persistence = {
    location: loc,
    markDirty(sessionID) {
      if (disposed || disposing || typeof sessionID !== "string" || sessionID.length === 0) return
      // Accepted in EVERY state, pending included. The hook can fire a few
      // milliseconds after setup() returns, before the worker thread has
      // finished booting; a capture made in that window used to be dropped
      // from the write queue and only reached disk if the same session later
      // captured again with changed content. `schedule` is what keeps writes
      // from starting early: it arms nothing until persistence is active.
      dirty.add(sessionID)
      schedule()
    },
    async hydrate() {
      if (hydrated || disposed) return
      hydrated = true
      await init
      // A dispose that started meanwhile owns the worker's queue: its final
      // flush must not wait behind a full hydration read.
      if (status !== "active" || disposed || disposing) return
      try {
        const result = await request<PersistHydrateResult>({ kind: "hydrate", locationKey: loc.key })
        let applied = 0
        // Rows arrive newest-first; the store refuses entries already captured
        // live, so the load-vs-live race always resolves to the newest data.
        for (const session of result.sessions) {
          if (store.hydrateRecord(session)) applied += 1
        }
        hydratedSessions = applied
        hydratedAt = now()
      } catch {
        // Hydration failure is non-fatal: fresh captures continue; the code
        // is already recorded for diagnostics.
      }
    },
    async flushNow() {
      await init
      // Flush the currently pending batch; follow-up marks are picked up by
      // the debounced scheduler (see flush()'s finally block).
      await flush()
    },
    async globalStats(topN) {
      await init
      if (status !== "active") return unavailableStats(status === "degraded" ? (lastErrorCode ?? "query-failed") : "disabled")
      try {
        return await request<GlobalStatsPayload>({ kind: "globalStats", topN })
      } catch (failure) {
        return unavailableStats((failure as PersistFailure).code)
      }
    },
    health,
    async refreshHealth() {
      await init
      if (status === "active") await refreshTotalsQuiet()
      return health()
    },
    async dispose(timeoutMs = persistDefaults.disposeTimeoutMs) {
      if (disposed) return
      disposing = true // allow the final flush, block new work
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      // Flush the durable queue, bounded so a stuck worker can never hang
      // cleanup. Drain explicitly (one batch per iteration) until clean.
      try {
        await Promise.race([
          (async () => {
            // A reload right after startup can dispose while the worker is
            // still booting: wait for init (inside the same bound) so the
            // captures made during boot are written instead of dropped.
            if (dirty.size === 0 && flushInFlight === undefined) return
            await init
            for (let i = 0; i < 100; i += 1) {
              const failuresBefore = flushFailures
              await flush()
              if (dirty.size === 0 && flushInFlight === undefined) return
              // A failed batch restores its marks; retrying it back to back
              // until the time bound would only hammer a struggling worker.
              if (status !== "active" || flushFailures > failuresBefore) return
            }
          })(),
          new Promise<void>(resolve => {
            const guard = setTimeout(resolve, timeoutMs)
            guard.unref?.()
          }),
        ])
      } catch {
        // Fixed code already recorded.
      }
      disposed = true
      // Whatever was not written within the bound is dropped with the worker.
      dirty.clear()
      // Settle every outstanding request: a concurrent hydrate, stats or
      // health call must not wait forever on a worker that is going away.
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer)
        waiter.reject({ code: "disabled" } satisfies PersistFailure)
      }
      pending.clear()
      const backendRef = backend
      backend = undefined
      if (backendRef !== undefined) {
        try {
          await Promise.race([
            backendRef.terminate(),
            new Promise<void>(resolve => {
              const guard = setTimeout(resolve, 1_000)
              guard.unref?.()
            }),
          ])
        } catch {
          // Termination is best effort.
        }
      }
    },
  }
  return persistence
}

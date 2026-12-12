/**
 * Deterministic persistence-manager tests using a fully controllable fake
 * backend (no real worker): blocking writers, bounded queues, coalescing,
 * the load-vs-live hydration race, failure degradation, and dispose
 * behavior. Real-worker/SQLite roundtrips live in worker.test.ts.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { createPersistence, defaultStorageDirectory, locationKey } from "../../src/persist/manager.ts"
import { createSnapshotStore } from "../../src/session/store.ts"
import type { SnapshotStore } from "../../src/session/store.ts"
import { RAW_SECRET, fixtureAnalysis, fixtureAnalysisFor } from "../support/fixtures.ts"
import { FakeBackend } from "../support/fake-backend.ts"

const budgets = { maxSessionsPerLocation: 50, maxAgeMs: 30 * 24 * 60 * 60 * 1000, byteBudgetBytes: 32 * 1024 * 1024 }

function makeManager(overrides: { backend?: FakeBackend; store?: SnapshotStore; debounceMs?: number } = {}) {
  const backend = overrides.backend ?? new FakeBackend()
  const store = overrides.store ?? createSnapshotStore()
  const persistence = createPersistence(store, {
    directory: "/work/project",
    storageDirectory: "/tmp/context-doctor-test-state",
    budgets,
    debounceMs: overrides.debounceMs ?? 60_000,
    backend: () => backend,
  })
  return { backend, store, persistence }
}

test("location keys and the default state directory follow XDG conventions", () => {
  assert.equal(locationKey("/work/project"), "/work/project")
  assert.equal(locationKey("/work/project", "ws1"), "/work/project#ws1")
  assert.equal(locationKey("/work/project", ""), "/work/project")
  const dir = defaultStorageDirectory()
  assert.ok(dir.endsWith("opencode-context-doctor"), `unexpected default dir ${dir}`)
  assert.ok(!dir.includes("opencode/"), "own data must not live inside OpenCode's data directory")
})

test("markDirty is synchronous and bounded while the writer is blocked; one flush in flight", async () => {
  const { backend, store, persistence } = makeManager()
  await backend.untilActive()

  // 100 captures of 25 sessions while the worker never acks a flush.
  let syncReturn: unknown
  for (let i = 0; i < 100; i += 1) {
    const sessionID = `ses_${i % 25}`
    const result = store.record(fixtureAnalysisFor(sessionID, 1_000 + i, 10_000 + i))
    assert.equal(result.stored, true)
    syncReturn = persistence.markDirty(sessionID)
  }
  assert.equal(syncReturn, undefined, "markDirty must not return a promise (context-hook path)")
  assert.equal(persistence.health().dirtySessions, 25, "dirty set bounded by the store's session cap")
  // The 60s debounce must not have posted a write on its own.
  assert.equal(backend.requestsOf("flush").length, 0)

  const flushing = persistence.flushNow()
  const flushRequest = await backend.untilPosted("flush")
  assert.equal(flushRequest.sessions.length, 25, "one coalesced batch, one row per dirty session")

  // Captures during the in-flight flush coalesce into the NEXT batch.
  store.record(fixtureAnalysisFor("ses_extra", 2_000, 99))
  persistence.markDirty("ses_extra")

  backend.respond(flushRequest, { written: 25, rawBytes: 100, compressedBytes: 50, maintenanceRan: true, deletedByMaintenance: 0 })
  await flushing
  assert.ok(backend.requestsOf("flush").length >= 1)

  // Next flush picks up only the newly dirty session, with its LATEST state.
  const second = persistence.flushNow()
  const secondRequest = await backend.untilPosted("flush")
  assert.deepEqual(
    secondRequest.sessions.map(row => row.sessionID),
    ["ses_extra"],
  )
  assert.equal((secondRequest.sessions[0]!.record.snapshots as unknown[]).length, 1, "latest snapshot state sent")
  backend.respond(secondRequest, { written: 1, rawBytes: 4, compressedBytes: 2, maintenanceRan: false, deletedByMaintenance: 0 })
  await second

  const health = persistence.health()
  assert.equal(health.status, "active")
  assert.equal(health.flushes, 2)
  assert.equal(health.flushFailures, 0)
  assert.equal(health.dirtySessions, 0)
  assert.equal(health.flushedSessions, 26)
  await persistence.dispose()
  assert.equal(backend.terminated, true)
})

test("a failed flush restores dirty marks and retries with the latest state", async () => {
  const { backend, store, persistence } = makeManager()
  await backend.untilActive()

  store.record(fixtureAnalysisFor("ses_a", 1_000, 5))
  persistence.markDirty("ses_a")
  const first = persistence.flushNow()
  const firstRequest = await backend.untilPosted("flush")
  backend.fail(firstRequest, "busy-timeout")
  await first
  assert.equal(persistence.health().flushFailures, 1)
  assert.equal(persistence.health().lastErrorCode, "busy-timeout")
  assert.equal(persistence.health().dirtySessions, 1, "dirty marks restored after failure")

  // Newer capture wins before the retry: the retry must persist the latest.
  store.record(fixtureAnalysisFor("ses_a", 2_000, 6))
  persistence.markDirty("ses_a")
  const retry = persistence.flushNow()
  const retryRequest = await backend.untilPosted("flush")
  assert.equal(retryRequest.sessions.length, 1)
  const snapshots = retryRequest.sessions[0]!.record.snapshots as { capturedAt: number }[]
  assert.equal(snapshots.length, 2, "both snapshots persisted, latest included")
  backend.respond(retryRequest, { written: 1, rawBytes: 10, compressedBytes: 5, maintenanceRan: false, deletedByMaintenance: 0 })
  await retry
  assert.equal(persistence.health().flushes, 1)
  await persistence.dispose()
})

test("load-vs-live hydration race: live captures always win; other sessions restore", async () => {
  const { backend, store, persistence } = makeManager()
  await backend.untilActive()

  // A live capture happens BEFORE hydration completes (store created first).
  store.record(fixtureAnalysisFor("ses_live", 5_000, 42))

  const hydration = persistence.hydrate()
  // The reply arrives later, carrying an OLDER row for the live session.
  const hydrateRequest = await backend.untilPosted("hydrate")
  backend.respond(hydrateRequest, {
    sessions: [
      {
        sessionID: "ses_live",
        lastActiveAt: 1_000,
        snapshots: [fixtureAnalysisFor("ses_live", 1_000, 7)],
        errors: { count: 0 },
      },
      {
        sessionID: "ses_disk",
        lastActiveAt: 900,
        snapshots: [fixtureAnalysisFor("ses_disk", 900, 11)],
        errors: { count: 2, lastAt: 950, lastCode: "analysis-failed" },
      },
    ],
    skipped: 0,
  })
  await hydration

  assert.equal(store.get("ses_live")!.snapshots.length, 1, "live entry must not be overwritten by older disk state")
  assert.equal(store.get("ses_live")!.snapshots[0]!.totals.estimatedInputTokens, 42)
  const disk = store.get("ses_disk")
  assert.ok(disk, "unrelated disk session restored")
  assert.equal(disk!.snapshots.length, 1)
  assert.equal(disk!.errors.count, 2)
  assert.equal(disk!.errors.lastCode, "analysis-failed")
  // A re-observation identical to the hydrated newest snapshot still dedupes
  // (the signature is re-derived on hydrate, reusing existing store work).
  assert.equal(store.record(fixtureAnalysisFor("ses_disk", 900, 11)).stored, false)
  assert.equal(persistence.health().hydratedSessions, 1)
  await persistence.dispose()
})

test("hydration failure degrades explicitly and in-memory analytics continue", async () => {
  const { backend, store, persistence } = makeManager()
  await backend.untilActive()
  const hydration = persistence.hydrate()
  const hydrateRequest = await backend.untilPosted("hydrate")
  backend.fail(hydrateRequest, "db-corrupt")
  await hydration

  store.record(fixtureAnalysisFor("ses_ok", 1, 1))
  persistence.markDirty("ses_ok")
  const flushing = persistence.flushNow()
  const flushRequest = await backend.untilPosted("flush")
  assert.equal(flushRequest.sessions.length, 1, "flushes still work after hydration failure")
  backend.respond(flushRequest, { written: 1, rawBytes: 2, compressedBytes: 1, maintenanceRan: false, deletedByMaintenance: 0 })
  await flushing

  const health = persistence.health()
  assert.equal(health.status, "active")
  assert.equal(health.lastErrorCode, "db-corrupt")
  assert.equal(health.hydratedSessions, 0)
  assert.equal(store.list().length, 1)
  await persistence.dispose()
})

test("init failure degrades to a fixed code and all persistence APIs stay safe", async () => {
  const { backend, persistence, store } = makeManager()
  const settled = persistence.hydrate()
  const initRequest = backend.requestsOf("init")[0]! // posted synchronously at construction
  backend.fail(initRequest, "db-open-failed")
  await settled

  const health = persistence.health()
  assert.equal(health.status, "degraded")
  assert.equal(health.lastErrorCode, "db-open-failed")

  // markDirty must be a safe no-op; flushNow and stats resolve without throwing.
  persistence.markDirty("ses_x")
  await persistence.flushNow()
  assert.equal(backend.requestsOf("flush").length, 0, "degraded manager must not write")
  const stats = await persistence.globalStats(10)
  assert.equal(stats.available, false)
  assert.equal(stats.reason, "db-open-failed")
  assert.equal(store.list().length, 0)
  await persistence.dispose()
})

test("worker spawn failure is reported as disabled, never thrown", async () => {
  const store = createSnapshotStore()
  const persistence = createPersistence(store, {
    directory: "/work/project",
    storageDirectory: "/tmp/unused",
    budgets,
    backend: () => {
      throw new Error("no worker_threads in this runtime")
    },
  })
  await persistence.hydrate()
  const health = persistence.health()
  assert.equal(health.status, "disabled")
  assert.equal(health.mode, "none")
  assert.equal(health.lastErrorCode, "worker-spawn-failed")
  const stats = await persistence.globalStats(5)
  assert.equal(stats.available, false)
  assert.equal(stats.reason, "disabled")
  await persistence.dispose()
})

test("flush payloads never contain raw content or free-form error text", async () => {
  const { backend, store, persistence } = makeManager()
  await backend.untilActive()
  store.record(fixtureAnalysis())
  persistence.markDirty("ses_test")
  const flushing = persistence.flushNow()
  const flushRequest = await backend.untilPosted("flush")
  const serialized = JSON.stringify(flushRequest)
  assert.ok(!serialized.includes(RAW_SECRET), "raw content must never enter persistence messages")
  assert.ok(!serialized.includes("Error:"), "no error strings in persistence messages")
  backend.respond(flushRequest, { written: 1, rawBytes: 3, compressedBytes: 1, maintenanceRan: false, deletedByMaintenance: 0 })
  await flushing
  await persistence.dispose()
})

// ---------------------------------------------------------------------------
// Time-dependent behavior, with the real timers under mock control
// ---------------------------------------------------------------------------

import { mock } from "node:test"

/** Lets every pending microtask (promise continuations) run without advancing mocked time. */
const microtasks = () => new Promise<void>(resolve => setImmediate(resolve))

/** Answers the init request directly: `untilActive()` polls with setTimeout, which is mocked here. */
async function activate(backend: FakeBackend, persistence: ReturnType<typeof createPersistence>): Promise<void> {
  backend.respond(backend.requestsOf("init")[0]!, { dbPath: "/tmp/fake.db", engine: "bun:sqlite", recoveredFromCorruption: false, schemaVersion: 1 })
  await microtasks()
  await microtasks()
  assert.equal(persistence.health().status, "active")
}

const answered = { written: 1, rawBytes: 4, compressedBytes: 2, maintenanceRan: false, deletedByMaintenance: 0 }

test("debounce: many marks become ONE coalesced flush after the window, carrying each session's latest state", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const { backend, store, persistence } = makeManager({ debounceMs: 100 })
    await activate(backend, persistence)
    for (let i = 0; i < 100; i += 1) {
      const sessionID = `ses_${i % 25}`
      store.record(fixtureAnalysisFor(sessionID, 1_000 + i, 10_000 + i))
      persistence.markDirty(sessionID)
    }
    assert.equal(backend.requestsOf("flush").length, 0, "nothing is written inside the debounce window")
    mock.timers.tick(99)
    assert.equal(backend.requestsOf("flush").length, 0, "…not even one millisecond before it ends")
    mock.timers.tick(1)
    await microtasks()
    const flush = backend.requestsOf("flush")
    assert.equal(flush.length, 1, "a burst of 100 captures is one flush")
    assert.equal(flush[0]!.sessions.length, 25, "one row per dirty session")
    for (const row of flush[0]!.sessions) {
      const snapshots = row.record.snapshots as { capturedAt: number }[]
      assert.equal(snapshots.length, 4, "the session's whole retained history travels with it")
      assert.equal(snapshots.at(-1)!.capturedAt, 1_000 + 75 + Number(row.sessionID.slice(4)), "…with the latest capture last")
    }
    backend.respond(flush[0]!, { ...answered, written: 25 })
    await microtasks()
    const health = persistence.health()
    assert.deepEqual([health.flushes, health.flushFailures, health.dirtySessions, health.flushedSessions], [1, 0, 0, 25])
  } finally {
    mock.timers.reset()
  }
})

test("debounce: marks that arrive while a flush is in flight wait for it and go out in a follow-up flush", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const { backend, store, persistence } = makeManager({ debounceMs: 100 })
    await activate(backend, persistence)
    store.record(fixtureAnalysisFor("ses_first", 1_000, 1))
    persistence.markDirty("ses_first")
    mock.timers.tick(100)
    await microtasks()
    assert.equal(backend.requestsOf("flush").length, 1, "the first batch is out")

    // A capture lands while the worker has not answered yet.
    store.record(fixtureAnalysisFor("ses_second", 2_000, 2))
    persistence.markDirty("ses_second")
    mock.timers.tick(5_000)
    assert.equal(backend.requestsOf("flush").length, 1, "never two batches in flight: the writer stays strictly serial")
    assert.equal(persistence.health().dirtySessions, 1)

    backend.respond(backend.requestsOf("flush")[0]!, answered)
    await microtasks()
    mock.timers.tick(99)
    assert.equal(backend.requestsOf("flush").length, 1, "the follow-up gets its own full debounce window")
    mock.timers.tick(1)
    await microtasks()
    const followUp = backend.requestsOf("flush")[1]!
    assert.deepEqual(followUp.sessions.map(row => row.sessionID), ["ses_second"], "…and carries only what was dirtied since")
    backend.respond(followUp, answered)
    await microtasks()
    assert.equal(persistence.health().dirtySessions, 0)
  } finally {
    mock.timers.reset()
  }
})

test("debounce: a failed flush restores its marks and retries after another window with the newest state", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const { backend, store, persistence } = makeManager({ debounceMs: 100 })
    await activate(backend, persistence)
    store.record(fixtureAnalysisFor("ses_a", 1_000, 1))
    persistence.markDirty("ses_a")
    mock.timers.tick(100)
    await microtasks()
    const first = backend.requestsOf("flush")[0]!
    backend.fail(first, "busy-timeout")
    await microtasks()
    assert.deepEqual([persistence.health().flushFailures, persistence.health().lastErrorCode, persistence.health().dirtySessions], [1, "busy-timeout", 1], "memory stays the source of truth")

    // A newer capture arrives before the retry.
    store.record(fixtureAnalysisFor("ses_a", 2_000, 2))
    persistence.markDirty("ses_a")
    mock.timers.tick(100)
    await microtasks()
    const retry = backend.requestsOf("flush")[1]!
    assert.deepEqual(retry.sessions.map(row => row.sessionID), ["ses_a"])
    assert.equal((retry.sessions[0]!.record.snapshots as unknown[]).length, 2, "the retry persists the latest state, not the failed batch's")
    backend.respond(retry, answered)
    await microtasks()
    assert.deepEqual([persistence.health().flushes, persistence.health().dirtySessions], [1, 0])
  } finally {
    mock.timers.reset()
  }
})

test("every request times out with the fixed 'timeout' code and never hangs the caller", async () => {
  // The real constants: init 10 s, hydrate 15 s, flush 10 s, stats 5 s, health 2 s.
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const backend = new FakeBackend()
    const { persistence } = makeManager({ backend })
    assert.equal(backend.requestsOf("init").length, 1, "init is posted synchronously at construction")

    // init never answered
    let degraded = false
    const hydration = persistence.hydrate().then(() => void (degraded = true))
    mock.timers.tick(10_000)
    await microtasks()
    await hydration
    assert.ok(degraded, "hydrate() resolves once init has timed out")
    assert.deepEqual([persistence.health().status, persistence.health().lastErrorCode], ["degraded", "timeout"])
    assert.equal(backend.requestsOf("hydrate").length, 0, "no hydrate is sent to a manager that is not active")
    const stats = await persistence.globalStats(10)
    assert.deepEqual([stats.available, stats.reason], [false, "timeout"], "an unanswerable query reports its fixed code")
    mock.timers.reset()

    // Each active-state request against a worker that never answers.
    type Persistence = ReturnType<typeof createPersistence>
    for (const [label, run, timeoutMs] of [
      ["flush", async (p: Persistence) => p.flushNow(), 10_000],
      ["health", async (p: Persistence) => p.refreshHealth(), 2_000],
      ["stats", async (p: Persistence) => p.globalStats(10), 5_000],
      ["hydrate", async (p: Persistence) => p.hydrate(), 15_000],
    ] as const) {
      mock.timers.enable({ apis: ["setTimeout"] })
      const silent = new FakeBackend()
      const made = makeManager({ backend: silent })
      await activate(silent, made.persistence)
      made.store.record(fixtureAnalysisFor("ses_t", 1, 1))
      made.persistence.markDirty("ses_t")
      let settled = false
      const pending = run(made.persistence).then(() => void (settled = true))
      await microtasks()
      mock.timers.tick(timeoutMs - 1)
      await microtasks()
      assert.equal(settled, false, `${label}: still pending one millisecond before its timeout`)
      mock.timers.tick(1)
      await microtasks()
      await microtasks()
      assert.ok(settled, `${label}: resolves at its timeout instead of hanging the caller`)
      assert.equal(made.persistence.health().lastErrorCode, "timeout", label)
      assert.equal(made.persistence.health().status, "active", `${label}: a timeout does not take persistence down`)
      await pending
      mock.timers.reset()
    }
  } finally {
    mock.timers.reset()
  }
})

test("a timed-out flush restores its dirty marks, and a timed-out health query keeps the last known totals", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const { backend, store, persistence } = makeManager()
    await activate(backend, persistence)
    store.record(fixtureAnalysisFor("ses_a", 1_000, 5))
    persistence.markDirty("ses_a")
    const flushing = persistence.flushNow()
    await microtasks()
    mock.timers.tick(10_000)
    await microtasks()
    await flushing
    assert.deepEqual([persistence.health().flushFailures, persistence.health().dirtySessions, persistence.health().lastErrorCode], [1, 1, "timeout"], "the batch is re-queued for the debounced retry")
    assert.equal(store.list().length, 1, "in-memory analytics are untouched by a lost flush")
  } finally {
    mock.timers.reset()
  }
})

test("dispose is bounded: a worker that never answers cannot hang cleanup, and is terminated", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const { backend, store, persistence } = makeManager()
    await activate(backend, persistence)
    store.record(fixtureAnalysisFor("ses_a", 1_000, 5))
    persistence.markDirty("ses_a")
    let disposed = false
    const disposing = persistence.dispose(300).then(() => void (disposed = true))
    await microtasks()
    mock.timers.tick(299)
    await microtasks()
    assert.equal(disposed, false, "dispose waits up to its timeout for the flush")
    mock.timers.tick(1)
    await microtasks()
    await microtasks()
    assert.ok(disposed, "…and no longer")
    assert.equal(backend.terminated, true, "the worker is terminated regardless")
    assert.equal(persistence.health().dirtySessions, 0, "a disposed manager holds no pending work")
    await disposing
  } finally {
    mock.timers.reset()
  }
})

test("regression: a capture made while the worker is still booting is not lost - it is flushed once persistence is active", async () => {
  // Found by test/plugin-contract.test.ts, intermittently: the hook can fire a
  // few milliseconds after setup() returns, before the worker thread has
  // answered init. markDirty used to ignore marks while `pending`, so such a
  // capture never reached disk unless the session later captured again with
  // changed content (identical re-observations do not re-mark).
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const { backend, store, persistence } = makeManager({ debounceMs: 100 })
    assert.equal(persistence.health().status, "pending", "the worker has not booted yet")
    store.record(fixtureAnalysisFor("ses_early", 1_000, 5))
    persistence.markDirty("ses_early")
    // A short while, still inside init's own 10 s timeout: the worker is simply slow to boot.
    mock.timers.tick(500)
    assert.equal(persistence.health().status, "pending")
    assert.equal(backend.requestsOf("flush").length, 0, "nothing can be written before the worker is up")
    assert.equal(persistence.health().dirtySessions, 1, "…but the mark is remembered")

    await activate(backend, persistence)
    mock.timers.tick(99)
    assert.equal(backend.requestsOf("flush").length, 0, "the write waits for its full debounce window")
    mock.timers.tick(1)
    await microtasks()
    assert.deepEqual(backend.requestsOf("flush").map(request => request.sessions.map(row => row.sessionID)), [["ses_early"]], "…then goes out in the first flush")
    backend.respond(backend.requestsOf("flush")[0]!, answered)
    await microtasks()
    assert.equal(persistence.health().dirtySessions, 0)
  } finally {
    mock.timers.reset()
  }
})

test("regression: dispose settles outstanding requests instead of leaving callers waiting forever", async () => {
  const { backend, persistence } = makeManager()
  await backend.untilActive()
  let settled: unknown = "pending"
  const stats = persistence.globalStats(5).then(result => void (settled = result))
  await backend.untilPosted("globalStats")
  await persistence.dispose(50)
  await stats
  assert.notEqual(settled, "pending")
  assert.equal((settled as { available: boolean }).available, false, "an explicit unavailable answer")
  assert.equal((settled as { reason?: string }).reason, "disabled")
})

test("regression: a failed flush during dispose is not retried back to back until the time bound", async () => {
  const { backend, store, persistence } = makeManager()
  await backend.untilActive()
  store.record(fixtureAnalysisFor("ses_fail_dispose", 1_000, 5))
  persistence.markDirty("ses_fail_dispose")
  const disposing = persistence.dispose(2_000)
  const flush = await backend.untilPosted("flush")
  backend.fail(flush, "busy-timeout")
  await disposing
  assert.equal(backend.requestsOf("flush").length, 1, "one attempt, then give up")
  assert.equal(backend.terminated, true)
})

test("dispose with nothing queued does not wait for a worker that is still booting", async () => {
  const { backend, persistence } = makeManager()
  // init is never answered
  await persistence.dispose(2_000)
  assert.equal(backend.terminated, true)
  assert.equal(backend.requestsOf("flush").length, 0)
})

test("a hydrate that resumes after dispose started posts nothing ahead of the final flush", async () => {
  const { backend, store, persistence } = makeManager()
  const hydrating = persistence.hydrate()
  store.record(fixtureAnalysisFor("ses_race_h", 1_000, 5))
  persistence.markDirty("ses_race_h")
  const disposing = persistence.dispose(2_000)
  const flushPosted = backend.untilPosted("flush")
  await backend.untilActive()
  const flush = await flushPosted
  backend.respond(flush, { written: 1, rawBytes: 10, compressedBytes: 5, maintenanceRan: true, deletedByMaintenance: 0 })
  await Promise.all([hydrating, disposing])
  assert.equal(backend.requestsOf("hydrate").length, 0, "no hydration read once dispose began")
})

test("regression: dispose during worker boot waits for init and flushes the captures made meanwhile", async () => {
  const { backend, store, persistence } = makeManager()
  store.record(fixtureAnalysisFor("ses_boot_dispose", 1_000, 42))
  persistence.markDirty("ses_boot_dispose")
  assert.equal(persistence.health().status, "pending")

  const disposing = persistence.dispose(2_000)
  const flushPosted = backend.untilPosted("flush")
  // The worker answers init only after dispose has started draining (a real
  // worker takes milliseconds to boot).
  await new Promise(resolve => setTimeout(resolve, 20))
  await backend.untilActive()
  const flush = await flushPosted
  assert.deepEqual(flush.sessions.map(row => row.sessionID), ["ses_boot_dispose"], "the boot-time capture is written on dispose")
  backend.respond(flush, { written: 1, rawBytes: 10, compressedBytes: 5, maintenanceRan: true, deletedByMaintenance: 0 })
  await disposing
  assert.equal(backend.terminated, true)
})

test("marks made before a FAILED init are kept in memory but never written", async () => {
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const backend = new FakeBackend()
    const { store, persistence } = makeManager({ backend })
    store.record(fixtureAnalysisFor("ses_x", 1_000, 5))
    persistence.markDirty("ses_x")
    backend.fail(backend.requestsOf("init")[0]!, "db-open-failed")
    await microtasks()
    assert.equal(persistence.health().status, "degraded")
    mock.timers.tick(60_000)
    await microtasks()
    assert.equal(backend.requestsOf("flush").length, 0, "a degraded manager never writes")
    persistence.markDirty("ses_y")
    await persistence.flushNow()
    assert.equal(backend.requestsOf("flush").length, 0, "not even on an explicit request")
    assert.equal(persistence.health().dirtySessions, 2, "the pending work stays visible in diagnostics, bounded by the session cap")
    assert.equal(store.list().length, 1, "in-memory analytics are unaffected")
  } finally {
    mock.timers.reset()
  }
})

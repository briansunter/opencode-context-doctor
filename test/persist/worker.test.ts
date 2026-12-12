/**
 * Real persistence-worker integration tests (Bun runtime: real worker
 * thread, real bun:sqlite, real gzip). Covers restart roundtrip,
 * per-location isolation, snapshot-limit retention, reload writer
 * ownership, corruption recovery, unwritable-state degradation, on-disk
 * privacy, retention budgets, and aggregate anti-double-counting.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { chmodSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createPersistence } from "../../src/persist/manager.ts"
import { createSnapshotStore } from "../../src/session/store.ts"
import type { SnapshotStore } from "../../src/session/store.ts"
import { fixtureAnalysis, fixtureAnalysisFor, RAW_SECRET } from "../support/fixtures.ts"
import { removeDirectory, tempDirectory, waitForActive } from "../support/tmp.ts"
import type { GlobalStatsPayload } from "../../src/types.ts"

const budgets = { maxSessionsPerLocation: 50, maxAgeMs: 30 * 24 * 60 * 60 * 1000, byteBudgetBytes: 32 * 1024 * 1024 }

interface Harness {
  store: SnapshotStore
  persistence: ReturnType<typeof createPersistence>
  directory: string
}

function managerFor(stateDirectory: string, options: { directory?: string; workspaceID?: string; store?: SnapshotStore; budgets?: typeof budgets; now?: () => number } = {}): Harness {
  const store = options.store ?? createSnapshotStore(options.now !== undefined ? { now: options.now } : {})
  const persistence = createPersistence(store, {
    directory: options.directory ?? "/work/project",
    ...(options.workspaceID !== undefined ? { workspaceID: options.workspaceID } : {}),
    storageDirectory: stateDirectory,
    budgets: options.budgets ?? budgets,
    debounceMs: 60_000,
  })
  return { store, persistence, directory: options.directory ?? "/work/project" }
}

const clean = (harness: Harness) => harness.persistence.dispose()

test("restart roundtrip: snapshots, errors, and usage survive worker recreation (reload)", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const first = managerFor(state)

  await waitForActive(first.persistence)
  await first.persistence.hydrate()
  first.store.record(fixtureAnalysisFor("ses_round", 1_000, 100))
  first.store.record(fixtureAnalysisFor("ses_round", 2_000, 150))
  first.store.recordError("ses_round", "analysis-failed")
  // Apply a cumulative usage event like handleEvent does (replace-not-sum).
  const entry = first.store.get("ses_round")!
  entry.usage = {
    ...entry.usage,
    live: { tokens: { input: 4_000, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, capturedAt: 2_500, source: "session.usage.updated", ephemeral: true },
  }
  first.persistence.markDirty("ses_round")
  await first.persistence.flushNow()
  await clean(first)

  // "Restart": a fresh store + worker on the same state directory.
  const second = managerFor(state)
  await waitForActive(second.persistence)
  await second.persistence.hydrate()
  const restored = second.store.get("ses_round")
  assert.ok(restored, "session must survive the restart")
  assert.equal(restored!.snapshots.length, 2)
  assert.equal(restored!.snapshots[1]!.totals.estimatedInputTokens, 150)
  assert.equal(restored!.errors.count, 1)
  assert.equal(restored!.errors.lastCode, "analysis-failed")
  assert.equal(second.persistence.health().hydratedSessions, 1)

  // The persisted usage columns answer the global aggregate (metadata only).
  const stats = await second.persistence.globalStats(10)
  assert.equal(stats.available, true)
  assert.equal(stats.usage?.sessionsWithUsage, 1)
  assert.equal(stats.usage?.tokens.input, 4_000, "cumulative usage persisted once, latest value")
  await clean(second)
  removeDirectory(state)
})

test("per-location isolation: each location hydrates only its own rows", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const one = managerFor(state, { directory: "/work/one" })
  const two = managerFor(state, { directory: "/work/two" })
  await waitForActive(one.persistence)
  await waitForActive(two.persistence)
  await one.persistence.hydrate()
  await two.persistence.hydrate()

  one.store.record(fixtureAnalysisFor("ses_one", 1_000, 10))
  two.store.record(fixtureAnalysisFor("ses_two", 1_000, 20))
  one.persistence.markDirty("ses_one")
  two.persistence.markDirty("ses_two")
  await one.persistence.flushNow()
  await two.persistence.flushNow()

  const hydratedOne = managerFor(state, { directory: "/work/one" })
  const hydratedTwo = managerFor(state, { directory: "/work/two" })
  await waitForActive(hydratedOne.persistence)
  await waitForActive(hydratedTwo.persistence)
  await hydratedOne.persistence.hydrate()
  await hydratedTwo.persistence.hydrate()
  assert.ok(hydratedOne.store.get("ses_one"))
  assert.equal(hydratedOne.store.get("ses_two"), undefined, "other location's sessions must not leak")
  assert.ok(hydratedTwo.store.get("ses_two"))
  assert.equal(hydratedTwo.store.get("ses_one"), undefined)

  // The global aggregate intentionally spans locations (dedicated endpoint).
  const stats = await hydratedOne.persistence.globalStats(10)
  assert.equal(stats.available, true)
  assert.equal(stats.totals.locations, 2)
  assert.equal(stats.totals.sessions, 2)
  assert.equal(stats.locations.length, 2)
  await Promise.all([clean(one), clean(two), clean(hydratedOne), clean(hydratedTwo)])
  removeDirectory(state)
})

test("workspace discriminator keys a location independently from its directory", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const plain = managerFor(state, { directory: "/work/project" })
  const spaced = managerFor(state, { directory: "/work/project", workspaceID: "ws1" })
  await waitForActive(plain.persistence)
  await waitForActive(spaced.persistence)
  await plain.persistence.hydrate()
  await spaced.persistence.hydrate()

  plain.store.record(fixtureAnalysisFor("ses_plain", 1_000, 5))
  spaced.store.record(fixtureAnalysisFor("ses_spaced", 1_000, 6))
  plain.persistence.markDirty("ses_plain")
  spaced.persistence.markDirty("ses_spaced")
  await plain.persistence.flushNow()
  await spaced.persistence.flushNow()

  const hydratedPlain = managerFor(state, { directory: "/work/project" })
  await waitForActive(hydratedPlain.persistence)
  await hydratedPlain.persistence.hydrate()
  assert.ok(hydratedPlain.store.get("ses_plain"))
  assert.equal(hydratedPlain.store.get("ses_spaced"), undefined, "workspace-scoped instance keeps its own rows")
  await Promise.all([clean(plain), clean(spaced), clean(hydratedPlain)])
  removeDirectory(state)
})

test("limits=1: only the newest snapshot is persisted and restored", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const writer = managerFor(state, { store: createSnapshotStore({ maxSnapshotsPerSession: 1 }) })
  await waitForActive(writer.persistence)
  await writer.persistence.hydrate()
  writer.store.record(fixtureAnalysisFor("ses_lim", 1_000, 100))
  writer.store.record(fixtureAnalysisFor("ses_lim", 2_000, 200))
  writer.persistence.markDirty("ses_lim")
  await writer.persistence.flushNow()
  await clean(writer)

  const reader = managerFor(state, { store: createSnapshotStore({ maxSnapshotsPerSession: 1 }) })
  await waitForActive(reader.persistence)
  await reader.persistence.hydrate()
  const restored = reader.store.get("ses_lim")
  assert.equal(restored!.snapshots.length, 1)
  assert.equal(restored!.snapshots[0]!.totals.estimatedInputTokens, 200)
  assert.equal(restored!.snapshots[0]!.capturedAt, 2_000)
  await clean(reader)
  removeDirectory(state)
})

test("reload writer ownership: a stale flush from an old instance cannot clobber newer rows", async () => {
  const state = tempDirectory("context-doctor-persist-")
  // Clocks are anchored to the real present (a frozen past clock would make
  // the age sweep - correctly - treat the rows as ancient); only their
  // RELATIVE order matters for the writer-ownership guard.
  const T = Date.now()
  // Old instance's store clock stops at T; the replacement runs at T+1000.
  const old = managerFor(state, { directory: "/work/project", store: createSnapshotStore({ now: () => T }) })
  await waitForActive(old.persistence)
  await old.persistence.hydrate()
  old.store.record(fixtureAnalysisFor("ses_race", T, 111))
  old.persistence.markDirty("ses_race")
  await old.persistence.flushNow()

  const fresh = managerFor(state, { directory: "/work/project", store: createSnapshotStore({ now: () => T + 1000 }) })
  await waitForActive(fresh.persistence)
  await fresh.persistence.hydrate()
  assert.equal(fresh.store.get("ses_race")!.snapshots.length, 1, "new instance hydrated the old row")
  fresh.store.record(fixtureAnalysisFor("ses_race", T + 1000, 222))
  fresh.persistence.markDirty("ses_race")
  await fresh.persistence.flushNow()

  // The old instance flushes again AFTER the replacement wrote newer data.
  old.store.record(fixtureAnalysisFor("ses_race", T, 111 + 1)) // still clocked at T
  old.persistence.markDirty("ses_race")
  await old.persistence.flushNow()

  const verifier = managerFor(state, { directory: "/work/project" })
  await waitForActive(verifier.persistence)
  await verifier.persistence.hydrate()
  const row = verifier.store.get("ses_race")!
  assert.equal(row.snapshots.at(-1)!.totals.estimatedInputTokens, 222, "newer instance's data must win")
  assert.ok(row.lastActiveAt >= T + 1000)
  await Promise.all([clean(old), clean(fresh), clean(verifier)])
  removeDirectory(state)
})

test("corrupt database is moved aside and persistence recovers on a fresh one", async () => {
  const state = tempDirectory("context-doctor-persist-")
  mkdirSync(state, { recursive: true })
  const dbPath = path.join(state, "context-doctor.db")
  writeFileSync(dbPath, Buffer.from("this is definitely not a sqlite database file"))

  const manager = managerFor(state)
  await waitForActive(manager.persistence)
  await manager.persistence.hydrate()
  const health = manager.persistence.health()
  assert.equal(health.status, "active")
  assert.equal(health.lastErrorCode, "db-corrupt")
  const after = readdirSafe(state)
  assert.ok(after.some(name => name.startsWith("context-doctor.db.corrupt-")), "corrupt file moved aside, own files only")

  // Writes work on the recovered database.
  manager.store.record(fixtureAnalysisFor("ses_recover", 1_000, 9))
  manager.persistence.markDirty("ses_recover")
  await manager.persistence.flushNow()
  const stats = await manager.persistence.globalStats(5)
  assert.equal(stats.totals.sessions, 1)
  await clean(manager)
  removeDirectory(state)
})

test("corrupt database recovery leaves none of the corrupt database's sidecars beside the fresh one", async () => {
  const state = tempDirectory("context-doctor-persist-")
  mkdirSync(state, { recursive: true })
  const dbPath = path.join(state, "context-doctor.db")
  writeFileSync(dbPath, Buffer.from("this is definitely not a sqlite database file"))
  writeFileSync(`${dbPath}-wal`, Buffer.from("stale write-ahead log of the corrupt database"))
  writeFileSync(`${dbPath}-shm`, Buffer.from("stale shared memory of the corrupt database"))

  const manager = managerFor(state)
  await waitForActive(manager.persistence)
  const after = readdirSafe(state)
  const aside = after.find(name => /^context-doctor\.db\.corrupt-\d+$/.test(name))
  assert.ok(aside, "corrupt database moved aside")
  // Depending on the SQLite build, closing the failed connection may already
  // have removed the sidecars (Linux CI) or left them for recovery to move
  // (macOS). Either way, none of the corrupt database's sidecar bytes may sit
  // beside the fresh database.
  for (const suffix of ["-wal", "-shm"]) {
    const live = path.join(state, `context-doctor.db${suffix}`)
    assert.ok(!safeRead(live).toString("latin1").includes("of the corrupt database"), `no stale ${suffix} beside the fresh database`)
  }

  manager.store.record(fixtureAnalysisFor("ses_sidecar", Date.now(), 9))
  manager.persistence.markDirty("ses_sidecar")
  await manager.persistence.flushNow()
  const stats = await manager.persistence.globalStats(5)
  assert.equal(stats.totals.sessions, 1, "the fresh database works")
  await clean(manager)
  removeDirectory(state)
})

test("retention: one location's session cap never deletes another location's row with the same session id", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const T = Date.now()
  const other = managerFor(state, { directory: "/work/other", store: createSnapshotStore({ now: () => T }) })
  await waitForActive(other.persistence)
  await other.persistence.hydrate()
  other.store.record(fixtureAnalysisFor("ses_shared", T, 7))
  other.persistence.markDirty("ses_shared")
  await other.persistence.flushNow()

  // The capped location holds the same session id (a moved session) plus a
  // newer one; its cap of 1 must trim only its own older row.
  let clock = T + 10
  const capped = managerFor(state, {
    directory: "/work/capped",
    budgets: { ...budgets, maxSessionsPerLocation: 1 },
    store: createSnapshotStore({ now: () => clock }),
  })
  await waitForActive(capped.persistence)
  await capped.persistence.hydrate()
  capped.store.record(fixtureAnalysisFor("ses_shared", T + 10, 8))
  clock = T + 20
  capped.store.record(fixtureAnalysisFor("ses_newer", T + 20, 9))
  capped.persistence.markDirty("ses_shared")
  capped.persistence.markDirty("ses_newer")
  await capped.persistence.flushNow() // first flush runs maintenance

  const stats = await capped.persistence.globalStats(10)
  assert.equal(stats.totals.sessions, 2, "capped keeps ses_newer; other keeps ses_shared")
  const verifier = managerFor(state, { directory: "/work/other" })
  await waitForActive(verifier.persistence)
  await verifier.persistence.hydrate()
  assert.ok(verifier.store.get("ses_shared"), "the other location's row survives the capped location's maintenance")
  await Promise.all([clean(other), clean(capped), clean(verifier)])
  removeDirectory(state)
})

test("the incremental vacuum's once-a-day bound survives a worker restart", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const readVacuumAt = async () => {
    const { Database } = (await import("bun:sqlite")) as unknown as { Database: new (path: string, options?: { readonly?: boolean }) => { query(sql: string): { get(...params: unknown[]): unknown }; close(): void } }
    const db = new Database(path.join(state, "context-doctor.db"), { readonly: true })
    try {
      return (db.query("SELECT value FROM meta WHERE key = ?").get("last_vacuum_at") as { value?: string } | null)?.value
    } finally {
      db.close()
    }
  }
  const T = Date.now()
  let first: string | undefined
  for (const [index, sessionID] of ["ses_vac_1", "ses_vac_2"].entries()) {
    // Each instance is a fresh worker whose first flush runs maintenance.
    const manager = managerFor(state)
    await waitForActive(manager.persistence)
    await manager.persistence.hydrate()
    manager.store.record(fixtureAnalysisFor(sessionID, T + index, 5))
    manager.persistence.markDirty(sessionID)
    await manager.persistence.flushNow()
    await clean(manager)
    if (index === 0) {
      first = await readVacuumAt()
      assert.ok(first !== undefined && Number(first) >= T, "the first maintenance pass records its vacuum")
    }
  }
  assert.equal(await readVacuumAt(), first, "a restarted worker does not vacuum again within a day")
  removeDirectory(state)
})

test("a stale, malformed or future recorded vacuum does not suppress the next one", async () => {
  type Db = { query(sql: string): { get(...params: unknown[]): unknown; run(...params: unknown[]): unknown }; close(): void }
  const { Database } = (await import("bun:sqlite")) as unknown as { Database: new (path: string) => Db }
  const DAY = 24 * 60 * 60 * 1000
  for (const recorded of [String(Date.now() - 2 * DAY), "not-a-number", String(Date.now() + 365 * DAY)]) {
    const state = tempDirectory("context-doctor-persist-")
    const seed = managerFor(state)
    await waitForActive(seed.persistence)
    await clean(seed)
    const db = new Database(path.join(state, "context-doctor.db"))
    db.query("INSERT INTO meta (key, value) VALUES ('last_vacuum_at', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(recorded)
    db.close()

    const T = Date.now()
    const manager = managerFor(state)
    await waitForActive(manager.persistence)
    await manager.persistence.hydrate()
    manager.store.record(fixtureAnalysisFor("ses_vac", T, 5))
    manager.persistence.markDirty("ses_vac")
    await manager.persistence.flushNow()
    await clean(manager)
    const check = new Database(path.join(state, "context-doctor.db"))
    const value = (check.query("SELECT value FROM meta WHERE key = 'last_vacuum_at'").get() as { value: string }).value
    check.close()
    assert.ok(Number(value) >= T && Number(value) <= Date.now(), `recorded ${recorded}: vacuum ran again and recorded now (got ${value})`)
    removeDirectory(state)
  }
})

test("unwritable state directory degrades explicitly; nothing is ever thrown", async () => {
  const blocked = path.join(tmpdir(), `context-doctor-blocked-${Date.now()}`)
  const state = tempDirectory("context-doctor-persist-")
  mkdirSync(blocked, { recursive: true })
  chmodSync(blocked, 0o000)
  try {
    const manager = managerFor(path.join(blocked, "state"))
    for (let i = 0; i < 100; i += 1) {
      if (manager.persistence.health().status !== "pending") break
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const health = manager.persistence.health()
    assert.equal(health.status, "degraded")
    assert.ok(health.lastErrorCode !== undefined, "fixed error code recorded")
    manager.store.record(fixtureAnalysisFor("ses_offline", 1, 1))
    manager.persistence.markDirty("ses_offline")
    await manager.persistence.flushNow() // no-op, resolves
    assert.equal(manager.store.list().length, 1, "in-memory analytics continue")
    await clean(manager)
  } finally {
    chmodSync(blocked, 0o700)
    removeDirectory(blocked)
    removeDirectory(state)
  }
})

test("on-disk privacy: database bytes contain no raw content; permissions are restrictive", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const manager = managerFor(state)
  await waitForActive(manager.persistence)
  await manager.persistence.hydrate()
  manager.store.record(fixtureAnalysis()) // fixture carries RAW_SECRET in its source event
  manager.persistence.markDirty("ses_test")
  await manager.persistence.flushNow()
  await clean(manager)

  const dbPath = path.join(state, "context-doctor.db")
  const contents = Buffer.concat([readFileSync(dbPath), safeRead(`${dbPath}-wal`)])
  assert.ok(!contents.toString("latin1").includes(RAW_SECRET), "raw content must never reach disk")
  const mode = statSync(dbPath).mode & 0o777
  assert.equal(mode, 0o600, "database file must be owner-only")
  assert.equal(statSync(state).mode & 0o777, 0o700, "state directory must be owner-only")
  removeDirectory(state)
})

test("retention: the global byte budget evicts oldest rows via batched maintenance", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const tightBudgets = { maxSessionsPerLocation: 50, maxAgeMs: 30 * 24 * 60 * 60 * 1000, byteBudgetBytes: 4_096 }
  const writer = managerFor(state, { budgets: tightBudgets })
  await waitForActive(writer.persistence)
  await writer.persistence.hydrate()
  for (let i = 0; i < 12; i += 1) {
    writer.store.record(fixtureAnalysisFor(`ses_budget_${i}`, 1_000 + i, 1_000 + i))
    writer.persistence.markDirty(`ses_budget_${i}`)
  }
  await writer.persistence.flushNow() // first flush runs maintenance
  const stats = await writer.persistence.globalStats(50)
  assert.ok(stats.totals.payloadBytes <= tightBudgets.byteBudgetBytes, `payload bytes ${stats.totals.payloadBytes} must respect the budget`)
  assert.ok(stats.totals.sessions < 12, "oldest rows evicted to fit the budget")
  assert.ok(stats.totals.sessions >= 1, "newest rows retained")
  await clean(writer)
  removeDirectory(state)
})

test("aggregate never double-counts: one session, many snapshots and replaced usage", async () => {
  const state = tempDirectory("context-doctor-persist-")
  const manager = managerFor(state)
  await waitForActive(manager.persistence)
  await manager.persistence.hydrate()

  for (let i = 1; i <= 3; i += 1) {
    manager.store.record(fixtureAnalysisFor("ses_once", 1_000 * i, 10_000 * i))
    manager.persistence.markDirty("ses_once")
  }
  // Two cumulative usage events: the later one must REPLACE the earlier.
  const entry = manager.store.get("ses_once")!
  entry.usage = {
    ...entry.usage,
    live: { tokens: { input: 100, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, capturedAt: 4_000, source: "session.usage.updated", ephemeral: true },
  }
  entry.usage = {
    auxiliary: entry.usage.auxiliary,
    live: { tokens: { input: 500, output: 2, reasoning: 0, cacheRead: 10, cacheWrite: 0 }, capturedAt: 5_000, source: "session.usage.updated", ephemeral: true },
  }
  manager.persistence.markDirty("ses_once")
  await manager.persistence.flushNow()

  const stats: GlobalStatsPayload = await manager.persistence.globalStats(10)
  assert.equal(stats.totals.sessions, 1)
  assert.equal(stats.totals.snapshots, 3, "snapshot history retained")
  assert.equal(stats.context.sessionsWithSnapshots, 1, "one session, counted once")
  assert.equal(stats.context.avgLatestEstimatedInputTokens, 30_000, "avg uses the session's LATEST context, not the sum (60k would be double-counting)")
  assert.equal(stats.context.peakEstimatedInputTokens, 30_000)
  assert.equal(stats.usage?.tokens.input, 500, "usage totals use the latest cumulative value (replace, not sum)")
  assert.equal(stats.usage?.tokens.cacheRead, 10)
  // Tools aggregate the latest retained snapshot only.
  const read = stats.tools?.schema.find(tool => tool.id === "read")
  assert.ok(read)
  assert.equal(read!.sessions, 1, "a tool in one session counts once regardless of snapshot count")
  await clean(manager)
  removeDirectory(state)
})

function readdirSafe(directory: string): string[] {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

function safeRead(file: string): Buffer {
  try {
    return readFileSync(file)
  } catch {
    return Buffer.alloc(0)
  }
}

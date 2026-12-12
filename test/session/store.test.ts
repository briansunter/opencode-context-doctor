import test from "node:test"
import assert from "node:assert/strict"
import { analysisSignature, createSnapshotStore, stableStringify } from "../../src/session/store.ts"
import { fixtureAnalysis } from "../support/fixtures.ts"

function analysisWith(overrides: { tokens?: number; sessionID?: string; at: number }) {
  const base = fixtureAnalysis()
  return {
    ...base,
    sessionID: overrides.sessionID ?? base.sessionID,
    capturedAt: overrides.at,
    totals: { ...base.totals, estimatedInputTokens: overrides.tokens ?? base.totals.estimatedInputTokens },
  }
}

test("record stores snapshots and dedupes unchanged re-observations", () => {
  const store = createSnapshotStore({ now: () => 1_000 })
  assert.deepEqual(store.record(analysisWith({ at: 1_000 })), { stored: true })
  // Identical content at a new timestamp is an unchanged re-observation.
  assert.deepEqual(store.record(analysisWith({ at: 2_000 })), { stored: false, reason: "unchanged" })
  // Changed content stores again.
  assert.deepEqual(store.record(analysisWith({ tokens: 5_000, at: 3_000 })), { stored: true })
  assert.equal(store.get("ses_test")?.snapshots.length, 2)
})

test("snapshot history is bounded, keeping the newest", () => {
  const store = createSnapshotStore({ maxSnapshotsPerSession: 3, now: () => 0 })
  for (let i = 1; i <= 6; i++) {
    store.record(analysisWith({ tokens: i * 1_000, at: i }))
  }
  const entry = store.get("ses_test")
  assert.equal(entry?.snapshots.length, 3)
  assert.deepEqual(entry?.snapshots.map(s => s.totals.estimatedInputTokens % 10_000), [4_000, 5_000, 6_000])
})

test("session capacity evicts least-recently-active sessions", () => {
  const store = createSnapshotStore({ maxSessions: 2, now: () => 0 })
  store.record(analysisWith({ sessionID: "ses_a", tokens: 1, at: 1 }))
  store.record(analysisWith({ sessionID: "ses_b", tokens: 2, at: 2 }))
  store.record(analysisWith({ sessionID: "ses_a", tokens: 3, at: 3 })) // touch a
  store.record(analysisWith({ sessionID: "ses_c", tokens: 4, at: 4 })) // evicts b
  assert.equal(store.get("ses_b"), undefined)
  assert.ok(store.get("ses_a"))
  assert.ok(store.get("ses_c"))
  assert.equal(store.list().length, 2)
})

test("idle sessions are swept on the next write", () => {
  let clock = 0
  const store = createSnapshotStore({ sessionIdleMs: 1_000, now: () => clock })
  store.record(analysisWith({ sessionID: "ses_old", tokens: 1, at: 0 }))
  clock = 5_000
  store.record(analysisWith({ sessionID: "ses_new", tokens: 2, at: 5_000 }))
  assert.equal(store.get("ses_old"), undefined)
  assert.ok(store.get("ses_new"))
})

test("recordError persists first-capture failures even with no prior snapshot", () => {
  const store = createSnapshotStore({ now: () => 0 })
  // First invocation throws before any snapshot exists: the error must not vanish.
  store.recordError("ses_ghost", "analysis-failed")
  const entry = store.get("ses_ghost")
  assert.equal(entry?.errors.count, 1)
  assert.equal(entry?.errors.lastCode, "analysis-failed")
  assert.equal("lastMessage" in (entry?.errors ?? {}), false)
  // Error-only entries stay out of list() (summary fields need a snapshot)...
  assert.equal(store.list().length, 0)
  assert.deepEqual(store.stats(), { sessionsWithSnapshots: 0, sessionsWithErrorOnly: 1 })
  // ...but a later successful capture adopts the entry and keeps the error count.
  store.record(analysisWith({ at: 0 }))
  store.recordError("ses_test", "analysis-failed")
  assert.equal(store.get("ses_test")?.errors.count, 1)
  const listed = store.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0]!.hookErrorCount, 1)
  assert.equal(listed[0]!.snapshotCount, 1)
  // ses_ghost is still tracked as error-only alongside the recovered session.
  assert.deepEqual(store.stats(), { sessionsWithSnapshots: 1, sessionsWithErrorOnly: 1 })
})

test("regression: error-only sessions obey the maxSessions LRU bound and refresh activity", () => {
  let clock = 1_000
  const store = createSnapshotStore({ maxSessions: 3, now: () => clock })
  for (let i = 0; i < 10; i += 1) {
    clock += 1
    store.recordError(`ses_fail_${i}`, "analysis-failed")
  }
  const { sessionsWithSnapshots, sessionsWithErrorOnly } = store.stats()
  assert.equal(sessionsWithSnapshots + sessionsWithErrorOnly, 3, "the store never grows past maxSessions")
  assert.ok(store.get("ses_fail_9"), "the newest failing session is kept")
  assert.equal(store.get("ses_fail_0"), undefined, "the oldest failing session is evicted")
  clock += 5
  store.recordError("ses_fail_9", "analysis-failed")
  assert.equal(store.get("ses_fail_9")?.lastActiveAt, clock, "a failure counts as activity")
})

test("recordError ignores malformed session ids instead of creating junk entries", () => {
  const store = createSnapshotStore({ now: () => 0 })
  store.recordError("", "analysis-failed")
  // @ts-expect-error runtime guard against malformed events
  store.recordError(undefined, "analysis-failed")
  // @ts-expect-error runtime guard against malformed events
  store.recordError(1234, "analysis-failed")
  assert.equal(store.list().length, 0)
  assert.deepEqual(store.stats(), { sessionsWithSnapshots: 0, sessionsWithErrorOnly: 0 })
})

test("maxSnapshotsPerSession of 1 keeps only the newest (slice regression)", () => {
  const store = createSnapshotStore({ maxSnapshotsPerSession: 1, now: () => 0 })
  store.record(analysisWith({ tokens: 1, at: 1 }))
  store.record(analysisWith({ tokens: 2, at: 2 }))
  store.record(analysisWith({ tokens: 3, at: 3 }))
  const entry = store.get("ses_test")
  assert.equal(entry?.snapshots.length, 1)
  assert.equal(entry?.snapshots[0]!.totals.estimatedInputTokens, 3)
})

test("LRU eviction respects touch recency even when the clock never advances", () => {
  const store = createSnapshotStore({ maxSessions: 2, now: () => 7 }) // constant clock
  store.record(analysisWith({ sessionID: "ses_a", tokens: 1, at: 7 }))
  store.record(analysisWith({ sessionID: "ses_b", tokens: 2, at: 7 }))
  // Touch ses_a again: with a frozen clock only the sequence counter moves it forward.
  store.record(analysisWith({ sessionID: "ses_a", tokens: 3, at: 7 }))
  store.record(analysisWith({ sessionID: "ses_c", tokens: 4, at: 7 }))
  assert.equal(store.get("ses_b"), undefined) // b is now the least-recently-touched
  assert.ok(store.get("ses_a"))
  assert.ok(store.get("ses_c"))
})

test("list summaries are newest-first with latest-snapshot details", () => {
  let clock = 0
  const store = createSnapshotStore({ now: () => clock })
  store.record(analysisWith({ sessionID: "ses_a", tokens: 10, at: 1 }))
  clock = 100
  store.record(analysisWith({ sessionID: "ses_b", tokens: 20, at: 100 }))
  clock = 200
  store.record(analysisWith({ sessionID: "ses_a", tokens: 11, at: 200 }))
  const list = store.list()
  assert.deepEqual(list.map(s => s.sessionID), ["ses_a", "ses_b"])
  // lastActiveAt is the entry's own last activity, not "now" at listing time.
  assert.equal(list[0]!.lastActiveAt, 200)
  assert.equal(list[1]!.lastActiveAt, 100)
  assert.equal(list[0]!.snapshotCount, 2)
  assert.equal(list[0]!.lastEstimatedInputTokens % 100, 11)
  assert.equal(list[0]!.agent, "build")
  assert.equal(list[0]!.model.providerID, "anthropic")
})

test("dispose clears everything", () => {
  const store = createSnapshotStore({ now: () => 0 })
  store.record(analysisWith({ at: 0 }))
  store.dispose()
  assert.equal(store.get("ses_test"), undefined)
  assert.equal(store.list().length, 0)
})

test("stableStringify is key-order independent and signature ignores timestamps", () => {
  assert.equal(stableStringify({ a: 1, b: [2, 3] }), stableStringify({ b: [2, 3], a: 1 }))
  const a = analysisWith({ at: 1 })
  const b = analysisWith({ at: 9_999 })
  assert.equal(analysisSignature(a), analysisSignature(b))
})

// ---------------------------------------------------------------------------
// hydration (disk -> store)
// ---------------------------------------------------------------------------

/** A disk row as the worker hydrates it: self-consistent (the snapshots carry the row's own session id). */
const hydrated = (overrides: Partial<Parameters<ReturnType<typeof createSnapshotStore>["hydrateRecord"]>[0]> = {}) => {
  const sessionID = overrides.sessionID ?? "ses_h"
  return {
    sessionID,
    snapshots: [analysisWith({ sessionID, at: 1 })],
    errors: { count: 0 },
    lastActiveAt: 1,
    ...overrides,
  }
}

test("hydrateRecord refuses unusable input without creating entries", () => {
  const store = createSnapshotStore({ now: () => 0 })
  for (const sessionID of ["", undefined as never, 5 as never, null as never]) {
    assert.equal(store.hydrateRecord(hydrated({ sessionID })), false, `sessionID ${String(sessionID)}`)
  }
  assert.deepEqual(store.stats(), { sessionsWithSnapshots: 0, sessionsWithErrorOnly: 0 })
})

test("hydrateRecord never overwrites a session that was captured live (load-vs-live race)", () => {
  let clock = 50
  const store = createSnapshotStore({ now: () => clock })
  store.record(analysisWith({ tokens: 42, at: 5 }))
  assert.equal(store.hydrateRecord(hydrated({ sessionID: "ses_test", snapshots: [analysisWith({ tokens: 7, at: 1 })], errors: { count: 3 }, lastActiveAt: 1 })), false)
  const live = store.get("ses_test")!
  assert.equal(live.snapshots[0]!.totals.estimatedInputTokens, 42)
  assert.equal(live.snapshots[0]!.capturedAt, 5)
  assert.equal(live.errors.count, 0, "the disk row's error history does not leak into the live entry")
  assert.equal(live.lastActiveAt, 50, "activity is the store's own clock, not the disk row's stamp")
})

test("hydrateRecord drops invalid snapshots and keeps only the newest within the limit", () => {
  const store = createSnapshotStore({ maxSnapshotsPerSession: 2, now: () => 0 })
  assert.equal(store.hydrateRecord(hydrated({ snapshots: [null, 5, "text", {}, analysisWith({ at: 1 }), analysisWith({ at: 2 }), analysisWith({ at: 3 })] as never })), true)
  const entry = store.get("ses_h")!
  assert.deepEqual(entry.snapshots.map(snapshot => snapshot.capturedAt), [2, 3], "invalid snapshots are dropped; the newest two are kept")
  assert.equal(store.list().length, 1)
})

test("hydrateRecord coerces the error record and the activity stamp defensively", () => {
  let clock = 1_000
  const store = createSnapshotStore({ now: () => clock })
  const errorsOf = (errors: unknown) => {
    store.dispose()
    assert.ok(store.hydrateRecord(hydrated({ errors: errors as never })))
    return store.get("ses_h")!.errors
  }
  assert.deepEqual(errorsOf(undefined), { count: 0 }, "no error record at all")
  assert.deepEqual(errorsOf("three"), { count: 0 })
  assert.deepEqual(errorsOf({ count: 4, lastAt: "x", lastCode: 9 }), { count: 4 }, "ill-typed optional fields are dropped")
  assert.deepEqual(errorsOf({ count: 4, lastAt: 12, lastCode: "analysis-failed" }), { count: 4, lastAt: 12, lastCode: "analysis-failed" })
  for (const notACount of [Number.NaN, Number.POSITIVE_INFINITY, "4", null]) assert.deepEqual(errorsOf({ count: notACount }), { count: 0 }, `count ${String(notACount)} is not a count`)

  store.dispose()
  assert.equal(store.hydrateRecord(hydrated({ lastActiveAt: undefined as never })), true)
  assert.equal(store.get("ses_h")!.lastActiveAt, 1_000, "a missing activity stamp falls back to now")
  store.dispose()
  store.hydrateRecord(hydrated({ lastActiveAt: Number.NaN as never }))
  assert.equal(store.get("ses_h")!.lastActiveAt, 1_000, "a NaN activity stamp is unusable and falls back to now too")
})

test("a hydrated session dedupes identical re-observations and accepts later captures", () => {
  const store = createSnapshotStore({ now: () => 0 })
  store.hydrateRecord(hydrated())
  assert.deepEqual(store.record(analysisWith({ sessionID: "ses_h", at: 2 })), { stored: false, reason: "unchanged" }, "the change signature is re-derived from the hydrated newest snapshot")
  assert.deepEqual(store.record(analysisWith({ sessionID: "ses_h", tokens: 5_000, at: 3 })), { stored: true })
  const entry = store.get("ses_h")!
  assert.equal(entry.snapshots.length, 2)
  assert.equal(entry.snapshots[1]!.totals.estimatedInputTokens, 5_000)
  assert.deepEqual(entry.snapshots.map(snapshot => snapshot.capturedAt), [1, 3], "the hydrated history is continued in order")
  assert.equal(entry.usage.live, undefined, "live usage is ephemeral and is never restored")
})

test("error-only hydrated sessions stay out of the list but count in stats and keep accumulating", () => {
  const store = createSnapshotStore({ now: () => 0 })
  store.hydrateRecord(hydrated({ sessionID: "ses_err", snapshots: [], errors: { count: 2, lastAt: 9, lastCode: "analysis-failed" }, lastActiveAt: 9 }))
  assert.equal(store.list().length, 0)
  assert.deepEqual(store.stats(), { sessionsWithSnapshots: 0, sessionsWithErrorOnly: 1 })
  store.recordError("ses_err", "analysis-failed")
  assert.deepEqual(store.get("ses_err")!.errors, { count: 3, lastAt: 0, lastCode: "analysis-failed" }, "hydrated history is continued, not replaced")
})

test("hydrated sessions are subject to the same capacity and idle rules as live ones", () => {
  let clock = 0
  const tiny = createSnapshotStore({ maxSessions: 1, now: () => clock })
  tiny.hydrateRecord(hydrated({ lastActiveAt: 0 }))
  clock = 5
  tiny.record(analysisWith({ sessionID: "ses_live", tokens: 1, at: 5 }))
  assert.equal(tiny.get("ses_h"), undefined, "the least-recently-active session is evicted on the next write")
  assert.ok(tiny.get("ses_live"))

  let sweepClock = 0
  const sweeping = createSnapshotStore({ sessionIdleMs: 1_000, now: () => sweepClock })
  sweeping.hydrateRecord(hydrated({ lastActiveAt: 0 }))
  sweepClock = 5_000
  sweeping.record(analysisWith({ sessionID: "ses_new", at: 5_000 }))
  assert.equal(sweeping.get("ses_h"), undefined, "a hydrated session that has gone idle is swept like any other")
})

test("regression: hydrated sessions never push the store past maxSessions", () => {
  let clock = 1_000
  const store = createSnapshotStore({ maxSessions: 2, now: () => clock })
  store.record(analysisWith({ sessionID: "ses_live_1", at: clock }))
  clock += 1
  store.record(analysisWith({ sessionID: "ses_live_2", at: clock }))
  // Restored rows are older than the live captures, so they give way.
  assert.equal(store.hydrateRecord(hydrated({ sessionID: "ses_disk_1", lastActiveAt: 10 })), false)
  assert.equal(store.hydrateRecord(hydrated({ sessionID: "ses_disk_2", lastActiveAt: 20 })), false)
  assert.deepEqual(store.list().map(summary => summary.sessionID).sort(), ["ses_live_1", "ses_live_2"])
})

test("regression: a stored snapshot missing fields list() and the report read is dropped on hydration", () => {
  const store = createSnapshotStore({ now: () => 0 })
  const good = analysisWith({ sessionID: "ses_partial", at: 1 })
  const { totals: _totals, ...withoutTotals } = good
  const { messages: _messages, ...withoutMessages } = good
  assert.equal(
    store.hydrateRecord(hydrated({ sessionID: "ses_partial", snapshots: [withoutTotals, withoutMessages, { ...good, model: null }, good] })),
    true,
  )
  assert.equal(store.get("ses_partial")!.snapshots.length, 1, "only the complete snapshot is kept")
  assert.doesNotThrow(() => store.list())
})

test("a restored row with no complete snapshot and no error takes no session slot", () => {
  const store = createSnapshotStore({ now: () => 0 })
  assert.equal(store.hydrateRecord(hydrated({ sessionID: "ses_empty", snapshots: [{ sessionID: "ses_empty" }], errors: { count: 0 } })), false)
  assert.equal(store.get("ses_empty"), undefined)
  assert.equal(store.hydrateRecord(hydrated({ sessionID: "ses_err", snapshots: [], errors: { count: 2 } })), true, "an error-only row still restores")
})

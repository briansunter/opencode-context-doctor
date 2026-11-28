/**
 * Reported-usage handling for the public event stream
 * (src/server/usage-events.ts): every filter between a public server event and
 * a session's usage state.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { applyUsageEvent, type UsageEventSink } from "../../src/server/usage-events.ts"
import { emptySessionUsage, type SessionUsage } from "../../src/session/usage.ts"

const PLUGIN = { directory: "/work/project" }

/** Token usage as it arrives ON THE WIRE: the cache counters are nested. */
const tokens = { input: 10, output: 2, reasoning: 1, cache: { read: 5, write: 3 } }
/** The same usage after `parseTokens` normalizes it for storage. */
const storedTokens = { input: 10, output: 2, reasoning: 1, cacheRead: 5, cacheWrite: 3 }

type Record_ = { usage: SessionUsage }

/** An in-memory sink tracking two LIVE session records and every change notification. */
function makeSink() {
  const sessions = new Map<string, Record_>([
    ["ses_a", { usage: emptySessionUsage() }],
    ["ses_b", { usage: emptySessionUsage() }],
  ])
  const changed: string[] = []
  const sink: UsageEventSink = {
    // The handler assigns `usage` onto the object it is given, so this must
    // return the stored record itself - exactly like the real snapshot store.
    get: sessionID => sessions.get(sessionID),
    usageChanged: sessionID => void changed.push(sessionID),
  }
  return { sessions, changed, sink }
}

/** The live cumulative total of a tracked session. */
const liveOf = (sessions: Map<string, Record_>, sessionID: string) => sessions.get(sessionID)!.usage.live
const auxiliaryOf = (sessions: Map<string, Record_>, sessionID: string) => sessions.get(sessionID)!.usage.auxiliary

const usageEvent = (data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ type: "session.usage.updated", created: 1_000, location: PLUGIN, data: { sessionID: "ses_a", ...data }, ...extra })

test("a same-location cumulative event for a tracked session replaces the live total", () => {
  const { sessions, changed, sink } = makeSink()
  assert.equal(applyUsageEvent(usageEvent({ tokens }), PLUGIN, sink), true)
  assert.deepEqual(liveOf(sessions, "ses_a"), { tokens: storedTokens, capturedAt: 1_000, source: "session.usage.updated", ephemeral: true }, "nested cache counters are normalized")
  assert.deepEqual(changed, ["ses_a"])
  assert.equal(liveOf(sessions, "ses_b"), undefined, "other sessions are untouched")
})

test("everything that must be ignored is ignored, with no change notification", () => {
  const cases: [string, unknown][] = [
    ["an unrelated event type", { type: "session.text.delta", created: 1, location: PLUGIN, data: { sessionID: "ses_a", tokens } }],
    ["null", null],
    ["a primitive", 5],
    ["an empty object", {}],
    ["a foreign location", usageEvent({ tokens }, { location: { directory: "/somewhere/else" } })],
    ["a missing location (unverifiable: fail closed)", usageEvent({ tokens }, { location: undefined })],
    ["an untracked session", usageEvent({ tokens }, { data: { sessionID: "ses_other", tokens } })],
    ["a session id of the empty string", { type: "session.usage.updated", created: 1, location: PLUGIN, data: { tokens } }],
    ["a missing token payload", usageEvent({})],
    ["a malformed token payload", usageEvent({ tokens: { input: "10" } })],
  ]
  for (const [label, event] of cases) {
    const { sessions, changed, sink } = makeSink()
    assert.equal(applyUsageEvent(event, PLUGIN, sink), false, label)
    assert.deepEqual(changed, [], `${label}: no change notification`)
    assert.equal(liveOf(sessions, "ses_a"), undefined, `${label}: no state change`)
  }
})

test("a workspace-scoped instance accepts events without a workspace and rejects a different one", () => {
  const plugin = { directory: "/work/project", workspaceID: "ws-1" }
  assert.equal(applyUsageEvent(usageEvent({ tokens }), plugin, makeSink().sink), true, "no workspace on the event cannot conflict")
  assert.equal(applyUsageEvent(usageEvent({ tokens }, { location: { directory: "/work/project", workspaceID: "ws-1" } }), plugin, makeSink().sink), true)
  assert.equal(applyUsageEvent(usageEvent({ tokens }, { location: { directory: "/work/project", workspaceID: "ws-2" } }), plugin, makeSink().sink), false)
})

test("cumulative totals replace, never sum, and a stale event is a no-op", () => {
  const { sessions, changed, sink } = makeSink()
  applyUsageEvent(usageEvent({ tokens: { ...tokens, input: 100 } }, { created: 2_000 }), PLUGIN, sink)
  applyUsageEvent(usageEvent({ tokens: { ...tokens, input: 300 } }, { created: 3_000 }), PLUGIN, sink)
  assert.equal(liveOf(sessions, "ses_a")!.tokens.input, 300, "300, not 400")
  const before = liveOf(sessions, "ses_a")
  assert.equal(applyUsageEvent(usageEvent({ tokens: { ...tokens, input: 111 } }, { created: 2_500 }), PLUGIN, sink), false, "an older event arriving late")
  assert.equal(liveOf(sessions, "ses_a"), before, "the stored snapshot object is not even replaced")
  assert.deepEqual(changed, ["ses_a", "ses_a"], "no notification for the stale event")
})

test("an event with the same timestamp as the stored one still replaces it", () => {
  const { sessions, sink } = makeSink()
  applyUsageEvent(usageEvent({ tokens: { ...tokens, input: 100 } }, { created: 2_000 }), PLUGIN, sink)
  assert.equal(applyUsageEvent(usageEvent({ tokens: { ...tokens, input: 101 } }, { created: 2_000 }), PLUGIN, sink), true)
  assert.equal(liveOf(sessions, "ses_a")!.tokens.input, 101, "the guard is >=, so equal timestamps take the newer arrival")
})

test("an event without a numeric timestamp is stamped with the current time", () => {
  const { sessions, sink } = makeSink()
  assert.equal(applyUsageEvent(usageEvent({ tokens }, { created: undefined }), PLUGIN, sink, () => 77_777), true)
  assert.equal(liveOf(sessions, "ses_a")!.capturedAt, 77_777)
  applyUsageEvent(usageEvent({ tokens }, { created: "not-a-number" }), PLUGIN, sink, () => 88_888)
  assert.equal(liveOf(sessions, "ses_a")!.capturedAt, 88_888)
})

test("auxiliary usage (title/compaction) is recorded apart and never touches the live total", () => {
  const { sessions, changed, sink } = makeSink()
  const recorded = { type: "session.usage.recorded", created: 1_000, location: PLUGIN, data: { sessionID: "ses_a", source: "title", tokens } }
  assert.equal(applyUsageEvent(recorded, PLUGIN, sink), true)
  assert.equal(liveOf(sessions, "ses_a"), undefined, "auxiliary usage is never promoted to the cumulative total")
  assert.deepEqual(auxiliaryOf(sessions, "ses_a"), [{ source: "title", capturedAt: 1_000, tokens: storedTokens }])
  assert.deepEqual(changed, ["ses_a"])
  assert.equal(applyUsageEvent({ ...recorded, data: { sessionID: "ses_a", tokens } }, PLUGIN, sink), true)
  assert.equal(auxiliaryOf(sessions, "ses_a").at(-1)!.source, "unknown", "a missing source is labeled, not guessed")
})

test("applyUsageEvent never throws, whatever the stream delivers", () => {
  const { sink } = makeSink()
  for (const event of [null, undefined, 0, "", "session.usage.updated", [], Symbol("x"), { get type() { throw new Error("boom") } }, { type: "session.usage.updated", get location() { throw new Error("boom") } }]) {
    assert.doesNotThrow(() => applyUsageEvent(event, PLUGIN, sink), String(event))
  }
})

test("an auxiliary record's source label is recorded as the host classified the request (documented behavior)", () => {
  // The label comes from the SERVER (`session.usage.recorded` names the request
  // kind: "title", "compaction", ...); it is metadata, not prompt content. It is
  // the one free-form string from the event stream that crosses into a report
  // payload unchanged. It is in-memory only (auxiliary usage is never
  // persisted) and the dashboard wraps an overlong label instead of clipping.
  // This test pins that deliberately; bounding the label would be a product
  // decision about trusting the host, not a bug fix.
  const { sessions, sink } = makeSink()
  for (const source of ["title", "compaction", "Compaction", "title-generation", "x".repeat(140)]) {
    assert.equal(applyUsageEvent({ type: "session.usage.recorded", created: 1, location: PLUGIN, data: { sessionID: "ses_a", source, tokens } }, PLUGIN, sink), true)
    assert.equal(auxiliaryOf(sessions, "ses_a").at(-1)!.source, source)
  }
})

/**
 * The report RPC (src/server/session-report.ts): each outcome, and the
 * independent degradation of the two lookups that enrich a report.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { buildSessionReport, extractAssistantUsage, type ReportCallContext, type SessionReportDeps } from "../../src/server/session-report.ts"
import { createSnapshotStore } from "../../src/session/store.ts"
import { HOOK_ERROR_CODES } from "../../src/shared/error-codes.ts"
import { fixtureAnalysisFor, fixtureModels, fixtureSessionMessages } from "../support/fixtures.ts"
import type { ReportPayload } from "../../src/types.ts"

interface TestError {
  readonly type: string
  readonly message: string
  readonly data: unknown
}

const signal = new AbortController().signal

function callContext(): ReportCallContext<TestError> & { errors: TestError[] } {
  const errors: TestError[] = []
  return {
    errors,
    signal,
    error: (type, message, data) => {
      const error = { type, message, data }
      errors.push(error)
      return error
    },
  }
}

type Overrides = Partial<Omit<SessionReportDeps, "store">> & { store?: ReturnType<typeof createSnapshotStore> }

function deps(overrides: Overrides = {}): { deps: SessionReportDeps; calls: { messages: (string | undefined)[]; models: number } } {
  const calls = { messages: [] as (string | undefined)[], models: 0 }
  return {
    calls,
    deps: {
      store: overrides.store ?? createSnapshotStore(),
      instanceDirectory: "/work/project",
      fetchMessages: async sessionID => {
        calls.messages.push(sessionID)
        return fixtureSessionMessages()
      },
      fetchModels: async () => {
        calls.models += 1
        return { location: { directory: "/work/project" }, data: fixtureModels() }
      },
      ...overrides,
    },
  }
}

const capture = (store: ReturnType<typeof createSnapshotStore>, sessionID = "ses_a", tokens = 1_000, at = 1_000) => store.record(fixtureAnalysisFor(sessionID, at, tokens))

test("invalid_input: a request without a usable session id", async () => {
  for (const input of [undefined, null, {}, { sessionID: "" }, { sessionID: 5 }, { sessionID: null }, [], "ses_a"]) {
    const context = callContext()
    const { deps: d, calls } = deps()
    const result = (await buildSessionReport(d, input, context)) as TestError
    assert.deepEqual(result, { type: "invalid_input", message: "sessionID is required.", data: { field: "sessionID" } }, `input ${JSON.stringify(input)}`)
    assert.deepEqual(calls.messages, [], "no lookup is made for an invalid request")
  }
})

test("no_capture: a session this instance never observed", async () => {
  const context = callContext()
  const result = (await buildSessionReport(deps().deps, { sessionID: "ses_elsewhere" }, context)) as TestError
  assert.equal(result.type, "unknown_session")
  assert.deepEqual(result.data, { sessionID: "ses_elsewhere", reason: "no_capture", instanceDirectory: "/work/project" })
  assert.match(result.message, /other locations are tracked by their own instance/)
  assert.equal(context.errors.length, 1)
})

test("hook_error: a tracked session whose captures all failed", async () => {
  const store = createSnapshotStore()
  store.recordError("ses_a", HOOK_ERROR_CODES[0])
  const result = (await buildSessionReport(deps({ store }).deps, { sessionID: "ses_a" }, callContext())) as TestError
  assert.equal(result.type, "unknown_session")
  assert.deepEqual(result.data, { sessionID: "ses_a", reason: "hook_error", instanceDirectory: "/work/project", hookErrorCount: 1, lastErrorCode: "analysis-failed" })
  assert.match(result.message, /1 capture attempt\(s\) failed/)

  store.recordError("ses_b", "analysis-failed")
  store.recordError("ses_b", "analysis-failed")
  const twice = (await buildSessionReport(deps({ store }).deps, { sessionID: "ses_b" }, callContext())) as TestError
  assert.equal((twice.data as { hookErrorCount: number }).hookErrorCount, 2)
  assert.match(twice.message, /2 capture attempt\(s\) failed/)
})

test("a successful report carries the newest snapshot, its history, retention, and errors", async () => {
  const store = createSnapshotStore({ maxSessions: 5, maxSnapshotsPerSession: 4 })
  capture(store, "ses_a", 100, 1_000)
  capture(store, "ses_a", 300, 2_000)
  capture(store, "ses_a", 200, 3_000)
  capture(store, "ses_b", 50, 4_000)
  store.recordError("ses_a", HOOK_ERROR_CODES[0])
  const { deps: d, calls } = deps({ store })
  const report = (await buildSessionReport(d, { sessionID: "ses_a" }, callContext())) as ReportPayload

  assert.equal(report.version, 1)
  assert.equal(report.sessionID, "ses_a")
  assert.equal(report.totals.estimatedInputTokens, 200, "the newest snapshot")
  assert.deepEqual(report.history.map(point => point.estimatedInputTokens), [100, 300, 200])
  assert.deepEqual(report.retention, { maxSessions: 5, maxSnapshotsPerSession: 4, sessionsTracked: 2, snapshotsForSession: 3 })
  assert.equal(report.errors.hookErrorCount, 1)
  assert.equal(report.errors.lastErrorCode, "analysis-failed")
  assert.deepEqual(calls.messages, ["ses_a"], "the transcript is fetched once, for this session")
  assert.equal(calls.models, 1)
})

test("regression: the report carries every retained snapshot, not only the newest 8", async () => {
  const store = createSnapshotStore({ maxSnapshotsPerSession: 20 })
  for (let i = 0; i < 25; i += 1) capture(store, "ses_long", 100 + i, 1_000 + i)
  const { deps: d } = deps({ store })
  const report = (await buildSessionReport(d, { sessionID: "ses_long" }, callContext())) as ReportPayload
  assert.equal(report.history.length, 20, "the History tab and /context-doctor N can reach the whole retained history")
  assert.equal(report.history.at(-1)!.estimatedInputTokens, 124, "newest last")
})

test("enrichment degrades independently: a failing transcript lookup still yields a report", async () => {
  const store = createSnapshotStore()
  capture(store)
  const report = (await buildSessionReport(
    deps({
      store,
      fetchMessages: async () => {
        throw new Error("session service unavailable")
      },
    }).deps,
    { sessionID: "ses_a" },
    callContext(),
  )) as ReportPayload
  assert.equal(report.sessionID, "ses_a")
  assert.equal(report.reported.available, false, "no durable usage could be summed")
  assert.equal(report.reported.cumulative, undefined)
  assert.equal(report.reported.contextWindowTokens, 200_000, "the model registry lookup still succeeded")
  assert.ok(report.reported.notes.every(note => !note.includes("using the durable per-step sum")), "the durable fallback is not claimed when nothing could be summed")
})

test("enrichment degrades independently: a failing registry lookup drops only the context window", async () => {
  const store = createSnapshotStore()
  capture(store)
  const report = (await buildSessionReport(
    deps({
      store,
      fetchModels: async () => {
        throw new Error("model registry unavailable")
      },
    }).deps,
    { sessionID: "ses_a" },
    callContext(),
  )) as ReportPayload
  assert.equal(report.reported.available, true, "durable usage is still there")
  assert.equal(report.reported.durableSteps, 2)
  assert.equal(report.reported.contextWindowSource, "none")
  assert.equal(report.reported.contextWindowTokens, undefined)
  assert.equal(report.reported.utilizationEstimatedPct, undefined, "no window, so no utilization is invented")
})

test("a registry reply without a usable model list is treated as no window", async () => {
  const store = createSnapshotStore()
  capture(store)
  for (const reply of [{}, { data: null }, { data: "not-a-list" }, { data: [{ id: "unrelated" }] }]) {
    const report = (await buildSessionReport(deps({ store, fetchModels: async () => reply }).deps, { sessionID: "ses_a" }, callContext())) as ReportPayload
    assert.equal(report.reported.contextWindowSource, "none", JSON.stringify(reply))
  }
})

test("live cumulative usage is preferred over the durable sum", async () => {
  const store = createSnapshotStore()
  capture(store)
  const entry = store.get("ses_a")!
  entry.usage = { ...entry.usage, live: { tokens: { input: 9_000, output: 9, reasoning: 0, cacheRead: 0, cacheWrite: 0 }, capturedAt: 5_000, source: "session.usage.updated", ephemeral: true } }
  const report = (await buildSessionReport(deps({ store }).deps, { sessionID: "ses_a" }, callContext())) as ReportPayload
  assert.equal(report.reported.cumulative?.source, "session.usage.updated")
  assert.equal(report.reported.cumulative?.tokens.input, 9_000)
})

test("both lookups receive the request's abort signal", async () => {
  const store = createSnapshotStore()
  capture(store)
  const seen: unknown[] = []
  await buildSessionReport(
    deps({
      store,
      fetchMessages: async (_sessionID, requestSignal) => {
        seen.push(requestSignal)
        return []
      },
      fetchModels: async requestSignal => {
        seen.push(requestSignal)
        return {}
      },
    }).deps,
    { sessionID: "ses_a" },
    callContext(),
  )
  assert.deepEqual(seen, [signal, signal], "the lookups run concurrently and both are cancellable with the request")
})

test("extractAssistantUsage reads assistant token records defensively", () => {
  assert.equal(extractAssistantUsage(undefined), undefined)
  assert.equal(extractAssistantUsage(null), undefined)
  assert.equal(extractAssistantUsage("assistant"), undefined)
  assert.equal(extractAssistantUsage({ type: "user", tokens: { input: 1 } }), undefined, "only assistant messages carry per-step usage")
  assert.deepEqual(extractAssistantUsage({ type: "assistant", tokens: { input: 5 }, time: { created: 42 }, model: { providerID: "p", id: "m" } }), { tokens: { input: 5 }, createdAt: 42, model: "p/m" })
  assert.deepEqual(extractAssistantUsage({ type: "assistant" }), { tokens: undefined, createdAt: 0, model: "" }, "missing fields default rather than fail the record")
  assert.deepEqual(extractAssistantUsage({ type: "assistant", time: { created: "yesterday" }, model: { providerID: "p" } }), { tokens: undefined, createdAt: 0, model: "" }, "a half-specified model is not reported as 'p/'")
  assert.deepEqual(extractAssistantUsage({ type: "assistant", time: null, model: null }), { tokens: undefined, createdAt: 0, model: "" })
})

test("the handler never resolves to a bare error: the result is a payload or the context's error object", async () => {
  const store = createSnapshotStore()
  capture(store)
  const context = callContext()
  const ok = (await buildSessionReport(deps({ store }).deps, { sessionID: "ses_a" }, context)) as ReportPayload
  assert.ok("history" in ok && "reported" in ok)
  const bad = (await buildSessionReport(deps({ store }).deps, {}, context)) as TestError
  assert.ok("type" in bad && "message" in bad && !("history" in bad))
  assert.equal(context.errors.length, 1, "exactly one error was produced, for the invalid request")
})

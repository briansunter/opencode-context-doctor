/**
 * Cross-location aggregate statistics (src/persist/stats.ts).
 *
 * This is the pure function behind `/context-doctor all`. Its whole point is
 * a set of anti-double-count rules, so the tests are built around ways to
 * over-count: repeated snapshots of one session, repeated cumulative usage
 * events, and tool totals taken from every snapshot instead of the latest.
 *
 * It normally runs inside the storage worker thread, where coverage tools
 * cannot see it; these tests exercise it directly.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { buildGlobalStats, GLOBAL_STATS_NOTES, unavailableGlobalStats, type BuildGlobalStatsOptions, type StatsSessionRow } from "../../src/persist/stats.ts"
import { ContextDoctor } from "../../src/rpc.ts"
import type { GlobalStatsPayload } from "../../src/types.ts"
import { expectValid } from "../support/schema-validator.ts"

const budgets = { maxSessionsPerLocation: 50, maxAgeMs: 2_592_000_000, byteBudgetBytes: 33_554_432 }
const statsSchema = ContextDoctor.methods.stats.output as never

/** A persisted, indexed session row as the worker materializes it. */
function row(overrides: Partial<StatsSessionRow> = {}): StatsSessionRow {
  return {
    location_key: "/work/project",
    session_id: "ses_a",
    agent: "build",
    model_provider: "anthropic",
    model_id: "claude-sonnet-4-5",
    model_variant: null,
    first_captured_at: 1_000,
    last_captured_at: 2_000,
    last_active_at: 2_500,
    snapshot_count: 3,
    latest_estimated_input_tokens: 30_000,
    peak_estimated_input_tokens: 40_000,
    usage_input: null,
    usage_output: null,
    usage_reasoning: null,
    usage_cache_read: null,
    usage_cache_write: null,
    usage_captured_at: null,
    tools_json: null,
    ...overrides,
  }
}

function options(overrides: Partial<BuildGlobalStatsOptions> = {}): BuildGlobalStatsOptions {
  return {
    topN: 15,
    budgets,
    generatedAt: 9_000,
    locationCount: 1,
    payloadBytes: 8_000,
    rawBytes: 40_000,
    directoryOfLocation: new Map([["/work/project", "/work/project"]]),
    locations: [],
    ...overrides,
  }
}

const stats = (rows: readonly StatsSessionRow[], overrides: Partial<BuildGlobalStatsOptions> = {}) => buildGlobalStats(rows, options(overrides))

test("no rows: a well-formed, zeroed, AVAILABLE aggregate with no usage or tools sections", () => {
  const result = stats([])
  assert.equal(result.version, 1)
  assert.equal(result.available, true)
  assert.equal(result.coverage, "captured-sessions")
  assert.equal(result.reason, undefined)
  assert.deepEqual(result.totals, { locations: 1, sessions: 0, snapshots: 0, payloadBytes: 8_000, rawBytes: 40_000 })
  assert.deepEqual(result.context, { sessionsWithSnapshots: 0, avgLatestEstimatedInputTokens: 0, peakEstimatedInputTokens: 0, perModel: [] })
  assert.deepEqual(result.sessions, [])
  assert.equal("usage" in result, false, "no usage section when nothing was observed")
  assert.equal("tools" in result, false, "no tools section when nothing was retained")
  assert.deepEqual(result.retention, { byteBudgetBytes: budgets.byteBudgetBytes, maxAgeMs: budgets.maxAgeMs, maxSessionsPerLocation: 50, sessions: 0, snapshots: 0 })
  assert.equal(result.notes, GLOBAL_STATS_NOTES)
})

test("NEVER double-counts: one session with many snapshots contributes one context sample", () => {
  const result = stats([row({ snapshot_count: 40, latest_estimated_input_tokens: 25_000 })])
  assert.equal(result.totals.sessions, 1)
  assert.equal(result.totals.snapshots, 40, "the snapshot count is reported, but...")
  assert.equal(result.context.sessionsWithSnapshots, 1, "...the session is one sample")
  assert.equal(result.context.avgLatestEstimatedInputTokens, 25_000, "the average uses the LATEST context (25k), not 40 x 25k")
})

test("average and peak are computed across sessions from different columns", () => {
  const result = stats([
    row({ session_id: "a", latest_estimated_input_tokens: 10_000, peak_estimated_input_tokens: 50_000 }),
    row({ session_id: "b", latest_estimated_input_tokens: 20_000, peak_estimated_input_tokens: 20_000 }),
    row({ session_id: "c", latest_estimated_input_tokens: 30_000, peak_estimated_input_tokens: 31_000 }),
  ])
  assert.equal(result.context.avgLatestEstimatedInputTokens, 20_000, "mean of the latest contexts")
  assert.equal(result.context.peakEstimatedInputTokens, 50_000, "max of the per-session peaks, even when that is not the latest context")
  assert.equal(result.context.sessionsWithSnapshots, 3)
})

test("per-model breakdown groups by provider/id and carries sessions, snapshots, average, peak, and sum", () => {
  const result = stats([
    row({ session_id: "a", model_provider: "anthropic", model_id: "opus", snapshot_count: 2, latest_estimated_input_tokens: 10_000, peak_estimated_input_tokens: 12_000 }),
    row({ session_id: "b", model_provider: "anthropic", model_id: "opus", snapshot_count: 3, latest_estimated_input_tokens: 20_000, peak_estimated_input_tokens: 30_000 }),
    row({ session_id: "c", model_provider: "openai", model_id: "gpt", snapshot_count: 1, latest_estimated_input_tokens: 7_000, peak_estimated_input_tokens: 7_000 }),
  ])
  assert.deepEqual(result.context.perModel, [
    { providerID: "anthropic", id: "opus", sessions: 2, snapshots: 5, avgLatestEstimatedInputTokens: 15_000, peakEstimatedInputTokens: 30_000, sumLatestEstimatedInputTokens: 30_000 },
    { providerID: "openai", id: "gpt", sessions: 1, snapshots: 1, avgLatestEstimatedInputTokens: 7_000, peakEstimatedInputTokens: 7_000, sumLatestEstimatedInputTokens: 7_000 },
  ])
})

test("models sort by session count, then by summed latest context, then by id", () => {
  const result = stats([
    row({ session_id: "a", model_id: "zeta", latest_estimated_input_tokens: 1_000 }),
    row({ session_id: "b", model_id: "zeta", latest_estimated_input_tokens: 1_000 }),
    row({ session_id: "c", model_id: "alpha", latest_estimated_input_tokens: 5_000 }),
    row({ session_id: "d", model_id: "beta", latest_estimated_input_tokens: 9_000 }),
  ])
  assert.deepEqual(result.context.perModel.map(model => model.id), ["zeta", "beta", "alpha"], "zeta has more sessions; beta and alpha tie on sessions and beta sums higher")
})

test("topN is clamped to [1, 50] and bounds every ranked list", () => {
  const rows = Array.from({ length: 60 }, (_, index) =>
    row({ session_id: `ses_${String(index).padStart(2, "0")}`, model_id: `model_${index}`, last_active_at: index, tools_json: JSON.stringify({ s: [[`tool_${index}`, 100 + index]], io: [] }) }),
  )
  const defaultN = stats(rows)
  assert.equal(defaultN.context.perModel.length, 15, "default topN is 15")
  assert.equal(defaultN.sessions.length, 15)
  assert.equal(defaultN.tools!.schema.length, 15)
  assert.equal(stats(rows, { topN: 0 }).sessions.length, 1, "topN 0 floors at 1")
  assert.equal(stats(rows, { topN: 999 }).sessions.length, 50, "topN 999 ceilings at 50")
  assert.equal(stats(rows, { topN: 12.7 }).sessions.length, 13, "topN rounds")
  assert.equal(rows.length, 60, "totals are never truncated")
  assert.equal(stats(rows).totals.sessions, 60)
})

test("NEVER double-counts: usage sums each session's LATEST cumulative value, once", () => {
  const result = stats([
    row({ session_id: "a", usage_input: 1_000, usage_output: 10, usage_reasoning: 2, usage_cache_read: 500, usage_cache_write: 40, usage_captured_at: 4_000 }),
    row({ session_id: "b", usage_input: 2_000, usage_output: 20, usage_reasoning: 4, usage_cache_read: 700, usage_cache_write: 60, usage_captured_at: 6_000 }),
    row({ session_id: "c" }), // never observed live: contributes nothing
  ])
  assert.deepEqual(result.usage, {
    sessionsWithUsage: 2,
    capturedThrough: 6_000,
    tokens: { input: 3_000, output: 30, reasoning: 6, cacheRead: 1_200, cacheWrite: 100 },
  })
})

test("a row is counted for usage only when BOTH a captured-at stamp and an input total exist", () => {
  const partial = stats([
    row({ session_id: "stamp-only", usage_captured_at: 1, usage_input: null, usage_output: 99 }),
    row({ session_id: "input-only", usage_captured_at: null, usage_input: 99 }),
    row({ session_id: "both", usage_captured_at: 2, usage_input: 5 }),
  ])
  assert.equal(partial.usage?.sessionsWithUsage, 1, "only the row with both fields counts")
  assert.equal(partial.usage?.tokens.input, 5)
  assert.equal(partial.usage?.capturedThrough, 2)
  assert.equal("usage" in stats([row({ usage_captured_at: 1 })]), false)
})

test("NEVER double-counts: tool totals come from each session's latest context only", () => {
  const result = stats([
    row({ session_id: "a", snapshot_count: 20, tools_json: JSON.stringify({ s: [["read", 100], ["bash", 50]], io: [["read", 3, 3, 900], ["bash", 1, 1, 400]] }) }),
    row({ session_id: "b", snapshot_count: 1, tools_json: JSON.stringify({ s: [["read", 80]], io: [["read", 2, 2, 600]] }) }),
  ])
  assert.deepEqual(result.tools, {
    schema: [
      { id: "read", sessions: 2, estimatedTokens: 180 },
      { id: "bash", sessions: 1, estimatedTokens: 50 },
    ],
    io: [{ name: "read", sessions: 2, calls: 5, results: 5, estimatedTokens: 1_500 }, { name: "bash", sessions: 1, calls: 1, results: 1, estimatedTokens: 400 }],
  })
  assert.equal(result.tools!.schema[0]!.estimatedTokens, 180, "20 snapshots of session a did not multiply its 100 tokens")
})

test("tool totals sort by tokens descending, then by name, and are bounded by topN", () => {
  const tools = JSON.stringify({ s: [["zzz", 10], ["aaa", 10], ["mmm", 50]], io: [["zzz", 1, 1, 10], ["aaa", 1, 1, 10]] })
  const result = stats([row({ tools_json: tools })], { topN: 2 })
  assert.deepEqual(result.tools!.schema.map(tool => tool.id), ["mmm", "aaa"], "ties break by id")
  assert.deepEqual(result.tools!.io.map(entry => entry.name), ["aaa", "zzz"], "ties break by name")
})

test("malformed tools_json is ignored, never fatal, and the session still counts", () => {
  const malformed = ["not json", "null", "{}", '{"s":"nope","io":{}}', '{"s":[["ok",5],"bare",["short"],["x","not-a-number",1]],"io":[["ok",1],"",[1,2,3,4]]}']
  for (const tools_json of malformed) {
    const result = stats([row({ tools_json })])
    assert.equal(result.totals.sessions, 1, `session counted for tools_json ${tools_json}`)
    assert.ok(Number.isFinite(result.totals.snapshots))
  }
  assert.equal("tools" in stats([row({ tools_json: "not json" })]), false)
  // A mix of well- and ill-formed entries keeps only the well-formed ones.
  const mixed = stats([row({ tools_json: '{"s":[["ok",5],"bare",["short"]],"io":[["ok",1,1,7],[1,2,3,4]]}' })])
  assert.deepEqual(mixed.tools, { schema: [{ id: "ok", sessions: 1, estimatedTokens: 5 }], io: [{ name: "ok", sessions: 1, calls: 1, results: 1, estimatedTokens: 7 }] })
})

test("non-numeric row fields degrade to zero instead of producing NaN", () => {
  const corrupt = row({
    snapshot_count: Number.NaN,
    latest_estimated_input_tokens: undefined as never,
    peak_estimated_input_tokens: Number.POSITIVE_INFINITY,
    last_active_at: "soon" as never,
    usage_input: Number.NaN,
    usage_captured_at: 5,
  })
  const result = stats([corrupt])
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, "the payload must survive JSON round-trip unchanged (no NaN, Infinity, or undefined)")
  assert.equal(result.totals.snapshots, 0)
  assert.equal(result.context.avgLatestEstimatedInputTokens, 0)
  assert.equal(result.context.peakEstimatedInputTokens, 0)
  assert.equal(result.sessions.length, 1)
  assert.equal(result.sessions[0]!.lastActiveAt, 0)
  expectValid("corrupt-row aggregate", statsSchema, result)
})

test("capture timestamps span the earliest first capture and the latest last capture, ignoring zeros", () => {
  const result = stats([
    row({ session_id: "a", first_captured_at: 500, last_captured_at: 2_000 }),
    row({ session_id: "b", first_captured_at: 0, last_captured_at: 0 }),
    row({ session_id: "c", first_captured_at: 900, last_captured_at: 7_000 }),
  ])
  assert.equal(result.totals.firstCapturedAt, 500)
  assert.equal(result.totals.lastCapturedAt, 7_000)
  const none = stats([row({ first_captured_at: 0, last_captured_at: 0 })])
  assert.equal("firstCapturedAt" in none.totals, false)
  assert.equal("lastCapturedAt" in none.totals, false)
})

test("newest sessions list sorts by activity (ties by id) and maps each session's directory", () => {
  const result = stats(
    [
      row({ session_id: "b", location_key: "/work/b", last_active_at: 100 }),
      row({ session_id: "a", location_key: "/work/a", last_active_at: 100 }),
      row({ session_id: "c", location_key: "/work/c", last_active_at: 300, model_variant: "high" }),
      row({ session_id: "d", location_key: "/work/unknown", last_active_at: 200 }),
    ],
    { directoryOfLocation: new Map([["/work/a", "/work/a"], ["/work/b", "/work/b"], ["/work/c", "/work/c"]]) },
  )
  assert.deepEqual(result.sessions.map(session => [session.sessionID, session.directory]), [
    ["c", "/work/c"],
    ["d", ""],
    ["a", "/work/a"],
    ["b", "/work/b"],
  ])
  assert.deepEqual(result.sessions[0]!.model, { providerID: "anthropic", id: "claude-sonnet-4-5", variant: "high" })
  assert.deepEqual(result.sessions[1]!.model, { providerID: "anthropic", id: "claude-sonnet-4-5" }, "a null variant is omitted, not null")
  assert.equal(result.sessions[0]!.snapshotCount, 3)
  assert.equal(result.sessions[0]!.latestEstimatedInputTokens, 30_000)
})

test("the location table and retention figures are passed through", () => {
  const locations = [{ directory: "/work/a", sessions: 2, snapshots: 5, lastActiveAt: 9 }]
  const result = stats([row({ snapshot_count: 4 }), row({ session_id: "b", snapshot_count: 6 })], { locations, locationCount: 7 })
  assert.deepEqual(result.locations, locations)
  assert.equal(result.totals.locations, 7)
  assert.deepEqual(result.retention, { byteBudgetBytes: budgets.byteBudgetBytes, maxAgeMs: budgets.maxAgeMs, maxSessionsPerLocation: 50, sessions: 2, snapshots: 10 })
})

test("unavailableGlobalStats is the zeroed aggregate with a fixed reason code", () => {
  const result = unavailableGlobalStats("disabled", budgets, 1_234)
  assert.equal(result.available, false)
  assert.equal(result.reason, "disabled")
  assert.equal(result.generatedAt, 1_234)
  assert.equal(result.totals.sessions, 0)
  assert.deepEqual(result.sessions, [])
  assert.equal(result.notes, GLOBAL_STATS_NOTES)
  assert.deepEqual(result.retention, { byteBudgetBytes: budgets.byteBudgetBytes, maxAgeMs: budgets.maxAgeMs, maxSessionsPerLocation: 50, sessions: 0, snapshots: 0 })
})

test("every aggregate shape this module can produce validates against the RPC stats schema", () => {
  // The wire types are hand-kept in lockstep with the schema; this is where
  // that lockstep is actually enforced for the aggregate.
  const variants: GlobalStatsPayload[] = [
    stats([]),
    stats([row()]),
    stats([row({ model_variant: "high", usage_captured_at: 1, usage_input: 1, tools_json: '{"s":[["read",1]],"io":[["read",1,1,1]]}' })]),
    unavailableGlobalStats("query-failed", budgets, 1),
    unavailableGlobalStats("disabled", budgets, 1),
  ]
  for (const [index, variant] of variants.entries()) expectValid(`stats variant ${index}`, statsSchema, variant)
})

test("regression: an error-only session (no snapshot, no model) is stored but never a context sample", () => {
  const errorOnly = row({
    session_id: "ses_boom",
    agent: "",
    model_provider: "",
    model_id: "",
    snapshot_count: 0,
    first_captured_at: 0,
    last_captured_at: 0,
    latest_estimated_input_tokens: 0,
    peak_estimated_input_tokens: 0,
    last_active_at: 9_999,
  })
  const result = stats([row({ latest_estimated_input_tokens: 30_000 }), errorOnly])
  expectValid("stats with an error-only row", statsSchema, result)
  assert.equal(result.totals.sessions, 2, "both rows are stored")
  assert.equal(result.context.sessionsWithSnapshots, 1)
  assert.equal(result.context.avgLatestEstimatedInputTokens, 30_000, "the error-only row does not dilute the average")
  assert.deepEqual(result.context.perModel.map(model => model.id), ["claude-sonnet-4-5"], "no empty model bucket")
  assert.deepEqual(result.sessions.map(session => session.sessionID), ["ses_a"], "the newest list only shows captured sessions")
})

test("directories are looked up by location key, so one session id in two locations keeps both directories", () => {
  const result = stats(
    [row({ location_key: "/work/one", last_active_at: 2 }), row({ location_key: "/work/two", last_active_at: 1 })],
    { directoryOfLocation: new Map([["/work/one", "/work/one"], ["/work/two", "/work/two"]]) },
  )
  assert.deepEqual(result.sessions.map(session => session.directory), ["/work/one", "/work/two"])
})

import test from "node:test"
import assert from "node:assert/strict"
import { buildReportPayload } from "../../src/session/report.ts"
import { fixtureAnalysis, fixtureReport } from "../support/fixtures.ts"

function analysisAt(tokens: number, at: number) {
  const base = fixtureAnalysis()
  return { ...base, capturedAt: at, totals: { ...base.totals, estimatedInputTokens: tokens } }
}

test("payload carries the latest snapshot and derived shares", () => {
  const payload = fixtureReport()
  assert.equal(payload.version, 1)
  assert.equal(payload.sessionID, "ses_test")
  const shares = payload.totals.systemShare + payload.totals.messageShare + payload.totals.toolShare
  assert.ok(Math.abs(shares - 1) < 0.001)
  assert.ok(payload.totals.systemTokens >= 0)
})

test("history keeps the newest snapshots, bounded by maxHistoryPoints", () => {
  const snapshots = Array.from({ length: 12 }, (_, i) => analysisAt((i + 1) * 100, i + 1))
  const payload = buildReportPayload({
    analysis: snapshots[snapshots.length - 1]!,
    snapshots,
    retention: { maxSessions: 50, maxSnapshotsPerSession: 20, sessionsTracked: 1, snapshotsForSession: snapshots.length },
    errors: { hookErrorCount: 0 },
    reported: {
      available: false,
      contextWindowSource: "none",
      notes: [],
    },
    maxHistoryPoints: 5,
  })
  assert.equal(payload.history.length, 5)
  assert.equal(payload.history[0]!.estimatedInputTokens, 800)
  assert.equal(payload.history[4]!.estimatedInputTokens, 1200)
})

test("errors and retention pass through untouched", () => {
  const payload = buildReportPayload({
    analysis: fixtureAnalysis(),
    snapshots: [fixtureAnalysis()],
    retention: { maxSessions: 10, maxSnapshotsPerSession: 4, sessionsTracked: 2, snapshotsForSession: 1 },
    errors: { hookErrorCount: 3, lastErrorAt: 42, lastErrorCode: "analysis-failed" },
    reported: { available: false, contextWindowSource: "none", notes: [] },
  })
  assert.deepEqual(payload.retention, { maxSessions: 10, maxSnapshotsPerSession: 4, sessionsTracked: 2, snapshotsForSession: 1 })
  assert.equal(payload.errors.hookErrorCount, 3)
  assert.equal(payload.errors.lastErrorCode, "analysis-failed")
})

test("reported section is carried verbatim and never rescales estimates", () => {
  const payload = fixtureReport()
  assert.equal(payload.reported.available, true)
  assert.equal(payload.reported.cumulative?.source, "session.context-sum")
  // Estimates unchanged by reported numbers: totals come from the analysis.
  assert.equal(payload.totals.estimatedInputTokens, payload.history[payload.history.length - 1]!.estimatedInputTokens)
})

// ---------------------------------------------------------------------------
// derived shares and the history window
// ---------------------------------------------------------------------------

test("shares are fractions of the estimated total, rounded to four decimals, and zero for a zero total", () => {
  const analysisAtTokens = (systemTokens: number, messageTokens: number, toolTokens: number) => ({
    ...fixtureAnalysis(),
    totals: { estimatedInputTokens: systemTokens + messageTokens + toolTokens, systemTokens, messageTokens, toolTokens },
  })
  const payload = (analysis: ReturnType<typeof analysisAtTokens>) => buildReportPayload({ analysis, snapshots: [analysis], retention: { maxSessions: 1, maxSnapshotsPerSession: 1, sessionsTracked: 1, snapshotsForSession: 1 }, errors: { hookErrorCount: 0 }, reported: { available: false, contextWindowSource: "none", notes: [] } })
  assert.deepEqual(payload(analysisAtTokens(1, 1, 2)).totals, { estimatedInputTokens: 4, systemTokens: 1, messageTokens: 1, toolTokens: 2, systemShare: 0.25, messageShare: 0.25, toolShare: 0.5 })
  assert.deepEqual(payload(analysisAtTokens(1, 1, 1)).totals.systemShare, 0.3333, "rounded, not a repeating float")
  assert.deepEqual(
    (({ systemShare, messageShare, toolShare }) => ({ systemShare, messageShare, toolShare }))(payload(analysisAtTokens(0, 0, 0)).totals),
    { systemShare: 0, messageShare: 0, toolShare: 0 },
    "no division by zero",
  )
})

test("the history window keeps the newest eight points by default", () => {
  const snapshots = Array.from({ length: 12 }, (_, index) => analysisAt((index + 1) * 100, index + 1))
  const payload = buildReportPayload({ analysis: snapshots[11]!, snapshots, retention: { maxSessions: 1, maxSnapshotsPerSession: 20, sessionsTracked: 1, snapshotsForSession: 12 }, errors: { hookErrorCount: 0 }, reported: { available: false, contextWindowSource: "none", notes: [] } })
  assert.equal(payload.history.length, 8)
  assert.deepEqual(payload.history.map(point => point.estimatedInputTokens), [500, 600, 700, 800, 900, 1000, 1100, 1200], "the newest eight, oldest first")
  assert.equal(buildReportPayload({ analysis: snapshots[11]!, snapshots, retention: { maxSessions: 1, maxSnapshotsPerSession: 20, sessionsTracked: 1, snapshotsForSession: 12 }, errors: { hookErrorCount: 0 }, reported: { available: false, contextWindowSource: "none", notes: [] }, maxHistoryPoints: 0 }).history.length, 1, "the window never drops below one point")
})

test("the payload mirrors the analysis verbatim: no field is recomputed or rescaled", () => {
  const analysis = fixtureAnalysis()
  const payload = fixtureReport({ analysis })
  for (const key of ["sessionID", "agent", "model", "capturedAt", "scope", "estimation", "system", "messages", "tools", "limits"] as const) {
    assert.deepEqual(payload[key], analysis[key], key)
  }
  assert.deepEqual(payload.totals.estimatedInputTokens, analysis.totals.estimatedInputTokens)
})

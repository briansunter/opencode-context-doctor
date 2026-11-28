import test from "node:test"
import assert from "node:assert/strict"
import { buildReported, findContextWindow } from "../../src/session/enrich.ts"
import { USAGE_NOTES, emptySessionUsage } from "../../src/session/usage.ts"
import { fixtureModels } from "../support/fixtures.ts"

test("findContextWindow matches by canonical modelID or effective id", () => {
  assert.equal(findContextWindow(fixtureModels() as never, { providerID: "anthropic", id: "claude-sonnet-4-5" }), 200_000)
  assert.equal(findContextWindow([{ id: "eff", modelID: "canonical", providerID: "p", limit: { context: 1 } }], { providerID: "p", id: "canonical" }), 1)
  assert.equal(findContextWindow(fixtureModels() as never, { providerID: "anthropic", id: "missing" }), undefined)
  assert.equal(findContextWindow([], { providerID: "anthropic", id: "claude-sonnet-4-5" }), undefined)
  assert.equal(
    findContextWindow([{ id: "x", modelID: "x", providerID: "p", limit: { context: 0 } }], { providerID: "p", id: "x" }),
    undefined,
  )
})

function durable() {
  return {
    steps: 2,
    total: { input: 190_000, output: 2_100, reasoning: 400, cacheRead: 165_000, cacheWrite: 7_000 },
    last: {
      tokens: { input: 100_000, output: 900, reasoning: 100, cacheRead: 85_000, cacheWrite: 3_000 },
      createdAt: 1_700_000_200_000,
      model: "anthropic/claude-sonnet-4-5",
    },
  }
}

test("buildReported prefers live cumulative usage and marks it ephemeral", () => {
  const usage = {
    ...emptySessionUsage(),
    live: {
      tokens: { input: 300_000, output: 5_000, reasoning: 100, cacheRead: 50_000, cacheWrite: 9_000 },
      capturedAt: 1_700_000_900_000,
      source: "session.usage.updated" as const,
      ephemeral: true as const,
    },
  }
  const reported = buildReported({ estimatedInputTokens: 120_000, usage, durable: durable(), contextWindowTokens: 200_000, usageNotes: USAGE_NOTES })
  assert.equal(reported.available, true)
  assert.equal(reported.cumulative?.source, "session.usage.updated")
  assert.equal(reported.cumulative?.ephemeral, true)
  assert.equal(reported.cumulative?.tokens.input, 300_000)
  // No reported utilization is computed at all: the latest reply may be from a
  // different model than the snapshot and provider cache accounting differs.
  assert.equal("utilizationReportedPct" in reported, false)
  assert.equal(reported.utilizationEstimatedPct, 60)
  assert.ok(reported.notes.some(note => note.includes("live cumulative total")))
  assert.ok(reported.notes.some(note => note.includes("not single-request context-window occupancy")))
  assert.ok(reported.notes.some(note => note.includes("shown raw without a utilization percentage")))
})

test("buildReported falls back to the durable per-step sum", () => {
  const reported = buildReported({
    estimatedInputTokens: 50_000,
    usage: emptySessionUsage(),
    durable: durable(),
    contextWindowTokens: 200_000,
    usageNotes: USAGE_NOTES,
  })
  assert.equal(reported.available, true)
  assert.equal(reported.cumulative?.source, "session.context-sum")
  assert.equal(reported.cumulative?.ephemeral, false)
  assert.equal(reported.cumulative?.tokens.input, 190_000)
  assert.equal(reported.durableSteps, 2)
  assert.equal(reported.lastStep?.model, "anthropic/claude-sonnet-4-5")
  // Last-step tokens are shown raw; no reported utilization is derived from them.
  assert.equal("utilizationReportedPct" in reported, false)
  assert.ok(reported.notes.some(note => note.includes("durable per-step sum")))
})

test("buildReported degrades cleanly with nothing available", () => {
  const reported = buildReported({
    estimatedInputTokens: 50_000,
    usage: emptySessionUsage(),
    durable: { steps: 0, total: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 } },
    contextWindowTokens: undefined,
    usageNotes: USAGE_NOTES,
  })
  assert.equal(reported.available, false)
  assert.equal(reported.cumulative, undefined)
  assert.equal(reported.utilizationEstimatedPct, undefined)
  assert.equal(reported.contextWindowSource, "none")
  assert.ok(reported.notes.some(note => note.includes("Context-window limit unavailable")))
})

test("auxiliary records ride along without joining the totals", () => {
  const usage = {
    live: {
      tokens: { input: 10, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      capturedAt: 2_000,
      source: "session.usage.updated" as const,
      ephemeral: true as const,
    },
    auxiliary: [{ source: "title", capturedAt: 1_000, tokens: { input: 999, output: 99, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }],
  }
  const reported = buildReported({ estimatedInputTokens: 10, usage, durable: durable(), contextWindowTokens: 1_000, usageNotes: USAGE_NOTES })
  assert.equal(reported.cumulative?.tokens.input, 10)
  assert.equal(reported.auxiliary?.[0]?.source, "title")
  assert.equal(reported.auxiliary?.[0]?.tokens.input, 999)
})

// ---------------------------------------------------------------------------
// utilization math and note selection
// ---------------------------------------------------------------------------

test("utilization is the estimate over the registry window, to one decimal, and is never clamped", () => {
  const utilization = (estimatedInputTokens: number, contextWindowTokens: number | undefined) =>
    buildReported({ estimatedInputTokens, usage: emptySessionUsage(), durable: durable(), contextWindowTokens, usageNotes: USAGE_NOTES }).utilizationEstimatedPct
  assert.equal(utilization(1, 3), 33.3)
  assert.equal(utilization(2, 3), 66.7)
  assert.equal(utilization(50_000, 200_000), 25)
  assert.equal(utilization(0, 200_000), 0)
  assert.equal(utilization(1, 1_000_000), 0, "rounds to 0.0 rather than a tiny fraction")
  assert.equal(utilization(150, 100), 150, "an estimate above the window is reported as is, not clamped to 100")
  assert.equal(utilization(50_000, undefined), undefined)
})

test("notes say exactly which source was used and what is missing", () => {
  const base = { usageNotes: USAGE_NOTES }
  const nothing = buildReported({ ...base, estimatedInputTokens: 1, usage: emptySessionUsage(), durable: { steps: 0, total: zero }, contextWindowTokens: undefined })
  assert.deepEqual(nothing.notes.slice(USAGE_NOTES.length), [
    "Cumulative session totals span every request in the session; they are not single-request context-window occupancy, so no utilization percentage is derived from them.",
    "Context-window limit unavailable from the model registry; utilization not computed.",
  ])
  const everything = buildReported({
    ...base,
    estimatedInputTokens: 1,
    usage: { auxiliary: [], live: { tokens: zero, capturedAt: 9, source: "session.usage.updated", ephemeral: true } },
    durable: durable(),
    contextWindowTokens: 200_000,
  })
  assert.equal(everything.notes.length, USAGE_NOTES.length + 3, "no 'unavailable' note when the window is known")
  assert.ok(everything.notes.includes("Using the live cumulative total from session.usage.updated (ephemeral)."))
  assert.ok(!everything.notes.some(note => note.includes("has not been observed")), "the durable-fallback note is not added when live usage was used")
  // The input notes are copied, never mutated in place.
  assert.deepEqual(USAGE_NOTES, [...USAGE_NOTES])
  assert.equal(everything.notes[0], USAGE_NOTES[0])
})

const zero = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

/**
 * Plain-text report / list / stats rendering (src/dashboard/text-report.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { formatListLines, formatReportLines, formatSessionSummaryLine, formatStatsLines, isHeadingLine } from "../../src/dashboard/text-report.ts"
import { fixtureReport, fixtureStats } from "../support/fixtures.ts"

test("detailed mode renders every section", () => {
  const lines = formatReportLines(fixtureReport())
  const text = lines.join("\n")
  for (const section of [
    "ESTIMATED INPUT",
    "SYSTEM PROMPT",
    "MESSAGE CATEGORIES",
    "MESSAGES BY ROLE",
    "MESSAGES BY PART TYPE",
    "TOOL SCHEMAS",
    "TOOL I/O IN TRANSCRIPT",
    "REPORTED USAGE",
    "RETENTION & ERRORS",
    "LIMITS",
  ]) {
    assert.ok(text.includes(section), `missing section ${section}`)
  }
  assert.ok(text.includes("##########")) // bar chart present
})

test("short mode stays compact with bars, categories, and reported totals", () => {
  const report = fixtureReport()
  const lines = formatReportLines(report, { mode: "short" })
  const text = lines.join("\n")
  assert.ok(text.includes("ESTIMATED INPUT"))
  assert.ok(text.includes("MESSAGE CATEGORIES"))
  assert.ok(text.includes("REPORTED USAGE"))
  assert.ok(!text.includes("MESSAGES BY ROLE"))
  assert.ok(!text.includes("SNAPSHOT HISTORY"))
  assert.ok(lines.length < 30, `short mode should be short, got ${lines.length} lines`)
})

test("tools mode focuses on schema footprint and transcript io", () => {
  const lines = formatReportLines(fixtureReport(), { mode: "tools" })
  const text = lines.join("\n")
  assert.ok(text.includes("TOOL SCHEMAS"))
  assert.ok(text.includes("TOOL I/O IN TRANSCRIPT"))
  assert.ok(text.includes("github_create_issue"))
  assert.ok(text.includes("subset of the messages total"))
  assert.ok(!text.includes("MESSAGES BY ROLE"))
})

test("lastN bounds the history section", () => {
  const report = fixtureReport()
  const many = {
    ...report,
    history: Array.from({ length: 20 }, (_, i) => ({ ...report.history[0]!, capturedAt: 1_000 + i })),
  }
  const text = formatReportLines(many, { lastN: 3 }).join("\n")
  const historyCount = text.split("\n").filter(line => line.match(/^\s{2}\d{2}:\d{2}:\d{2}\s+\d/)).length
  assert.equal(historyCount, 3)
})

test("rendered output never contains NaN, undefined, or raw markers", () => {
  const report = fixtureReport()
  for (const options of [{}, { mode: "short" as const }, { mode: "tools" as const }, { mode: "detailed" as const, lastN: 2 }]) {
    const text = formatReportLines(report, options).join("\n")
    assert.ok(!text.includes("NaN"), `NaN leaked in ${JSON.stringify(options)}`)
    assert.ok(!text.includes("undefined"), `undefined leaked in ${JSON.stringify(options)}`)
    assert.ok(!text.includes("SECRET-RAW-CONTENT"), `raw content leaked in ${JSON.stringify(options)}`)
  }
})

test("session summary lines are single-line and informative", () => {
  const report = fixtureReport()
  const line = formatSessionSummaryLine({
    sessionID: "ses_x",
    agent: "build",
    model: report.model,
    snapshotCount: 3,
    lastCapturedAt: 1_700_000_000_000,
    lastEstimatedInputTokens: 123_456,
    lastMessageCount: 12,
    hookErrorCount: 1,
    lastActiveAt: 1,
  })
  assert.ok(!line.includes("\n"))
  assert.ok(line.includes("123k")) // compact formatting in summary lines
  assert.ok(line.includes("1 err"))
})

test("heading detection is stable for the renderer", () => {
  assert.equal(isHeadingLine("── LIMITS"), true)
  assert.equal(isHeadingLine("  - some limit"), false)
})

// ---------------------------------------------------------------------------
// session list
// ---------------------------------------------------------------------------

test("the session list explains an empty tracker and summarizes populated ones, one line each", () => {
  assert.deepEqual(formatListLines({ sessions: [] }), [
    "Context Doctor · tracked sessions (this location)",
    "  none yet - snapshots are taken when the agent loop assembles context",
  ])
  const summary = (sessionID: string, hookErrorCount: number) => ({
    sessionID,
    agent: "build",
    model: { providerID: "anthropic", id: "claude-sonnet-4-5" },
    snapshotCount: 3,
    lastCapturedAt: 1_700_000_000_000,
    lastEstimatedInputTokens: 123_456,
    lastMessageCount: 12,
    hookErrorCount,
    lastActiveAt: 1,
  })
  const lines = formatListLines({ sessions: [summary("ses_a", 0), summary("ses_b", 2)] })
  assert.equal(lines[0], "Context Doctor · tracked sessions (this location)")
  assert.equal(lines[1], "  ses_a · build · 22:13:20 · 123k tok est · 12 msg · 3 snap")
  assert.equal(lines[2], "  ses_b · build · 22:13:20 · 123k tok est · 12 msg · 3 snap · 2 err", "hook errors are visible per session")
  for (const line of lines) assert.ok(!line.includes("\n") && !/NaN|undefined/.test(line))
})

// ---------------------------------------------------------------------------
// all-sessions statistics
// ---------------------------------------------------------------------------

test("an unavailable aggregate says why and what still works", () => {
  const lines = formatStatsLines({ ...fixtureStats(), available: false, reason: "busy-timeout" })
  assert.deepEqual(lines, [
    "Context Doctor · all sessions (cross-location aggregate)",
    "",
    "── UNAVAILABLE",
    "  reason: busy-timeout",
    "  per-session reports continue to work from memory; disk persistence is not active.",
    "",
  ])
  assert.equal(formatStatsLines({ ...fixtureStats(), available: false, reason: undefined }).find(line => line.includes("reason")), "  reason: unknown", "a missing reason is still labeled")
})

test("an available aggregate renders every section, with counts that match the payload", () => {
  const stats = fixtureStats()
  const lines = formatStatsLines(stats)
  const text = lines.join("\n")
  for (const section of [
    "── ESTIMATED CONTEXT (per-session latest snapshot; NEVER summed as consumption)",
    "── REPORTED USAGE TOTALS (latest cumulative per session - not estimates)",
    "── TOOLS ACROSS SESSIONS (each session's latest retained context only)",
    "── NEWEST SESSIONS (top 2)",
    "── LOCATIONS",
    "── RETENTION",
    "── SCOPE & LIMITS",
  ]) {
    assert.ok(text.includes(section), `missing section ${section}`)
  }
  assert.ok(lines[0] === "Context Doctor · all sessions (cross-location aggregate)")
  assert.ok(text.includes("coverage: captured sessions across 2 locations"), "plural for several locations")
  assert.ok(text.includes("avg latest context"), "the average is labeled as per-session latest context")
  assert.ok(text.includes("anthropic/claude-sonnet-4-5") && text.includes("openai/gpt-5"), "per-model rows")
  assert.ok(text.includes("read"), "tool rows")
  assert.ok(text.includes("#ws") === false, "no workspace suffix unless one is present")
  // Every note is carried verbatim: the coverage caveats are the point of this view.
  for (const note of stats.notes) assert.ok(lines.includes(`  - ${note}`))
  assert.ok(!/NaN|undefined/.test(text))
})

test("optional sections disappear when the payload has no usage or tools, and bytes format at their boundaries", () => {
  const bare = { ...fixtureStats(), usage: undefined, tools: undefined }
  delete (bare as { usage?: unknown }).usage
  delete (bare as { tools?: unknown }).tools
  let text = formatStatsLines(bare).join("\n")
  assert.ok(!text.includes("REPORTED USAGE TOTALS") && !text.includes("TOOLS ACROSS SESSIONS"))

  const payloadBytes = (value: number) => formatStatsLines({ ...bare, totals: { ...bare.totals, payloadBytes: value } }).find(line => line.includes("on-disk payloads"))!
  assert.match(payloadBytes(999), /999 B$/)
  assert.match(payloadBytes(1_024), /1\.0 KB$/)
  assert.match(payloadBytes(5 * 1024 * 1024), /5\.0 MB$/)
  assert.match(payloadBytes(0), /0 B$/)
})

test("a single location is singular, workspaces are shown when present, and retention is in hours", () => {
  const stats = fixtureStats({
    totals: { ...fixtureStats().totals, locations: 1 },
    locations: [{ directory: "/work/project", workspaceID: "ws-7", sessions: 1, snapshots: 2, lastActiveAt: 1_700_000_000_000 }],
    retention: { ...fixtureStats().retention, maxAgeMs: 90 * 60 * 1000 },
  })
  const text = formatStatsLines(stats).join("\n")
  assert.ok(text.includes("coverage: captured sessions across 1 location · "), "singular for one location")
  assert.ok(text.includes("/work/project #ws-7 · 1 sessions · 2 snapshots · active 22:13:20"), "workspace discriminator and activity clock")
  assert.ok(text.includes("max age 2h"), "90 minutes rounds to 2h (the display unit is hours)")
  assert.ok(text.includes("byte budget 32.0 MB"), "the byte budget is rendered in human units")
})

test("empty sessions and locations lists omit their sections instead of printing bare headers", () => {
  const text = formatStatsLines({ ...fixtureStats(), sessions: [], locations: [] }).join("\n")
  assert.ok(!text.includes("NEWEST SESSIONS"))
  assert.ok(!text.includes("── LOCATIONS"))
  assert.ok(text.includes("── RETENTION"), "the sections that do not depend on lists remain")
})

test("tool sections distinguish an empty schema list from an empty I/O list", () => {
  const schemaOnly = formatStatsLines({ ...fixtureStats(), tools: { schema: fixtureStats().tools!.schema, io: [] } }).join("\n")
  assert.ok(schemaOnly.includes("  schema footprint:") && !schemaOnly.includes("  transcript I/O:"))
  const ioOnly = formatStatsLines({ ...fixtureStats(), tools: { schema: [], io: fixtureStats().tools!.io } }).join("\n")
  assert.ok(ioOnly.includes("  transcript I/O:") && !ioOnly.includes("  schema footprint:"))
})

// ---------------------------------------------------------------------------
// report branches
// ---------------------------------------------------------------------------

test("detailed mode omits the history section until there is something to compare", () => {
  const single = fixtureReport()
  assert.ok(!formatReportLines(single).join("\n").includes("SNAPSHOT HISTORY"), "one snapshot has no history to show")
  const grown = { ...single, history: [...single.history, { ...single.history[0]!, capturedAt: single.history[0]!.capturedAt + 60_000, estimatedInputTokens: single.history[0]!.estimatedInputTokens + 1_000 }] }
  assert.ok(formatReportLines(grown).join("\n").includes("── SNAPSHOT HISTORY (newest last)"), "two snapshots do")
})

test("limits are de-duplicated across the analysis limits and the usage notes", () => {
  const report = fixtureReport()
  const repeated = report.limits[0]!
  const crowded = { ...report, limits: [repeated, ...report.limits], reported: { ...report.reported, notes: [repeated, ...report.reported.notes] } }
  const text = formatReportLines(crowded).join("\n")
  assert.equal(text.split(`  - ${repeated}`).length - 1, 1, "a note shared by both lists is printed once")
})

test("reported usage: missing, durable, live, auxiliary, and an unknown context window are each labeled", () => {
  const report = fixtureReport()
  const none = formatReportLines({ ...report, reported: { available: false, contextWindowSource: "none", notes: [] } }).join("\n")
  assert.ok(none.includes("session total: no provider-reported usage available yet"))
  assert.ok(none.includes("context window: unavailable from the model registry"))

  const live = formatReportLines({
    ...report,
    reported: {
      ...report.reported,
      cumulative: { tokens: report.reported.cumulative!.tokens, capturedAt: 1, source: "session.usage.updated", ephemeral: true },
      auxiliary: [{ source: "compaction", capturedAt: 1, tokens: { input: 5, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0 } }],
    },
  }).join("\n")
  assert.ok(live.includes("ephemeral (live event)"), "live usage is labeled ephemeral")
  assert.ok(live.includes("auxiliary (compaction, never summed): in 5 · out 1"), "auxiliary usage is listed apart from totals")
  assert.ok(live.includes("durable per-step records found: 2"))
})

test("lastN never yields an empty history when it exceeds the points available", () => {
  const report = fixtureReport()
  const many = { ...report, history: Array.from({ length: 5 }, (_, index) => ({ ...report.history[0]!, capturedAt: 1_000 + index, estimatedInputTokens: 1_000 * (index + 1) })) }
  const text = formatReportLines(many, { lastN: 50 }).join("\n")
  const historyRows = text.split("\n").filter(line => /^\s{2}\d{2}:\d{2}:\d{2}\s+\d/.test(line))
  assert.equal(historyRows.length, 5, "all five points are shown")
  assert.ok(text.includes("· last 5"))
})

test("retention and error bookkeeping is rendered, including the last error", () => {
  const report = fixtureReport()
  const errored = formatReportLines({ ...report, errors: { hookErrorCount: 3, lastErrorAt: 1_700_000_000_000, lastErrorCode: "analysis-failed" } }).join("\n")
  assert.ok(errored.includes(`sessions tracked ${report.retention.sessionsTracked}/${report.retention.maxSessions}`))
  assert.ok(errored.includes("hook errors 3"))
  assert.ok(errored.includes("last hook error: 2023-11-14 22:13:20Z - analysis-failed"), "only the fixed code is shown, never message text")
  assert.ok(formatReportLines({ ...report, errors: { hookErrorCount: 1 } }).join("\n").includes("hook errors 1"))
})

test("the tools report says when the transcript carries no tool I/O", () => {
  const report = fixtureReport()
  const quiet = { ...report, tools: { ...report.tools, io: { ...report.tools.io, totalCalls: 0, totalResults: 0, estimatedTokens: 0, ranked: [] } } }
  const text = formatReportLines(quiet, { mode: "tools" }).join("\n")
  assert.ok(text.includes("  0 calls · 0 results · estimated 0 tok"))
  assert.ok(text.includes("  no tool-call or tool-result parts in the current context"))
  assert.ok(!text.includes("  read "), "no per-tool rows")
})

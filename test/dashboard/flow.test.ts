/**
 * The /context-doctor command flow (src/dashboard/flow.ts): argument routing,
 * the session picker, and how each failure surfaces (alert vs. toast).
 * Pure - fakes only, no renderer, no OpenTUI.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { runContextDoctor, type ContextDoctorRpcLike, type ReportFlowDeps } from "../../src/dashboard/flow.ts"
import { parseReportArgs, type FormatOptions } from "../../src/dashboard/args.ts"
import { sessionDialogPlan } from "../../src/dashboard/dashboard.ts"
import type { GlobalStatsPayload, ListPayload, ReportPayload } from "../../src/types.ts"
import { fixtureReport, fixtureStats } from "../support/fixtures.ts"

interface RenderedCall {
  report: ReportPayload
  options: FormatOptions
}

interface DepsOverrides {
  currentSessionID?: string
  report?: ReportPayload
  list?: ListPayload
  stats?: GlobalStatsPayload
  statsError?: unknown
  error?: unknown
}

function makeDeps(overrides: DepsOverrides = {}) {
  const calls: {
    list: number
    report: string[]
    stats: number
    selected: unknown
    selectedPickerOptions: unknown
    alerts: string[]
    toasts: string[]
    rendered: RenderedCall[]
    renderedStats: GlobalStatsPayload[]
  } = { list: 0, report: [], stats: 0, selected: undefined, selectedPickerOptions: undefined, alerts: [], toasts: [], rendered: [], renderedStats: [] }

  const rpc: ContextDoctorRpcLike = {
    list: async () => {
      calls.list += 1
      if (overrides.list === undefined) throw new Error("list not expected in this flow")
      return overrides.list
    },
    report: async sessionID => {
      calls.report.push(sessionID)
      if (overrides.error) throw overrides.error
      if (overrides.report === undefined) throw new Error("report not expected in this flow")
      return overrides.report
    },
    stats: async () => {
      calls.stats += 1
      if (overrides.statsError !== undefined) throw overrides.statsError
      return overrides.stats ?? fixtureStats()
    },
  }

  const deps: ReportFlowDeps = {
    rpc,
    currentSessionID: () => overrides.currentSessionID,
    dialog: {
      select: async <T,>(options: { options: readonly { value: T }[] }) => {
        calls.selectedPickerOptions = options as unknown
        calls.selected = options.options[0]?.value
        return options.options[0]?.value as T | undefined
      },
      alert: async options => {
        calls.alerts.push(options.message)
      },
    },
    renderReport: (report, options) => {
      calls.rendered.push({ report, options })
    },
    renderStats: stats => {
      calls.renderedStats.push(stats)
    },
    toast: options => calls.toasts.push(options.message),
  }
  return { deps, calls }
}

const summary = (sessionID: string): ListPayload["sessions"][number] => ({
  sessionID,
  agent: "build",
  model: { providerID: "anthropic", id: "claude-sonnet-4-5" },
  snapshotCount: 1,
  lastCapturedAt: 1,
  lastEstimatedInputTokens: 2,
  lastMessageCount: 3,
  hookErrorCount: 0,
  lastActiveAt: 4,
})


test("with a current session the report is fetched and rendered directly", async () => {
  const { deps, calls } = makeDeps({ currentSessionID: "ses_current", report: fixtureReport() })
  await runContextDoctor(deps)
  assert.deepEqual(calls.report, ["ses_current"])
  assert.equal(calls.list, 0)
  assert.equal(calls.rendered.length, 1)
  assert.deepEqual(calls.rendered[0]!.options, {})
})

test("arguments are forwarded: 'tools 5' selects tools mode with lastN and opens the Tools tab", async () => {
  const { deps, calls } = makeDeps({ currentSessionID: "ses_current", report: fixtureReport() })
  await runContextDoctor(deps, "tools 5")
  assert.deepEqual(calls.rendered[0]!.options, { mode: "tools", lastN: 5 })
  const plan = sessionDialogPlan(parseReportArgs("tools 5"))
  assert.equal(plan.initialTabId, "tools")
  assert.equal(plan.lastN, 5)
})

test("'all' renders the cross-location stats view without touching session flow", async () => {
  const { deps, calls } = makeDeps({ currentSessionID: "ses_current", report: fixtureReport() })
  await runContextDoctor(deps, "all")
  assert.equal(calls.stats, 1)
  assert.equal(calls.rendered.length, 0, "session report must not render for the stats view")
  assert.equal(calls.renderedStats.length, 1)
})

test("'stats' is an alias of 'all'; stats failures surface as a toast", async () => {
  const alias = makeDeps({})
  await runContextDoctor(alias.deps, "stats")
  assert.equal(alias.calls.renderedStats.length, 1)

  const failing = makeDeps({ statsError: new Error("database unavailable") })
  await runContextDoctor(failing.deps, "all")
  assert.equal(failing.calls.renderedStats.length, 0)
  assert.match(failing.calls.toasts[0]!, /all-sessions stats/)
})

test("without a current session, an empty tracker alerts and a populated one opens a picker", async () => {
  const empty = makeDeps({ list: { sessions: [] } })
  await runContextDoctor(empty.deps)
  assert.equal(empty.calls.alerts.length, 1)
  assert.equal(empty.calls.rendered.length, 0)

  const populated = makeDeps({ list: { sessions: [summary("ses_picked")] }, report: fixtureReport() })
  await runContextDoctor(populated.deps)
  assert.deepEqual(populated.calls.report, ["ses_picked"])
  assert.equal(populated.calls.rendered.length, 1)
})

test("picker cancellation renders nothing", async () => {
  const custom = makeDeps({ list: { sessions: [summary("ses_x")] } })
  custom.deps.dialog.select = async () => undefined
  await runContextDoctor(custom.deps)
  assert.equal(custom.calls.rendered.length, 0)
  assert.equal(custom.calls.report.length, 0)
})

test("list failures surface as a toast", async () => {
  const failing = makeDeps({ list: { sessions: [] } })
  failing.deps.rpc.list = async () => {
    throw new Error("registry unavailable")
  }
  await runContextDoctor(failing.deps)
  assert.equal(failing.calls.toasts.length, 1)
  assert.match(failing.calls.toasts[0]!, /registry unavailable/)
})

test("unknown_session errors become alerts; other errors become toasts", async () => {
  const unknown = makeDeps({ currentSessionID: "ses_a", error: Object.assign(new Error("no snapshot"), { type: "unknown_session" }) })
  await runContextDoctor(unknown.deps)
  assert.equal(unknown.calls.alerts.length, 1)
  assert.equal(unknown.calls.toasts.length, 0)

  const generic = makeDeps({ currentSessionID: "ses_a", error: new Error("connection refused") })
  await runContextDoctor(generic.deps)
  assert.equal(generic.calls.alerts.length, 0)
  assert.equal(generic.calls.toasts.length, 1)
  assert.match(generic.calls.toasts[0]!, /connection refused/)
})


// ---------------------------------------------------------------------------
// how failures are rendered, and the picker's bounds
// ---------------------------------------------------------------------------

test("error text is taken from an Error, an error-like object, or the value itself", async () => {
  const message = async (error: unknown) => {
    const { deps, calls } = makeDeps({ currentSessionID: "ses_a", error })
    await runContextDoctor(deps)
    return calls.toasts[0] ?? calls.alerts[0]
  }
  assert.equal(await message(new Error("boom")), "Context Doctor: boom")
  assert.equal(await message({ message: "error-like object" }), "Context Doctor: error-like object", "the shape the SDK rejects with")
  assert.equal(await message("plain string"), "Context Doctor: plain string")
  assert.equal(await message({ code: "ECONNREFUSED" }), "Context Doctor: [object Object]", "an object without a message has no useful text")
})

test("a typed unknown_session failure becomes an alert that carries the server's explanation", async () => {
  const { deps, calls } = makeDeps({ currentSessionID: "ses_a", error: Object.assign(new Error("No context snapshot … (location /work/project) yet."), { type: "unknown_session" }) })
  await runContextDoctor(deps)
  assert.deepEqual(calls.toasts, [])
  assert.equal(calls.alerts.length, 1)
  assert.match(calls.alerts[0]!, /^No context snapshot for this session yet\. No context snapshot .*\/work\/project/)
  assert.equal(calls.rendered.length, 0)
})

test("the session picker offers at most 30 sessions, newest first", async () => {
  const sessions = Array.from({ length: 45 }, (_, index) => summary(`ses_${String(index).padStart(2, "0")}`))
  const { deps, calls } = makeDeps({ list: { sessions }, report: fixtureReport() })
  await runContextDoctor(deps)
  const offered = (calls.selectedPickerOptions as unknown as { options: { value: string }[] } | undefined)?.options.map(option => option.value)
  assert.equal(offered?.length, 30, "the list is capped for the picker")
  assert.deepEqual(offered?.slice(0, 3), ["ses_00", "ses_01", "ses_02"], "in the order the server listed them (newest first)")
})

test("the report options are parsed once and handed to the renderer unchanged", async () => {
  const { deps, calls } = makeDeps({ currentSessionID: "ses_a", report: fixtureReport() })
  await runContextDoctor(deps, "  detailed   7  ")
  assert.deepEqual(calls.rendered[0]!.options, { mode: "detailed", lastN: 7 })
})

test("nothing is fetched at all when the command is handed only unknown words", async () => {
  const { deps, calls } = makeDeps({ currentSessionID: "ses_a", report: fixtureReport() })
  await runContextDoctor(deps, "banana")
  assert.deepEqual(calls.rendered[0]!.options, {})
  assert.equal(calls.stats, 0)
})

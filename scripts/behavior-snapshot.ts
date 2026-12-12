/**
 * Behavior snapshot: a deterministic JSON capture of what the plugin and the
 * dashboard produce for fixed, synthetic inputs.
 *
 * It exists to prove a refactor is behavior-preserving. Capture the same
 * snapshot on two revisions and diff them - any difference IS a behavior change:
 *
 *   git worktree add /tmp/base master
 *   bun run snapshot:behavior /tmp/after.json                    # this checkout
 *   bun scripts/behavior-snapshot.ts /tmp/before.json --root /tmp/base
 *   diff /tmp/before.json /tmp/after.json
 *
 * What makes two captures comparable:
 *  - Only pure outputs (view models, plain text, keymap commands, palette) and
 *    the server's RPC payloads are captured: nothing depends on a renderer,
 *    a TTY, or a terminal size beyond the widths listed below.
 *  - The main-thread clock is frozen to a deterministic sequence (a fixed
 *    number of milliseconds per call), ANCHORED AT THE REAL PRESENT. The anchor
 *    matters: the storage worker runs on the real clock and sweeps rows whose
 *    last activity is older than the retention age, so a clock anchored in the
 *    past would make every row expire before it could be hydrated. Timestamps
 *    are normalized in the output, and so are the few byte-size figures that
 *    legitimately vary with the anchor's digits.
 *  - Persistence is a real worker and a real SQLite file in a private
 *    temporary directory, and every wait is a condition wait (never a fixed
 *    sleep), so a slow machine produces the same capture. The flush debounce is
 *    set to its minimum (100 ms instead of the default 1.5 s) so a run takes
 *    well under a second: it changes WHEN rows are written, not WHAT.
 *  - Inputs are synthetic fixtures only. The capture must never contain the
 *    fixtures' marked raw secret; that is asserted before anything is written.
 *
 * The script runs against any checkout (`--root`), including revisions that
 * predate the src/ layout, so "before" can be an older revision.
 *
 * Usage: bun scripts/behavior-snapshot.ts [outFile] [--root <directory>]
 */
import { createHash } from "node:crypto"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

// ---------------------------------------------------------------------------
// Arguments and layout
// ---------------------------------------------------------------------------

const args = process.argv.slice(2)

/** Resolves the target checkout and the output file; called inside `main` so refusals are reported as verdict lines. */
function resolveTarget(): { root: string; outFile: string } {
  const rootFlag = args.indexOf("--root")
  const rootValue = rootFlag === -1 ? undefined : args[rootFlag + 1]
  if (rootFlag !== -1 && (rootValue === undefined || rootValue.startsWith("--"))) throw new Error("--root needs a directory")
  // Everything except the `--root <dir>` pair (absent entirely when rootFlag is -1).
  const positional = rootFlag === -1 ? args : [...args.slice(0, rootFlag), ...args.slice(rootFlag + 2)]
  const outFile = positional.find(argument => !argument.startsWith("--")) ?? join(tmpdir(), "context-doctor-behavior.json")
  return { root: resolve(rootValue ?? "."), outFile }
}

/**
 * A dynamically loaded module. Deliberately `any`: the same script must load
 * revisions whose module shapes differ, so nothing about them can be typed
 * here without lying. Everything read from one goes through `call`.
 */
type LooseModule = Record<string, any>

interface Layout {
  readonly index: string
  readonly fixtures: string
  /** Modules merged into one namespace. */
  readonly format: readonly string[]
  readonly dashboard: readonly string[]
  readonly tui: readonly string[]
}

const SRC_LAYOUT: Layout = {
  index: "src/index.ts",
  fixtures: "test/support/fixtures.ts",
  format: ["src/dashboard/format.ts", "src/dashboard/args.ts", "src/dashboard/text-report.ts"],
  dashboard: ["src/dashboard/layout.ts", "src/dashboard/table.ts", "src/dashboard/report-tables.ts", "src/dashboard/dashboard.ts"],
  tui: ["src/dashboard/commands.ts", "src/dashboard/palette.ts"],
}

/** The layout before the src/ restructure (a flat package root). */
const FLAT_LAYOUT: Layout = {
  index: "index.ts",
  fixtures: "fixtures.ts",
  format: ["format.ts"],
  dashboard: ["dashboard.ts"],
  tui: ["tui.tsx"],
}

let root = ""
let layout: Layout = FLAT_LAYOUT

const load = (relative: string): Promise<LooseModule> => import(pathToFileURL(join(root, relative)).href) as Promise<LooseModule>
const loadMerged = (relatives: readonly string[]): Promise<LooseModule> => Promise.all(relatives.map(load)).then(modules => Object.assign({}, ...modules))
/** Calls a dynamically loaded function. */
const call = (fn: unknown, ...values: unknown[]): unknown => (fn as (...args: unknown[]) => unknown)(...values)

// ---------------------------------------------------------------------------
// Frozen clock: must be installed before any plugin module is evaluated
// ---------------------------------------------------------------------------

const realNow = Date.now.bind(Date)
/** A deterministic sequence (7 ms per call) anchored at the real present; see the header. */
let clock = realNow()
Date.now = () => (clock += 7)

/** Waits for a condition on the REAL clock (the plugin's clock is frozen). */
const conditionWait = async (condition: () => boolean | Promise<boolean>, label: string, timeoutMs = 10_000): Promise<void> => {
  const deadline = realNow() + timeoutMs
  while (!(await condition())) {
    if (realNow() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

const WIDTHS = [34, 40, 46, 52, 64, 70, 76, 88, 100, 110, 120, 160, 200, 9999, Number.NaN]

async function main(): Promise<void> {
  const target = resolveTarget()
  root = target.root
  layout = existsSync(join(root, SRC_LAYOUT.index)) ? SRC_LAYOUT : FLAT_LAYOUT
  if (!existsSync(join(root, layout.index))) throw new Error(`not a plugin checkout: ${root} has no ${layout.index}`)
  const [plugin, fixtures, format, dash, tui] = await Promise.all([
    load(layout.index).then(module => module.default as LooseModule),
    load(layout.fixtures),
    loadMerged(layout.format),
    loadMerged(layout.dashboard),
    loadMerged(layout.tui),
  ])
  const { parseReportArgs, formatReportLines, formatListLines, formatStatsLines } = format
  const { dashboardCommands, paletteFrom } = tui
  const { fixtureReport, fixtureStats, RAW_SECRET } = fixtures

  const report: any = fixtureReport()
  const stats: any = fixtureStats()
  const out: Record<string, unknown> = {}

  // --- plain-text rendering and argument parsing ---
  const history12 = { ...report, history: Array.from({ length: 12 }, (_, index) => ({ ...report.history[0], capturedAt: 1_000 + index, estimatedInputTokens: 1_000 * (index + 1) })) }
  out.format = {
    detailed: call(formatReportLines, report),
    short: call(formatReportLines, report, { mode: "short" }),
    tools: call(formatReportLines, report, { mode: "tools" }),
    lastN: call(formatReportLines, history12, { mode: "detailed", lastN: 3 }),
    listEmpty: call(formatListLines, { sessions: [] }),
    list: call(formatListLines, {
      sessions: [
        { sessionID: "ses_x", agent: "build", model: report.model, snapshotCount: 3, lastCapturedAt: 1_700_000_000_000, lastEstimatedInputTokens: 123_456, lastMessageCount: 12, hookErrorCount: 0, lastActiveAt: 1 },
        { sessionID: "ses_y", agent: "plan", model: { providerID: "openai", id: "gpt-5" }, snapshotCount: 1, lastCapturedAt: 1_700_000_100_000, lastEstimatedInputTokens: 9_999, lastMessageCount: 2, hookErrorCount: 2, lastActiveAt: 2 },
      ],
    }),
    stats: call(formatStatsLines, stats),
    statsUnavailable: call(formatStatsLines, { ...stats, available: false, reason: "disabled" }),
  }
  out.args = [undefined, "", "  ", "short", "tools 5", "7", "0", "detailed banana 0", "short tools", "all", "stats", "all 4", "1e3", "999999", "-3"].map(input => call(parseReportArgs, input))

  // --- the view model at every interesting width ---
  const viewModel: Record<string, unknown> = {}
  for (const width of WIDTHS) {
    const l = call(dash.layoutFor, width)
    /** Calls a `(payload, layout)` table builder. */
    const at = (name: string, ...values: unknown[]) => call(dash[name], ...values, l)
    viewModel[`w${String(width)}`] = {
      layout: l,
      tabsSession: call(dash.tabBarRows, dash.SESSION_TABS, "tools", l),
      tabsSessionNarrow: call(dash.tabBarRows, dash.SESSION_TABS, "history", l),
      tabsAll: call(dash.tabBarRows, dash.ALL_SESSIONS_TABS, "sessions", l),
      footer: call(dash.footerHint, l),
      kpiSession: call(dash.kpiGrid, call(dash.sessionKpis, report), l),
      kpiAll: call(dash.kpiGrid, call(dash.allSessionsKpis, stats), l),
      kpiUsage: call(dash.kpiGrid, (call(dash.sessionUsageModel, report, l) as { kpis: unknown }).kpis, l),
      headerSession: call(dash.sessionHeader, report, l),
      headerAll: call(dash.allSessionsHeader, stats, l),
      composition: call(dash.compositionBlock, report, l),
      dominant: call(dash.dominantConsumerInsight, report),
      topSchema: call(dash.topSchemaToolInsight, report),
      categories: at("categoriesTable", report),
      toolSchema: at("toolSchemaTable", report),
      groups: at("toolGroupsBlock", report),
      toolIO: at("toolIOTable", report),
      roles: at("rolesTable", report),
      partTypes: at("partTypesTable", report),
      largest: at("largestMessagesTable", report),
      // historyModel takes (report, layout, lastN): the layout is not its last parameter.
      history: call(dash.historyModel, report, l, undefined),
      historyLastOne: call(dash.historyModel, report, l, 1),
      historyLastTwenty: call(dash.historyModel, history12, l, 20),
      perModel: at("perModelTable", stats),
      allTools: at("allSessionsToolTables", stats),
      allSessions: at("allSessionsSessionsTable", stats),
      locations: at("locationsTable", stats),
      usageSession: call(dash.sessionUsageModel, report, l),
      usageAll: call(dash.allSessionsUsageModel, stats),
      details: call(dash.sessionDetails, report, l),
      detailsAll: call(dash.allSessionsDetails, stats, l),
    }
    // Text primitives, exercised at their boundaries.
    const samples: unknown[] = []
    const sample = (fn: unknown, ...values: unknown[]) => samples.push(call(fn, ...values))
    for (const value of [0, 9_999, 10_000, 99_999, 100_000, 999_999, 1_000_000, 10_000_000, -12_345, Number.NaN, Number.POSITIVE_INFINITY]) sample(dash.formatHuman, value)
    for (const [value, max] of [["ses_abcdefghijk", 10], ["x", 1], ["short", 50], ["abcdef", 0], ["abcdef", 3], ["", 4], ["日本語のテキスト", 6]] as const) {
      sample(dash.elideMiddle, value, max)
      sample(dash.elideEnd, value, max)
    }
    for (const [ratio, barWidth] of [[0.5, 7], [undefined, 8], [2, 10], [-1, 10], [Number.NaN, 4], [0.3, 0], [0.3, 7.9]] as const) sample(dash.barCells, ratio, barWidth)
    for (const share of [0, 0.6, 0.85, 1, Number.NaN]) sample(dash.toneForShare, share)
    for (const pct of [undefined, Number.NaN, 0, 59.9, 60, 85, 250]) sample(dash.toneForUtilization, pct)
    sample(dash.wrapProse, "Estimates are local character-ratio heuristics and never a model tokenizer; provider counts are separate.", 30)
    sample(dash.wrapProse, "a\n\nb c", 5)
    sample(dash.wrapProse, "", 5)
    sample(dash.wrapProse, "abcdefghij", 5)
    viewModel[`w${String(width)}`] = { ...viewModel[`w${String(width)}`] as object, primitives: samples }
  }
  out.viewModel = viewModel

  // Degenerate payloads: zero totals, no messages, no usage, no window.
  const emptyLayout = call(dash.layoutFor, 80)
  const empty = {
    ...report,
    totals: { ...report.totals, estimatedInputTokens: 0 },
    messages: { ...report.messages, categories: [], byRole: [], byPartType: [], largest: [], total: 0 },
    history: [],
    reported: { available: false, contextWindowSource: "none", notes: [] },
  }
  out.viewModelDegenerate = {
    details: call(dash.sessionDetails, empty, emptyLayout),
    usage: call(dash.sessionUsageModel, empty, emptyLayout),
    dominant: call(dash.dominantConsumerInsight, empty),
    topSchema: call(dash.topSchemaToolInsight, { ...empty, tools: { ...report.tools, ranked: [] } }),
    allUsageNone: call(dash.allSessionsUsageModel, { ...stats, usage: undefined }),
    largestNone: call(dash.largestMessagesTable, empty, emptyLayout),
    groupsSingle: call(dash.toolGroupsBlock, { ...report, tools: { ...report.tools, groups: report.tools.groups.slice(0, 1) } }, emptyLayout),
  }
  out.dialogPlans = {
    default: call(dash.sessionDialogPlan, {}),
    tools: call(dash.sessionDialogPlan, { mode: "tools" }),
    shortLastN: call(dash.sessionDialogPlan, { mode: "short", lastN: 7 }),
    all: call(dash.allSessionsDialogPlan),
  }

  // --- keymap commands and palette ---
  const nav = { tabs: dash.SESSION_TABS, current: () => "overview", select: () => {}, pageSize: () => 12 }
  const describe = (navSource: unknown) => (call(dashboardCommands, navSource, () => {}) as Record<string, unknown>[]).map(command => ({ ...command, run: undefined }))
  out.commands = describe(nav)
  out.commandsAll = describe({ tabs: dash.ALL_SESSIONS_TABS, current: () => "sessions", select: () => {}, pageSize: () => 3 })
  out.palette = [
    [undefined, "dark"],
    [{}, "light"],
    [{ text: { base: "#111111", muted: "#222222" }, accent: { base: "#333333" }, border: { base: "#444444" } }, "dark"],
    [{ text: { subtle: "#555555", secondary: "#666666" }, accent: { fg: "#777777" }, hue: { accent: { "500": "#888888" } } }, "dark"],
    [{ text: { action: { primary: { base: "#999999" } }, feedback: { success: { base: "#aaaaaa" }, warning: { base: "#bbbbbb" }, error: { base: "#cccccc" }, info: { base: "#dddddd" } } }, accent: { primary: "#eeeeee" } }, "light"],
    [{ markdown: { link: "#121212" }, text: { action: { primary: { base: "#999999" } } }, accent: { base: "#131313" } }, "dark"],
    [{ text: "not-a-token", accent: 5, border: { base: 7 } }, undefined],
  ].map(([theme, mode]) => call(paletteFrom, theme, mode))

  // --- the server plugin: hook -> store -> typed RPC, with real persistence ---
  out.plugin = (await capturePlugin(plugin, fixtures)).payload

  // --- normalize, check, write ---
  const text = JSON.stringify(normalize(out), null, 1)
  if (text.includes(String(RAW_SECRET))) throw new Error("the behavior snapshot contains the fixtures' raw secret: a pure output or an RPC payload leaks content")
  writeFileSync(target.outFile, text)
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 16)
  const summary = `behavior snapshot of ${target.root} (${layout === SRC_LAYOUT ? "src/" : "flat"} layout): ${target.outFile} (${text.length} bytes, sha256 ${digest})\n`
  // Exit as soon as the summary is flushed. The plugin's own bounded
  // registry-read timer (`ready(2_000)`) is still pending at this point and
  // would otherwise keep the process alive for two more seconds.
  process.stdout.write(summary, () => process.exit(0))
}

/** A pushable stand-in for the public event stream. */
function eventStream() {
  const queue: unknown[] = []
  let wake: (() => void) | undefined
  let done = false
  const push = (event: unknown) => {
    queue.push(event)
    wake?.()
  }
  const iterable: AsyncIterable<unknown> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (queue.length > 0) return { value: queue.shift(), done: false }
          if (done) return { value: undefined, done: true }
          await new Promise<void>(resolve => {
            wake = resolve
          })
          return queue.length > 0 ? { value: queue.shift(), done: false } : { value: undefined, done: true }
        },
      }
    },
  }
  return { push, iterable, close: () => void (done = true) }
}

interface PluginCapture {
  readonly payload: Record<string, unknown>
}

/**
 * Drives the real plugin definition against an SDK-shaped in-memory host.
 * Inline (not test/support/plugin-harness) on purpose: this script must run
 * against revisions that predate that module.
 */
async function capturePlugin(plugin: LooseModule, fixtures: LooseModule): Promise<PluginCapture> {
  const { fixtureEvent, fixtureModels, fixtureSessionMessages } = fixtures

  const storageDirectory = mkdtempSync(join(tmpdir(), "context-doctor-snapshot-"))
  const emitted: { name: string; data: unknown }[] = []
  const hookRegistrations: { name: string; cb: (event: unknown) => void }[] = []
  let handlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>> = {}
  const stream = eventStream()
  const location = "/work/project"
  const ctx = {
    app: { version: "2.0.30-snapshot", channel: "snapshot" },
    location: { directory: location, project: { id: "p1", directory: location, canonical: location } },
    options: { mcpRefreshMs: 0, persistDebounceMs: 100, storageDirectory },
    mcp: { list: async () => ({ location: { directory: location }, data: [{ name: "github" }, { name: "docs" }] }) },
    model: { list: async () => ({ location: { directory: location }, data: call(fixtureModels) }) },
    session: {
      context: async () => call(fixtureSessionMessages),
      hook: async (name: string, cb: (event: unknown) => void) => {
        hookRegistrations.push({ name, cb })
        return { dispose: async () => {} }
      },
    },
    rpc: {
      register: async (_definition: unknown, impl: Record<string, (input: unknown, context: unknown) => Promise<unknown>>) => {
        handlers = impl
        return {
          dispose: async () => {},
          events: { emit: async (name: string, data: unknown) => void emitted.push({ name, data }) },
        }
      },
    },
    event: { subscribe: () => stream.iterable },
  }
  const callContext = {
    signal: new AbortController().signal,
    error: (type: string, message: string, data?: unknown) => ({ type, message, data }),
  }
  const rpc = (method: string, input: unknown = {}) => handlers[method]!(input, callContext)
  const hook = (event: unknown) => hookRegistrations.find(registration => registration.name === "context")!.cb(event)
  const diagnostics = async () => (await rpc("diagnostics")) as { persistence?: { flushes: number; flushFailures: number; dirtySessions: number; hydratedSessions: number } }
  const waitUntilFlushed = () =>
    conditionWait(async () => {
      const health = (await diagnostics()).persistence
      return health !== undefined && health.flushes >= 1 && health.flushFailures === 0 && health.dirtySessions === 0
    }, "the first flush to land")

  const payload: Record<string, unknown> = {}
  let cleanup: (() => Promise<void>) | undefined
  try {
    cleanup = (await call(plugin.setup, ctx)) as () => Promise<void>
    payload.diagnosticsFresh = await rpc("diagnostics")

  const event = (overrides?: unknown): any => call(fixtureEvent, overrides)

  // FIRST-capture failure on a fresh session: must be visible, never dropped.
  const poisoned = { ...event({ sessionID: "ses_boom" }) }
  Object.defineProperty(poisoned, "system", {
    get() {
      throw new Error("first capture exploded")
    },
  })
  hook(poisoned)
  payload.reportBoom = await rpc("report", { sessionID: "ses_boom" })
  payload.reportInvalid = await rpc("report", {})
  payload.reportUnknown = await rpc("report", { sessionID: "ses_none" })

  // Two good captures; the second carries one more message, so it is stored too.
  const first = event()
  const second = event({ messages: [...event().messages, { role: "user", content: [{ type: "text", text: "second turn" }] }] })
  hook(first)
  hook(JSON.parse(JSON.stringify(first))) // identical re-observation: deduped
  hook(second)
  await conditionWait(() => emitted.length === 2, "both capture events")
  payload.list = await rpc("list")
  payload.report = await rpc("report", { sessionID: "ses_test" })

  // Reported usage: foreign location ignored; a stale cumulative event loses.
  stream.push({ type: "session.usage.updated", created: 62, location: { directory: "/elsewhere" }, data: { sessionID: "ses_test", tokens: { input: 1, output: 1, cache: {} } } })
  stream.push({ type: "session.usage.updated", created: 60, location: { directory: location }, data: { sessionID: "ses_test", tokens: { input: 400_000, output: 9, reasoning: 0, cache: { read: 1_000, write: 0 } } } })
  stream.push({ type: "session.usage.updated", created: 59, location: { directory: location }, data: { sessionID: "ses_test", tokens: { input: 111, output: 9, reasoning: 0, cache: { read: 0, write: 0 } } } })
  stream.push({ type: "session.usage.recorded", created: 61, location: { directory: location }, data: { sessionID: "ses_test", source: "title", tokens: { input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } })
  stream.push({ type: "session.usage.updated", created: 63, data: { sessionID: "ses_test", tokens: { input: 1, output: 1, cache: {} } } }) // no location: fail closed
  // The subscription loop applies events asynchronously: wait for the final state.
  await conditionWait(async () => {
    const current = (await rpc("report", { sessionID: "ses_test" })) as { reported: { cumulative?: { tokens: { input: number } }; auxiliary?: unknown[] } }
    return current.reported.cumulative?.tokens.input === 400_000 && current.reported.auxiliary?.length === 1
  }, "the usage events to be applied")
  payload.reportAfterUsage = await rpc("report", { sessionID: "ses_test" })
  payload.emitted = emitted
  await waitUntilFlushed()
    payload.stats = await rpc("stats", { topN: 5 })
    payload.statsBadTopN = await rpc("stats", { topN: 999 })
    payload.diagnosticsLoaded = await rpc("diagnostics")
    const persisted = payload.stats as { totals: { sessions: number } }
    if (persisted.totals.sessions < 1) throw new Error(`nothing was persisted: stats reports ${persisted.totals.sessions} sessions`)
    await cleanup()
    cleanup = undefined
    stream.close()

    // A second instance on the same state directory: the plugin-reload equivalent.
    cleanup = (await call(plugin.setup, ctx)) as () => Promise<void>
    await conditionWait(async () => ((await diagnostics()).persistence?.hydratedSessions ?? 0) > 0, "hydration")
    payload.listHydrated = await rpc("list")
    payload.reportHydrated = await rpc("report", { sessionID: "ses_test" })
    payload.statsHydrated = await rpc("stats", { topN: 50 })
    // Asserted, never assumed: a snapshot that silently skipped hydration would
    // compare clean while proving nothing about the reload path.
    const hydrated = payload.listHydrated as { sessions: { sessionID: string }[] }
    if (!hydrated.sessions.some(session => session.sessionID === "ses_test")) throw new Error(`hydration restored nothing: ${JSON.stringify(hydrated)}`)
  } finally {
    stream.close()
    await cleanup?.()
    rmSync(storageDirectory, { recursive: true, force: true })
  }
  return { payload }
}

/**
 * Keys whose numbers legitimately vary between runs: timestamps (the clock is
 * frozen but anchored at the real present), size figures that depend on the
 * anchor's digits (the stamps are inside the gzip'd payloads), and the flush
 * counters (how many flushes the writes were coalesced into is a matter of
 * wall-clock timing, not of behavior).
 */
const VARIABLE_NUMBER_KEYS = new Set([
  "payloadBytes",
  "rawBytes",
  "fileBytes",
  "compressionRatio",
  // How many flushes the writes were coalesced into depends on wall-clock timing.
  "flushes",
  "flushedSessions",
])

/** Replaces everything that legitimately varies between runs: stamps, anchor-dependent sizes, and the private temp path. */
function normalize(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) return value.map(item => normalize(item, key))
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [name, normalize(item, name)]))
  }
  if (typeof value === "number" && /At$/.test(key)) return "<ts>"
  if (typeof value === "number" && VARIABLE_NUMBER_KEYS.has(key)) return "<size>"
  if (typeof value === "string") return value.replace(/context-doctor-snapshot-[A-Za-z0-9]+/g, "<tmp>").replace(/context-doctor\.db\.corrupt-\d+/g, "<corrupt>")
  return value
}

try {
  await main()
} catch (error) {
  // One readable verdict line first (what failed), then the where.
  console.error(`SNAPSHOT_FAILED: ${error instanceof Error ? error.message : error}`)
  if (error instanceof Error && error.stack) console.error(error.stack.split("\n").slice(1).join("\n"))
  // A failed capture may leave host handles behind; a snapshot tool must exit.
  setTimeout(() => process.exit(1), 50)
}

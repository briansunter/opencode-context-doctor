/**
 * The privacy model, asserted as ONE matrix over the real pipeline.
 *
 * Individual suites each check a single surface. This suite drives the real
 * plugin end to end with a context event in which EVERY text-bearing field
 * carries the same marked secret - system prompt, user / assistant / reasoning
 * text, tool-call input, tool result, tool description, tool schema, media URL,
 * the session transcript - and then inspects every surface the plugin has:
 *
 *   in memory (the RPC payloads are the stored analyses), every RPC payload,
 *   every emitted event, the rendered dashboard (both dashboards, every tab,
 *   two widths), the plain-text report, the flush message sent to the worker,
 *   the decompressed on-disk rows, and the console.
 *
 * On disk the check decompresses: the payload column is gzip'd, so searching
 * the database FILE for the secret could never fail for that column even if
 * the secret were in it. Every row is read back and its payload inflated.
 *
 * Keys, sizes, counts, and estimates are kept by design - tool ids, the model
 * id, the agent name - so the matrix also asserts those ARE present, which is
 * what makes the absence of content meaningful rather than vacuous.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { gunzipSync } from "node:zlib"
import { Database } from "bun:sqlite"
import type { JSX } from "@opentui/solid"
import plugin from "../src/index.ts"
import { analyzeContextEvent, type ContextEventLike } from "../src/analytics/context.ts"
import { SessionDashboard } from "../src/dashboard/session-dashboard.tsx"
import { AllSessionsDashboard } from "../src/dashboard/all-sessions-dashboard.tsx"
import { sessionDialogPlan } from "../src/dashboard/dashboard.ts"
import { formatListLines, formatReportLines, formatStatsLines } from "../src/dashboard/text-report.ts"
import { createPersistence } from "../src/persist/manager.ts"
import { deriveSessionRow } from "../src/persist/worker-core.ts"
import { createSnapshotStore } from "../src/session/store.ts"
import type { GlobalStatsPayload, ListPayload, ReportPayload } from "../src/types.ts"
import { captureConsole } from "./support/console-capture.ts"
import { FakeBackend } from "./support/fake-backend.ts"
import { RAW_SECRET, fixtureEvent, fixtureSessionMessages } from "./support/fixtures.ts"
import { callContext, createPluginContext, waitUntilFlushed } from "./support/plugin-harness.ts"
import { mountDashboard, type LayerCollector } from "./support/render.ts"
import { waitUntil } from "./support/tmp.ts"

const SECRET = RAW_SECRET

/** Raw content from the fixtures and the event below that must never leave the hook. */
const RAW_PHRASES = [
  SECRET,
  "Please read the config.",
  "/etc/app.conf",
  "Read a file from the local filesystem.",
  "Create an issue in a GitHub repository.",
  "Thinking about the request.",
  "I will read the config file.",
  "The config sets server.port=8080.",
  "Tool catalog preamble follows.",
  "You are a coding agent.",
  "[file contents]",
  "transcript body",
] as const


/** The fixture event with the secret added to every text-bearing field. */
function secretEvent(extraMessage = false): ContextEventLike {
  const base = fixtureEvent()
  return {
    ...base,
    system: base.system.map(part => ({ ...part, text: `${part.text} ${SECRET}` })),
    messages: [
      ...base.messages,
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: `reasoning ${SECRET}` },
          { type: "text", text: `assistant text ${SECRET}` },
          { type: "tool-call", id: "call_secret", name: "read", input: { path: `/etc/${SECRET}`, nested: { note: SECRET } } },
        ],
      } as never,
      { role: "tool", content: [{ type: "tool-result", id: "call_secret", name: "read", result: { type: "text", value: `file contents ${SECRET}` } }] } as never,
      { role: "user", content: [{ type: "media", media: { source: { type: "url", url: `https://example.com/${SECRET}.png` } } }] } as never,
      { role: "assistant", content: [{ type: "compaction", text: `summary of earlier turns ${SECRET}` }] } as never,
      ...(extraMessage ? [{ role: "user", content: [{ type: "text", text: `a second turn ${SECRET}` }] } as never] : []),
    ],
    tools: {
      ...base.tools,
      read: {
        description: `Read a file from the local filesystem. ${SECRET}`,
        input: { type: "object", properties: { path: { type: "string", description: `the path ${SECRET}` } }, required: ["path"] },
      },
    },
  } as ContextEventLike
}

/** The session transcript handed to `report`: its text must never reach the durable-usage section. */
function secretTranscript(): unknown[] {
  return (fixtureSessionMessages() as Record<string, unknown>[]).map(message =>
    message.type === "assistant" ? { ...message, content: [{ type: "text", text: `transcript body ${SECRET}` }] } : message,
  )
}

interface Surface {
  readonly name: string
  readonly text: string
  /** Keys and labels (never content) this surface must contain: their presence makes the absence checks meaningful. */
  readonly mustContain: readonly string[]
}

const ALL_KEYS = ["read", "github_create_issue", "anthropic/claude-sonnet-4-5", "build", "ses_test", "analysis-failed"] as const
/** Every session-report frame carries the header: session id and agent name. */
const SESSION_HEADER_KEYS = ["ses_test", "build"] as const

test("the marked secret never reaches any surface, while keys and estimates do", async () => {
  const surfaces: Surface[] = []
  const add = (name: string, text: unknown, mustContain: readonly string[] = []) =>
    void surfaces.push({ name, text: typeof text === "string" ? text : JSON.stringify(text), mustContain })

  // --- drive the real plugin, capturing the console the whole time -------------
  const captured = await captureConsole(async () => {
    // Driven directly (not through startPlugin) so the teardown below can keep
    // the state directory on disk long enough to inspect it.
    const context = createPluginContext({ pluginOptions: { mcpRefreshMs: 0, persistDebounceMs: 100 }, sessionContext: async () => secretTranscript() })
    const cleanup = (await plugin.setup(context.ctx as never)) as () => Promise<void>
    return { context, cleanup }
  })
  const logs = captured.console
  const { context, cleanup } = captured.result
  const call = (method: string, input?: unknown) => context.handlers()[method]!(input ?? {}, callContext)
  const stateDirectory = context.storageDirectory
  try {
    const hook = context.contextHook()
    hook(secretEvent())
    // A capture that fails with an error message that itself contains the secret.
    const poisoned = { ...secretEvent(), get system(): never { throw new Error(`analysis failed near ${SECRET}`) } }
    hook(poisoned as never)
    hook(secretEvent(true))
    // Usage events with the secret stashed in fields the plugin does not read.
    context.channel.push({ type: "session.usage.updated", created: 60, location: { directory: "/work/project", note: SECRET }, data: { sessionID: "ses_test", tokens: { input: 400_000, output: 9, reasoning: 0, cache: { read: 1_000, write: 0 } }, debug: SECRET } })
    context.channel.push({ type: "session.usage.recorded", created: 61, location: { directory: "/work/project" }, data: { sessionID: "ses_test", source: "title", tokens: { input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } })
    await waitUntil(async () => ((await call("report", { sessionID: "ses_test" })) as ReportPayload).reported.auxiliary?.length === 1, { label: "the usage events to be applied" })

    // --- RPC payloads and events ---------------------------------------------
    const list = await call("list")
    const report = (await call("report", { sessionID: "ses_test" })) as ReportPayload
    const diagnostics = await call("diagnostics")
    await waitUntilFlushed({ call })
    const stats = await call("stats", { topN: 5 })
    add("rpc list", list, ["ses_test", "build", "claude-sonnet-4-5"], ) // the model is an object here: providerID and id are separate keys
    add("rpc report", report, ALL_KEYS)
    add("rpc diagnostics", diagnostics, ["analysis-failed"])
    add("rpc stats", stats, ["ses_test"])
    add("rpc report errors", [await call("report", { sessionID: "ses_missing" }), await call("report", {})])
    add("emitted events", context.emitted)

    // Positive controls: the pipeline really saw the secret, and keys survive.
    assert.ok(JSON.stringify(secretEvent()).includes(SECRET), "the input event carries the secret (sanity)")
    assert.equal(report.errors.hookErrorCount, 1, "the failing capture was recorded")
    assert.equal(report.reported.auxiliary?.[0]?.source, "title", "the auxiliary record exists (its label is a server-provided classification, not content)")
    assert.equal(report.tools.ranked.some(tool => tool.id === "read"), true)
    assert.ok(report.totals.estimatedInputTokens > 0)

    // --- the rendered dashboards: both, every tab, two widths ------------------
    const render = async (label: string, mount: (layer: LayerCollector["layer"]) => JSX.Element, keys: readonly string[]) => {
      for (const width of [46, 110]) {
        const mounted = await mountDashboard(mount, { width, height: 34 })
        try {
          for (const bind of ["1", "2", "3", "4", "5"]) add(`rendered ${label} @${width} tab ${bind}`, await mounted.switchTab(bind), keys)
          add(`rendered ${label} @${width} scrolled to bottom`, await mounted.run("end"), keys)
        } finally {
          await mounted.dispose()
        }
      }
    }
    await render("session report", layer => <SessionDashboard report={report} plan={sessionDialogPlan({})} layer={layer} />, SESSION_HEADER_KEYS)
    await render("all-sessions statistics", layer => <AllSessionsDashboard stats={stats as GlobalStatsPayload} layer={layer} />, [])

    // --- the plain-text report -------------------------------------------------
    // Each mode lists what it actually renders (the compact and tools modes omit sections).
    for (const [mode, options, keys] of [
      ["detailed", {}, ALL_KEYS],
      ["short", { mode: "short" as const }, ["ses_test", "build", "anthropic/claude-sonnet-4-5"]],
      ["tools", { mode: "tools" as const }, ["ses_test", "read", "github_create_issue"]],
    ] as const) {
      add(`text report (${mode})`, formatReportLines(report, options).join("\n"), keys)
    }
    add("text session list", formatListLines(list as ListPayload).join("\n"), ["ses_test", "build"])
    add("text statistics", formatStatsLines(stats as GlobalStatsPayload).join("\n"), ["ses_test"])

    // --- what is sent to the worker, and the row derived from it ---------------
    const analysis = analyzeContextEvent(secretEvent(true), { mcpServers: ["github"], now: () => 1 })
    const store = createSnapshotStore()
    store.record(analysis)
    store.recordError("ses_test", "analysis-failed")
    const backend = new FakeBackend()
    const budgets = { maxSessionsPerLocation: 50, maxAgeMs: 2_592_000_000, byteBudgetBytes: 33_554_432 }
    const persistence = createPersistence(store, { directory: "/work/project", storageDirectory: "/unused", budgets, debounceMs: 60_000, backend: () => backend })
    await backend.untilActive()
    persistence.markDirty("ses_test")
    const flushing = persistence.flushNow()
    const request = await backend.untilPosted("flush")
    add("flush message to the worker", request, ["read", "github_create_issue"])
    const row = deriveSessionRow(request.sessions[0]!, "/work/project", 0)
    add("indexed row columns", row.values.filter(value => !(value instanceof Uint8Array)), ["ses_test", "build", "analysis-failed"])
    const payload = row.values.find((value): value is Uint8Array => value instanceof Uint8Array)!
    add("on-disk payload (decompressed)", gunzipSync(Buffer.from(payload)).toString("utf8"), ["read", "github_create_issue", "claude-sonnet-4-5"])
    backend.respond(request, { written: 1, rawBytes: 4, compressedBytes: 2, maintenanceRan: false, deletedByMaintenance: 0 })
    await flushing
    await persistence.dispose()
  } finally {
    // The plugin's own cleanup: flushes, then stops the worker. The state
    // directory is deliberately left on disk for the inspection below.
    await cleanup()
  }
  add("console", logs.text)
  for (const file of readdirSync(stateDirectory).sort()) {
    const bytes = readFileSync(path.join(stateDirectory, file))
    add(`file bytes: ${file}`, bytes.toString("latin1"))
  }
  const dbPath = path.join(stateDirectory, "context-doctor.db")
  if (readdirSync(stateDirectory).includes("context-doctor.db")) {
    const db = new Database(dbPath, { readonly: true })
    for (const table of ["session", "location", "meta"]) {
      for (const row of db.query(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]) {
        const inflated = Object.values(row).map(value => {
          if (!(value instanceof Uint8Array)) return JSON.stringify(value) ?? ""
          try {
            return gunzipSync(Buffer.from(value)).toString("utf8")
          } catch {
            return Buffer.from(value).toString("latin1")
          }
        })
        add(`database row (${table})`, inflated.join("\n"), table === "session" ? ["ses_test", "build", "read"] : [])
      }
    }
    db.close()
  }
  context.removeState()

  // --- the matrix is not vacuous -----------------------------------------------
  // Every kind of surface was collected…
  for (const kind of ["rpc report", "rpc stats", "rendered session report @46 tab 2", "rendered all-sessions statistics @110 tab 3", "text report (detailed)", "text statistics", "flush message to the worker", "on-disk payload (decompressed)", "database row (session)", "console", "file bytes: context-doctor.db"]) {
    assert.ok(surfaces.some(surface => surface.name === kind), `surface not collected: ${kind}`)
  }
  assert.ok(surfaces.filter(surface => surface.name.startsWith("rendered")).length === 24, "both dashboards, every tab, both widths, plus the scrolled-to-bottom frames")
  // …and each carries the keys it is supposed to carry, so the absence checks below are not vacuous.
  for (const surface of surfaces) {
    for (const key of surface.mustContain) assert.ok(surface.text.includes(key), `${surface.name}: keys and labels are kept by design - missing "${key}"`)
  }
  for (const key of ALL_KEYS) assert.ok(surfaces.some(surface => surface.mustContain.includes(key)), `no surface was required to carry "${key}"`)

  // --- the assertion -----------------------------------------------------------
  const leaks: string[] = []
  for (const surface of surfaces) {
    for (const phrase of RAW_PHRASES) if (surface.text.includes(phrase)) leaks.push(`${surface.name} contains "${phrase}"`)
  }
  assert.deepEqual(leaks, [], `raw content reached a surface:\n  ${leaks.join("\n  ")}`)
})

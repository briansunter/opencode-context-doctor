/**
 * The TUI plugin wiring (src/tui.tsx): how the host is adapted to the pure
 * command flow.
 *
 * The flow itself is tested in flow.test.ts; this suite covers the glue that
 * was previously untested - most importantly RPC LOCATION SCOPING. The server
 * plugin is bound to one location, so a report for a session must be requested
 * from the SESSION's location (it may differ from the TUI's current one), while
 * the session list and the cross-location statistics use the current location.
 *
 * The real `setup()` runs against a fake host context; whatever it hands to
 * `dialog.show` is mounted on the real test renderer, so the path
 * command -> rpc -> dialog -> dashboard -> modal keymap layer is exercised end
 * to end.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { testRender } from "@opentui/solid"
import tuiPlugin from "../../src/tui.tsx"
import { ContextDoctor } from "../../src/rpc.ts"
import type { GlobalStatsPayload, ListPayload, ReportPayload } from "../../src/types.ts"
import { fixtureReport, fixtureStats } from "../support/fixtures.ts"
import { sleep } from "../support/tmp.ts"

interface RpcCall {
  readonly definition: unknown
  readonly method: string
  readonly input: unknown
  readonly options: unknown
}

interface HostOptions {
  /** `context.location` (the TUI's current location); omitted = not provided by the host. */
  readonly location?: string
  readonly defaultLocation?: string
  /** `context.data.session.get(id)` results. */
  readonly sessions?: Record<string, { location?: string } | undefined>
  readonly route?: { readonly type: string; readonly sessionID?: string }
  readonly report?: ReportPayload | (() => Promise<ReportPayload>)
  readonly list?: ListPayload
  readonly stats?: GlobalStatsPayload
  readonly sync?: (sessionID: string) => Promise<void>
}

function createHost(options: HostOptions = {}) {
  const rpc: RpcCall[] = []
  const shown: (() => unknown)[] = []
  const dialogOptions: unknown[] = []
  const toasts: unknown[] = []
  const alerts: unknown[] = []
  const selects: unknown[] = []
  const layers: (() => unknown)[] = []
  const synced: string[] = []

  const call = async (definition: unknown, method: string, input: unknown, rpcOptions: unknown): Promise<unknown> => {
    rpc.push({ definition, method, input, options: rpcOptions })
    if (method === "report") return typeof options.report === "function" ? options.report() : (options.report ?? fixtureReport())
    if (method === "list") return options.list ?? { sessions: [] }
    return options.stats ?? fixtureStats()
  }
  const doctorRpc = {
    list: (input: unknown, rpcOptions: unknown) => call(doctorRpcDefinition, "list", input, rpcOptions),
    report: (input: unknown, rpcOptions: unknown) => call(doctorRpcDefinition, "report", input, rpcOptions),
    stats: (input: unknown, rpcOptions: unknown) => call(doctorRpcDefinition, "stats", input, rpcOptions),
  }
  let doctorRpcDefinition: unknown
  const sessionStore = options.sessions ?? {}
  const context = {
    client: {
      rpc: (definition: unknown) => {
        doctorRpcDefinition = definition
        return doctorRpc
      },
    },
    ...(options.location !== undefined ? { location: options.location } : {}),
    data: {
      session: {
        get: (sessionID: string) => sessionStore[sessionID],
        sync: async (sessionID: string) => {
          synced.push(sessionID)
          await options.sync?.(sessionID)
        },
      },
      location: { default: () => options.defaultLocation ?? "/default/location" },
    },
    ui: {
      router: { current: () => options.route ?? { type: "home" } },
      dialog: {
        show: (render: () => unknown) => void shown.push(render),
        set: (settings: unknown) => void dialogOptions.push(settings),
        select: async (selectOptions: unknown) => {
          selects.push(selectOptions)
          return (selectOptions as { options: { value: unknown }[] }).options[0]?.value
        },
        alert: async (alertOptions: unknown) => void alerts.push(alertOptions),
      },
      toast: { show: (toastOptions: unknown) => void toasts.push(toastOptions) },
    },
    keymap: { layer: (factory: () => unknown) => void layers.push(factory) },
    theme: { text: { base: "#theme-base" } },
    themeMode: "dark",
  }

  const cleanup = (tuiPlugin as { setup(context: never): unknown }).setup(context as never)
  assert.equal(layers.length, 1, "setup registers exactly one global keymap layer")
  const layer = layers[0]!() as { mode: string; commands: { id: string; run: (input?: string) => void }[] }
  const command = layer.commands.find(candidate => candidate.id === "context-doctor.report")
  assert.ok(command, "the /context-doctor command is registered")
  return {
    rpc,
    layer,
    command,
    run: async (args?: string) => {
      command.run(args)
      await sleep(0) // let the awaited rpc + dialog calls settle
    },
    shown: () => shown,
    dialogOptions,
    toasts,
    alerts,
    selects,
    synced,
    layers,
    cleanup,
    context,
  }
}

/** Mounts what the plugin handed to `dialog.show` on the real renderer and captures the frame. */
async function mountShown(host: ReturnType<typeof createHost>, size = { width: 110, height: 34 }) {
  assert.equal(host.shown().length, 1, "exactly one dialog is shown")
  const setup = await testRender(() => host.shown()[0]!() as never, size)
  await setup.flush()
  const frame = setup.captureCharFrame()
  await setup.dispose()
  return frame
}

test("the TUI plugin is defined under its own id and registers the /context-doctor slash command", () => {
  assert.equal((tuiPlugin as { id: string }).id, "context-doctor.tui")
  const host = createHost()
  assert.equal(host.layer.mode, "global")
  assert.equal(host.command.id, "context-doctor.report")
  const descriptor = host.command as unknown as { title: string; description: string; group: string; palette: boolean; slash: { name: string; arguments: boolean }; suggested: boolean }
  assert.equal(descriptor.group, "Context Doctor")
  assert.equal(descriptor.slash.name, "context-doctor")
  assert.equal(descriptor.slash.arguments, true, "the slash command accepts arguments")
  assert.equal(descriptor.palette, true)
  assert.match(descriptor.description, /short\|detailed\|tools\|all/)
  assert.equal(host.rpc.length, 0, "nothing is fetched until the command runs")
})

test("RPC calls go through the shared typed contract", async () => {
  const host = createHost({ location: "/here", route: { type: "session", sessionID: "ses_a" } })
  await host.run()
  assert.equal(host.rpc[0]!.definition, ContextDoctor, "the client is built from the exported contract, so ids and schemas cannot drift")
  assert.equal(host.rpc[0]!.method, "report")
})

test("a report is requested from the SESSION's own location, even when it differs from the TUI's", async () => {
  const host = createHost({
    location: "/tui/current",
    defaultLocation: "/default/location",
    sessions: { ses_a: { location: "/where/the/session/lives" } },
    route: { type: "session", sessionID: "ses_a" },
  })
  await host.run()
  assert.deepEqual(host.rpc.map(call => [call.method, call.input, call.options]), [
    ["report", { sessionID: "ses_a" }, { location: "/where/the/session/lives" }],
  ])
  assert.deepEqual(host.synced, [], "no sync is needed when the session info already carries a location")
})

test("an unknown session location falls back to the TUI's own location after trying to sync", async () => {
  const host = createHost({ location: "/tui/current", sessions: { ses_a: {} }, route: { type: "session", sessionID: "ses_a" } })
  await host.run()
  assert.deepEqual(host.synced, ["ses_a"], "the session is synced once to look up its location")
  assert.deepEqual(host.rpc[0]!.options, { location: "/tui/current" })
})

test("a failing session sync keeps the fallback location and never breaks the command", async () => {
  const host = createHost({
    location: "/tui/current",
    sessions: { ses_a: {} },
    route: { type: "session", sessionID: "ses_a" },
    sync: async () => {
      throw new Error("session service unavailable")
    },
  })
  await host.run()
  assert.deepEqual(host.rpc[0]!.options, { location: "/tui/current" })
  assert.equal(host.shown().length, 1, "the report is still shown")
  assert.deepEqual(host.toasts, [])
})

test("without a TUI location the host's default location is used", async () => {
  const host = createHost({ defaultLocation: "/host/default", sessions: { ses_a: { location: "/session/loc" } }, route: { type: "session", sessionID: "ses_a" } })
  await host.run("all")
  assert.deepEqual(host.rpc[0]!.options, { location: "/host/default" }, "statistics use the current (default) location")
})

test("outside a session the TUI lists sessions at its own location and opens a picker", async () => {
  const list: ListPayload = {
    sessions: [
      { sessionID: "ses_1", agent: "build", model: { providerID: "p", id: "m" }, snapshotCount: 3, lastCapturedAt: 1, lastEstimatedInputTokens: 2, lastMessageCount: 4, hookErrorCount: 0, lastActiveAt: 5 },
      { sessionID: "ses_2", agent: "build", model: { providerID: "p", id: "m" }, snapshotCount: 1, lastCapturedAt: 1, lastEstimatedInputTokens: 2, lastMessageCount: 4, hookErrorCount: 1, lastActiveAt: 4 },
    ],
  }
  const host = createHost({ location: "/tui/current", list, sessions: { ses_1: { location: "/sessions/1" } } })
  await host.run()
  assert.deepEqual(host.rpc.map(call => [call.method, call.input, call.options]), [
    ["list", {}, { location: "/tui/current" }],
    ["report", { sessionID: "ses_1" }, { location: "/sessions/1" }],
  ])
  assert.equal(host.selects.length, 1, "a session picker is shown")
  const picker = host.selects[0] as { title: string; options: { title: string; description: string; value: string }[] }
  assert.equal(picker.title, "Context Doctor: choose a session")
  assert.deepEqual(picker.options.map(option => [option.value, option.description]), [
    ["ses_1", "build · 4 msgs · 3 snapshots"],
    ["ses_2", "build · 4 msgs · 1 snapshots"],
  ])
})

test("the report dialog is xlarge and centered, mounts the real dashboard, and registers its modal layer", async () => {
  const host = createHost({ location: "/loc", route: { type: "session", sessionID: "ses_a" }, report: fixtureReport() })
  await host.run()
  assert.deepEqual(host.dialogOptions, [{ size: "xlarge", centered: true }])
  const frame = await mountShown(host)
  for (const expected of ["Context Doctor", "ses_test", "▌1 Overview", "Estimated input by section", "esc close"]) assert.ok(frame.includes(expected), `the dialog must render the session dashboard: missing "${expected}"`)
  // The dashboard registered its modal keymap layer through the host's `keymap.layer`.
  assert.equal(host.layers.length, 2, "one global layer from setup + one modal layer from the dashboard")
  assert.equal((host.layers[1]!() as { mode: string }).mode, "modal")
})

test("the 'tools' argument opens the dashboard directly on the Tools tab", async () => {
  const host = createHost({ location: "/loc", route: { type: "session", sessionID: "ses_a" } })
  await host.run("tools")
  const frame = await mountShown(host)
  assert.ok(frame.includes("▌2 Tools"), "the dialog opens on the Tools tab")
  assert.ok(frame.includes("Tool schemas in the request"))
})

test("'all' requests the cross-location statistics with topN 15 and mounts the all-sessions dashboard", async () => {
  const host = createHost({ location: "/loc", route: { type: "session", sessionID: "ses_a" } })
  await host.run("all")
  assert.deepEqual(host.rpc.map(call => [call.method, call.input, call.options]), [["stats", { topN: 15 }, { location: "/loc" }]])
  const frame = await mountShown(host)
  assert.ok(frame.includes("Context Doctor · all sessions"))
  assert.ok(frame.includes("captured only"))
})

test("'stats' is wired as the alias of 'all'", async () => {
  const host = createHost({ location: "/loc", route: { type: "session", sessionID: "ses_a" } })
  await host.run("stats")
  assert.deepEqual(host.rpc.map(call => call.method), ["stats"])
})

test("concurrent invocations are coalesced: a second run while the first is in flight is dropped", async () => {
  let release: (() => void) | undefined
  const pending = () => new Promise<ReportPayload>(resolve => void (release = () => resolve(fixtureReport())))
  const host = createHost({ location: "/loc", route: { type: "session", sessionID: "ses_a" }, report: pending })
  host.command.run()
  host.command.run()
  host.command.run()
  await sleep(0)
  assert.equal(host.rpc.length, 1, "only the first invocation reaches the server")
  release!()
  await sleep(0)
  assert.equal(host.shown().length, 1)
  // The guard is released afterwards: the command can run again.
  await host.run()
  assert.equal(host.rpc.length, 2, "a later invocation reaches the server")
  release!()
  await sleep(0)
  assert.equal(host.shown().length, 2)
})

test("a failed fetch surfaces as a toast, is never thrown at the host, and does not leave the command stuck", async () => {
  let attempts = 0
  const host = createHost({
    location: "/loc",
    route: { type: "session", sessionID: "ses_a" },
    report: async () => {
      attempts += 1
      if (attempts === 1) throw new Error("server unreachable")
      return fixtureReport()
    },
  })
  await host.run()
  assert.equal(host.shown().length, 0)
  assert.deepEqual(host.toasts, [{ message: "Context Doctor: server unreachable", variant: "error" }])
  await host.run()
  assert.equal(host.shown().length, 1, "the command works again after a failure")
})

test("a picker that is cancelled shows nothing", async () => {
  const host = createHost({
    location: "/loc",
    list: { sessions: [{ sessionID: "ses_1", agent: "build", model: { providerID: "p", id: "m" }, snapshotCount: 1, lastCapturedAt: 1, lastEstimatedInputTokens: 2, lastMessageCount: 4, hookErrorCount: 0, lastActiveAt: 5 }] },
  })
  host.context.ui.dialog.select = async () => undefined
  await host.run()
  assert.deepEqual(host.rpc.map(call => call.method), ["list"], "no report is requested")
  assert.equal(host.shown().length, 0)
})

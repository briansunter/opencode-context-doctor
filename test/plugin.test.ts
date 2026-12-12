/**
 * Server plugin (src/index.ts) end-to-end against the SDK-shaped in-memory
 * host: hook registration, the observational context hook, typed RPC handlers,
 * multi-location usage filtering, fixed-code failure handling, and cleanup.
 * Persistence is the real worker + SQLite in a private state directory.
 */
import test from "node:test"
import assert from "node:assert/strict"
import plugin, { parseOptions } from "../src/index.ts"
import { ContextDoctor } from "../src/rpc.ts"
import type { ReportPayload } from "../src/types.ts"
import { RAW_SECRET, fixtureEvent } from "./support/fixtures.ts"
import { callContext, createPluginContext, startPlugin, waitUntilFlushed, type RpcCallContext } from "./support/plugin-harness.ts"
import { captureConsole } from "./support/console-capture.ts"
import { sleep, waitUntil } from "./support/tmp.ts"

interface PluginUnderTest {
  /** The registered `context` hook callback. */
  hook(event: unknown): void
  /** Invoke a registered RPC handler (input defaults to `{}`). */
  call(method: string, input?: unknown): Promise<unknown>
  /** Push an event onto the public event stream. */
  pushEvent(event: unknown): void
  /** Names of the RPC methods the plugin registered. */
  registeredMethods(): readonly string[]
  /** A registered RPC handler (to call with an explicit call context). */
  handler(method: string): (input: unknown, context: RpcCallContext) => Promise<unknown>
  readonly emitted: readonly { name: string; data: unknown }[]
  readonly disposed: readonly string[]
  readonly hookRegistrations: readonly { name: string }[]
  readonly storageDirectory: string
  cleanup(): Promise<void>
}

/**
 * Hermetic by construction: no MCP refresh timer, tight store bounds, and a
 * private state directory per instance (removed by cleanup).
 */
async function makePlugin(options: Record<string, unknown> = {}): Promise<PluginUnderTest> {
  const session = await startPlugin(plugin, { pluginOptions: { mcpRefreshMs: 0, maxSessions: 5, maxSnapshotsPerSession: 4, ...options } })
  const context = session.context
  return {
    hook: context.contextHook(),
    call: session.call,
    pushEvent: event => context.channel.push(event),
    registeredMethods: () => Object.keys(context.handlers()),
    handler: method => context.handlers()[method]!,
    emitted: context.emitted,
    disposed: context.disposed,
    hookRegistrations: context.hookRegistrations,
    storageDirectory: context.storageDirectory,
    cleanup: session.cleanup,
  }
}

const settle = () => sleep(10)

test("setup registers the context hook and all rpc methods", async () => {
  const p = await makePlugin()
  assert.deepEqual(
    p.hookRegistrations.map(registration => registration.name),
    ["context"],
    "exactly one hook, and it is the context hook",
  )
  assert.deepEqual([...p.registeredMethods()].sort(), ["diagnostics", "list", "report", "stats"])
  for (const method of p.registeredMethods()) assert.equal(typeof p.handler(method), "function")
  await p.cleanup()
})

test("the context hook is observational: the event is never mutated", async () => {
  const p = await makePlugin()
  const event = JSON.parse(JSON.stringify(fixtureEvent())) as unknown
  const before = JSON.stringify(event)
  p.hook(event)
  assert.equal(JSON.stringify(event), before)
  await p.cleanup()
})

test("report fails with a typed error for unknown or invalid sessions", async () => {
  const p = await makePlugin()
  const unknown = (await p.call("report", { sessionID: "ses_missing" })) as { type: string }
  assert.equal(unknown.type, "unknown_session")
  const invalid = (await p.call("report", {})) as { type: string }
  assert.equal(invalid.type, "invalid_input")
  await p.cleanup()
})

test("end-to-end: hook -> stored snapshot -> emitted event -> full report", async () => {
  const p = await makePlugin()
  p.hook(fixtureEvent())
  assert.equal(p.emitted.length, 1)
  assert.equal((p.emitted[0]!.data as { sessionID: string }).sessionID, "ses_test")

  const report = (await p.call("report", { sessionID: "ses_test" })) as ReportPayload
  assert.equal(report.sessionID, "ses_test")
  assert.ok(report.totals.estimatedInputTokens > 0)
  assert.equal(report.system.parts, 2)
  assert.equal(report.messages.total, 4)
  assert.equal(report.tools.total, 3)
  // MCP grouping end-to-end through the mcp.list cache.
  const githubTool = report.tools.ranked.find(tool => tool.id === "github_create_issue")
  assert.equal(githubTool?.group.kind, "mcp-server")
  assert.equal(githubTool?.group.name, "github")
  // Reported usage from session.context (durable path) + registry window.
  assert.equal(report.reported.cumulative?.source, "session.context-sum")
  assert.equal(report.reported.durableSteps, 2)
  assert.equal(report.reported.contextWindowTokens, 200_000)
  assert.equal("utilizationReportedPct" in report.reported, false)
  assert.ok(report.reported.utilizationEstimatedPct !== undefined)
  assert.equal(report.retention.snapshotsForSession, 1)

  // An identical re-observation does not emit again.
  const event = fixtureEvent()
  p.hook(event)
  p.hook(event)
  assert.equal(p.emitted.length, 1)
  await p.cleanup()
})

test("multi-location isolation: only same-location usage events are applied", async () => {
  const p = await makePlugin()
  p.hook(fixtureEvent())
  await settle()

  // Foreign location: must be ignored entirely.
  p.pushEvent({ type: "session.usage.updated", created: 50, location: { directory: "/somewhere/else" }, data: { sessionID: "ses_test", tokens: { input: 1, output: 1, cache: { read: 0, write: 0 } } } })
  // Missing location: unverifiable, ignored (fail closed).
  p.pushEvent({ type: "session.usage.updated", created: 51, data: { sessionID: "ses_test", tokens: { input: 2, output: 1, cache: { read: 0, write: 0 } } } })
  // Untracked session at our location: ignored (session ownership).
  p.pushEvent({ type: "session.usage.updated", created: 52, location: { directory: "/work/project" }, data: { sessionID: "ses_other", tokens: { input: 3, output: 1, cache: { read: 0, write: 0 } } } })
  await settle()
  let report = (await p.call("report", { sessionID: "ses_test" })) as ReportPayload
  assert.equal(report.reported.cumulative?.source, "session.context-sum")

  // Same location + tracked session: cumulative total replaced (never summed).
  p.pushEvent({ type: "session.usage.updated", created: 60, location: { directory: "/work/project" }, data: { sessionID: "ses_test", tokens: { input: 400_000, output: 9, reasoning: 0, cache: { read: 1_000, write: 0 } } } })
  // Older event arriving late must not overwrite.
  p.pushEvent({ type: "session.usage.updated", created: 59, location: { directory: "/work/project" }, data: { sessionID: "ses_test", tokens: { input: 111, output: 9, reasoning: 0, cache: { read: 0, write: 0 } } } })
  // Auxiliary (title) usage: recorded but never in the totals.
  p.pushEvent({ type: "session.usage.recorded", created: 61, location: { directory: "/work/project" }, data: { sessionID: "ses_test", source: "title", tokens: { input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } } } })
  await settle()

  report = (await p.call("report", { sessionID: "ses_test" })) as ReportPayload
  assert.equal(report.reported.cumulative?.source, "session.usage.updated")
  assert.equal(report.reported.cumulative?.tokens.input, 400_000)
  assert.equal(report.reported.cumulative?.ephemeral, true)
  assert.equal(report.reported.auxiliary?.length, 1)
  assert.equal(report.reported.auxiliary?.[0]?.source, "title")
  // No reported utilization exists at all; the raw tokens are displayed separately.
  assert.equal("utilizationReportedPct" in report.reported, false)
  await p.cleanup()
})

test("hook failures store a fixed code only - nothing reaches logs, storage, or RPC", async () => {
  const p = await makePlugin()
  // A successful snapshot first, so the session entry exists for error annotation.
  p.hook(fixtureEvent())

  // If the hook ever logs the raw error, host log capture would persist the secret.
  const { console } = await captureConsole(() => {
    const event = fixtureEvent() as unknown as Record<string, unknown>
    Object.defineProperty(event, "system", {
      get() {
        throw new Error(`serialization failed while reading ${RAW_SECRET}`)
      },
    })
    p.hook(event)
  })

  assert.equal(console.calls.length, 0)
  const report = (await p.call("report", { sessionID: "ses_test" })) as ReportPayload
  assert.equal(report.errors.hookErrorCount, 1)
  assert.equal(report.errors.lastErrorCode, "analysis-failed")
  const serialized = JSON.stringify(report)
  assert.ok(!serialized.includes(RAW_SECRET))
  await p.cleanup()
})

test("FIRST-capture failures are visible: no silent drop when no snapshot exists yet", async () => {
  const p = await makePlugin()
  // The session's very first hook observation throws before any snapshot
  // is stored. Previously recordError dropped this (no entry) and the
  // session became invisible: no list entry, no error anywhere.
  const { console } = await captureConsole(() => {
    const event = fixtureEvent() as unknown as Record<string, unknown>
    Object.defineProperty(event, "messages", {
      get() {
        throw new Error(`first capture exploded near ${RAW_SECRET}`)
      },
    })
    p.hook(event)
  })
  assert.equal(console.calls.length, 0, "hook must not log raw errors")

  // list stays empty (no snapshot) but diagnostics exposes the failure.
  const listed = (await p.call("list")) as { sessions: unknown[] }
  assert.equal(listed.sessions.length, 0)
  const diagnostics = (await p.call("diagnostics")) as {
    instanceDirectory: string
    hookInvocations: number
    capturesStored: number
    captureFailures: number
    lastFailureCode: string
    sessionsWithSnapshots: number
    sessionsWithErrorOnly: number
  }
  assert.equal(diagnostics.instanceDirectory, "/work/project")
  assert.equal(diagnostics.hookInvocations, 1)
  assert.equal(diagnostics.capturesStored, 0)
  assert.equal(diagnostics.captureFailures, 1)
  assert.equal(diagnostics.lastFailureCode, "analysis-failed")
  assert.equal(diagnostics.sessionsWithSnapshots, 0)
  assert.equal(diagnostics.sessionsWithErrorOnly, 1)

  // The report for the failed session says WHY, with bounded metadata only.
  const failed = (await p.call("report", { sessionID: "ses_test" })) as {
    type: string
    message: string
    data: { reason: string; instanceDirectory: string; hookErrorCount: number; lastErrorCode: string }
  }
  assert.equal(failed.type, "unknown_session")
  assert.equal(failed.data.reason, "hook_error")
  assert.equal(failed.data.instanceDirectory, "/work/project")
  assert.equal(failed.data.hookErrorCount, 1)
  assert.equal(failed.data.lastErrorCode, "analysis-failed")
  assert.ok(!JSON.stringify(failed).includes(RAW_SECRET))

  // A later good capture adopts the same session entry and keeps the error history.
  p.hook(fixtureEvent())
  const report = (await p.call("report", { sessionID: "ses_test" })) as ReportPayload
  assert.ok(report.totals.estimatedInputTokens > 0)
  assert.equal(report.errors.hookErrorCount, 1)
  const recovered = (await p.call("diagnostics")) as { capturesStored: number; captureFailures: number }
  assert.equal(recovered.capturesStored, 1)
  assert.equal(recovered.captureFailures, 1)
  await p.cleanup()
})

test("report for a never-observed session explains location scoping (no_capture)", async () => {
  const p = await makePlugin()
  const unknown = (await p.call("report", { sessionID: "ses_elsewhere" })) as {
    type: string
    message: string
    data: { sessionID: string; reason: string; instanceDirectory: string }
  }
  assert.equal(unknown.type, "unknown_session")
  assert.equal(unknown.data.reason, "no_capture")
  assert.equal(unknown.data.instanceDirectory, "/work/project")
  assert.ok(unknown.message.includes("/work/project"), "message names the instance location")
  assert.equal("hookErrorCount" in unknown.data, false)
  await p.cleanup()
})

test("diagnostics reflects a healthy instance before and after captures", async () => {
  const p = await makePlugin()
  const fresh = (await p.call("diagnostics")) as {
    hookInvocations: number
    capturesStored: number
    captureFailures: number
    maxSessions: number
    maxSnapshotsPerSession: number
  }
  assert.deepEqual(
    [fresh.hookInvocations, fresh.capturesStored, fresh.captureFailures, fresh.maxSessions, fresh.maxSnapshotsPerSession],
    [0, 0, 0, 5, 4],
  )
  p.hook(fixtureEvent())
  p.hook(fixtureEvent()) // unchanged re-observation: no new store
  const after = (await p.call("diagnostics")) as {
    hookInvocations: number
    capturesStored: number
    captureFailures: number
    sessionsWithSnapshots: number
  }
  assert.deepEqual([after.hookInvocations, after.capturesStored, after.captureFailures, after.sessionsWithSnapshots], [2, 1, 0, 1])
  await p.cleanup()
})

test("list returns tracked-session summaries", async () => {
  const p = await makePlugin()
  p.hook(fixtureEvent())
  const output = (await p.call("list")) as { sessions: { sessionID: string; lastEstimatedInputTokens: number }[] }
  assert.equal(output.sessions.length, 1)
  assert.equal(output.sessions[0]!.sessionID, "ses_test")
  assert.ok(output.sessions[0]!.lastEstimatedInputTokens > 0)
  await p.cleanup()
})

test("cleanup disposes registrations and aborts the event stream", async () => {
  const p = await makePlugin()
  await p.cleanup()
  assert.ok(p.disposed.includes("hook:context"))
  assert.ok(p.disposed.includes("rpc"))
})

test("regression: a setup step that throws releases what setup already acquired", async () => {
  const context = createPluginContext()
  const ctx = context.ctx as {
    session: { hook: unknown }
    event: { subscribe: (input?: { signal?: AbortSignal }) => AsyncIterable<unknown> }
  }
  let subscription: AbortSignal | undefined
  const subscribe = ctx.event.subscribe
  ctx.event.subscribe = input => {
    subscription = input?.signal
    return subscribe(input)
  }
  ctx.session.hook = async () => {
    throw new Error("host refused the hook")
  }
  try {
    await assert.rejects(Promise.resolve(plugin.setup(context.ctx as never)), /host refused the hook/)
    assert.ok(context.disposed.includes("rpc"), "the RPC registration made before the failure is disposed")
    assert.equal(subscription?.aborted, true, "the event subscription is aborted")
  } finally {
    context.removeState()
  }
})

test("options are clamped to sane ranges", () => {
  const resolved = parseOptions({ maxSessions: 9_999, maxSnapshotsPerSession: 0, mcpRefreshMs: -5, maxRankedTools: 1_000 })
  assert.equal(resolved.maxSessions, 500)
  assert.equal(resolved.maxSnapshotsPerSession, 1)
  assert.equal(resolved.mcpRefreshMs, 0)
  assert.equal(resolved.maxRankedTools, 50)
  assert.deepEqual(parseOptions(null).maxSessions === 50 && parseOptions("junk").maxRankedTools === 12, true)
})

test("the plugin id matches the rpc id", () => {
  // Plugin.define returns the definition; the exported default carries id + setup.
  assert.equal((plugin as { id: string }).id, ContextDoctor.id)
})

test("the default export is the plugin definition itself (guards the entry shim)", () => {
  // The OpenCode loader imports the package root and calls `default.setup`.
  // A re-export mistake (namespace object, wrapped value) must fail here.
  assert.equal(typeof plugin.setup, "function")
  assert.equal(plugin.id, "context-doctor")
})

test("regression: a capture made the moment setup returns is persisted, although the worker is still booting", async () => {
  // setup() returns before the persistence worker has answered init. The hook
  // fires right away here, inside that window; the capture must still reach
  // disk (markDirty used to drop marks made while persistence was `pending`).
  const session = await startPlugin(plugin, { pluginOptions: { mcpRefreshMs: 0, persistDebounceMs: 100 } })
  try {
    session.context.contextHook()(fixtureEvent())
    await waitUntilFlushed(session)
    const stats = (await session.call("stats")) as { available: boolean; totals: { sessions: number; snapshots: number } }
    assert.deepEqual([stats.available, stats.totals.sessions, stats.totals.snapshots], [true, 1, 1], "the very first capture is on disk")
  } finally {
    await session.cleanup()
  }
})

// ---------------------------------------------------------------------------
// entry-point paths only the full plugin exercises
// ---------------------------------------------------------------------------

test("the MCP name cache refreshes on its interval, and later captures regroup tools accordingly", async () => {
  let servers: unknown[] = [] // nothing configured at setup: every tool groups as "other"
  const session = await startPlugin(plugin, {
    pluginOptions: { mcpRefreshMs: 100, persist: false },
    mcpList: async () => ({ location: { directory: "/work/project" }, data: servers }),
  })
  try {
    const hook = session.context.contextHook()
    hook(fixtureEvent())
    const before = (await session.call("report", { sessionID: "ses_test" })) as ReportPayload
    assert.deepEqual(before.tools.groups.map(group => [group.kind, group.name]), [["other", "other"]], "no MCP server names are known yet")

    servers = [{ name: "github" }]
    // Only a capture taken AFTER the refresh sees the new grouping, so keep capturing (with changed content, so it is stored).
    await waitUntil(
      async () => {
        hook(fixtureEvent({ messages: [...fixtureEvent().messages, { role: "user", content: [{ type: "text", text: `grouping probe ${Date.now()}` }] } as never] }))
        const report = (await session.call("report", { sessionID: "ses_test" })) as ReportPayload
        return report.tools.groups.some(group => group.kind === "mcp-server" && group.name === "github")
      },
      { label: "the MCP name cache to refresh and regroup github_create_issue", timeoutMs: 3_000 },
    )
  } finally {
    await session.cleanup()
  }
})

test("hostile values on the public event stream neither break the subscription nor change any state", async () => {
  const p = await makePlugin()
  try {
    p.hook(fixtureEvent())
    p.pushEvent({
      get type() {
        throw new Error("malformed event")
      },
    })
    for (const junk of [null, undefined, 5, "session.usage.updated", [], true]) p.pushEvent(junk)
    // The subscription is still alive: a valid event that follows is applied.
    p.pushEvent({ type: "session.usage.updated", created: 60, location: { directory: "/work/project" }, data: { sessionID: "ses_test", tokens: { input: 400_000, output: 9, reasoning: 0, cache: { read: 0, write: 0 } } } })
    await waitUntil(async () => ((await p.call("report", { sessionID: "ses_test" })) as ReportPayload).reported.cumulative?.tokens.input === 400_000, { label: "the usage event after the hostile ones to be applied" })
  } finally {
    await p.cleanup()
  }
})

test("a failing event stream ends the subscription quietly: no unhandled error, RPC keeps answering, cleanup runs", async () => {
  const context = createPluginContext({ pluginOptions: { mcpRefreshMs: 0 } })
  let subscriptions = 0
  // The stream delivers its one event only once the test opens the gate (i.e.
  // after the session exists: events for untracked sessions are ignored).
  let open = () => {}
  const gate = new Promise<void>(resolve => void (open = resolve))
  // …and then blows up.
  ;(context.ctx as { event: { subscribe: () => unknown } }).event.subscribe = () => {
    subscriptions += 1
    return (async function* () {
      await gate
      yield { type: "session.usage.updated", created: 60, location: { directory: "/work/project" }, data: { sessionID: "ses_test", tokens: { input: 7_000, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } } }
      throw new Error("the event stream exploded")
    })()
  }
  const cleanup = (await plugin.setup(context.ctx as never)) as () => Promise<void>
  try {
    context.contextHook()(fixtureEvent())
    open()
    await waitUntil(
      async () => (((await context.handlers().report!({ sessionID: "ses_test" }, callContext)) as ReportPayload).reported.cumulative?.tokens.input ?? 0) === 7_000,
      { label: "the single event the stream delivered to be applied" },
    )
    assert.equal(subscriptions, 1, "the plugin subscribes exactly once")
    // The stream has thrown by now; every RPC method still answers.
    await context.handlers().list!({}, callContext)
    await context.handlers().diagnostics!({}, callContext)
    await context.handlers().stats!({}, callContext)
  } finally {
    await cleanup()
    context.removeState()
  }
})

test("a failing capture whose event even refuses to yield its session id is counted and never thrown to the host", async () => {
  const p = await makePlugin()
  try {
    const event = {
      ...fixtureEvent(),
      get system() {
        throw new Error("analysis exploded")
      },
      get sessionID() {
        throw new Error("no session id for you")
      },
    }
    assert.doesNotThrow(() => p.hook(event), "the hook callback must never throw into the host")
    const diagnostics = (await p.call("diagnostics")) as { hookInvocations: number; capturesStored: number; captureFailures: number; sessionsWithErrorOnly: number; lastFailureCode: string }
    assert.deepEqual(
      [diagnostics.hookInvocations, diagnostics.capturesStored, diagnostics.captureFailures, diagnostics.sessionsWithErrorOnly, diagnostics.lastFailureCode],
      [1, 0, 1, 0, "analysis-failed"],
      "the failure is counted; without a session id no per-session entry can exist",
    )
    assert.deepEqual(((await p.call("list")) as { sessions: unknown[] }).sessions, [])
  } finally {
    await p.cleanup()
  }
})

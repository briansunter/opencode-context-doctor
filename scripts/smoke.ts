/**
 * Standalone V2 smoke check - run with: bun run smoke
 *
 * Loads the plugin exactly as a module (the real "@opencode/plugin" runtime:
 * Plugin.define and Rpc.define execute at import time), drives one context
 * hook observation and every RPC method against the in-memory host from
 * test/support/plugin-harness.ts, and verifies cleanup plus a
 * reload-equivalent persistence roundtrip. No OpenCode config is read or
 * written, no server is started, and no model calls are made.
 *
 * Unlike the test suites this is a single linear script with plain asserts and
 * a SMOKE_OK / SMOKE_FAILED verdict, so it can gate a release from CI output.
 */
import { Plugin } from "@opencode/plugin"
import plugin from "../src/index.ts"
import { ContextDoctor } from "../src/rpc.ts"
import { fixtureEvent } from "../test/support/fixtures.ts"
import { callContext, createPluginContext } from "../test/support/plugin-harness.ts"
import { sleep } from "../test/support/tmp.ts"
import { formatReportLines } from "../src/dashboard/text-report.ts"

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`SMOKE FAILED: ${message}`)
}

// One host context is reused for both plugin "generations" below: the second
// setup must see the first one's state directory (the plugin-reload equivalent).
const host = createPluginContext({ appVersion: "2.0.30-smoke" })
const rpcHandlers = () => host.handlers()
const emitted = host.emitted
const disposed = host.disposed

async function main(): Promise<void> {
  assert(typeof Plugin.define === "function", "@opencode/plugin runtime loaded")
  // The host context refuses any registration whose definition id is not
  // "context-doctor"; pin that the exported contract carries exactly that id,
  // so "registered definition === exported contract" holds by transitivity.
  assert(ContextDoctor.id === "context-doctor", "rpc contract id")

  const cleanup = (await plugin.setup(host.ctx as never)) as () => void | Promise<void>
  const hookCallback = host.contextHook()
  assert(
    typeof rpcHandlers().list === "function" && typeof rpcHandlers().report === "function" && typeof rpcHandlers().diagnostics === "function" && typeof rpcHandlers().stats === "function",
    "rpc methods registered",
  )

  // FIRST-capture failure on a fresh session: must be visible, never dropped.
  const poisoned = fixtureEvent({ sessionID: "ses_boom" }) as unknown as Record<string, unknown>
  Object.defineProperty(poisoned, "system", {
    get() {
      throw new Error("first capture exploded")
    },
  })
  hookCallback(poisoned)
  let diag = (await rpcHandlers().diagnostics!({}, callContext)) as { hookInvocations: number; capturesStored: number; captureFailures: number; sessionsWithErrorOnly: number; instanceDirectory: string }
  assert(diag.hookInvocations === 1 && diag.capturesStored === 0 && diag.captureFailures === 1, "first-capture failure counted")
  assert(diag.sessionsWithErrorOnly === 1 && diag.instanceDirectory === "/work/project", "error-only session and instance location exposed")
  const boom = (await rpcHandlers().report!({ sessionID: "ses_boom" }, callContext)) as { type: string; data: { reason: string; hookErrorCount: number } }
  assert(boom.type === "unknown_session" && boom.data.reason === "hook_error" && boom.data.hookErrorCount === 1, "typed hook_error reason for failed session")

  const event = fixtureEvent()
  const before = JSON.stringify(event)
  hookCallback(event)
  assert(JSON.stringify(event) === before, "hook observation is non-mutating")
  assert(emitted.length === 1 && (emitted[0]!.data as { estimatedInputTokens: number }).estimatedInputTokens > 0, "captured event emitted")

  const list = (await rpcHandlers().list!({}, callContext)) as { sessions: { sessionID: string }[] }
  assert(list.sessions.length === 1 && list.sessions[0]!.sessionID === "ses_test", "rpc list returns the tracked session")

  const errorCase = (await rpcHandlers().report!({ sessionID: "ses_none" }, callContext)) as { type: string }
  assert(errorCase.type === "unknown_session", "typed unknown_session error")

  const report = (await rpcHandlers().report!({ sessionID: "ses_test" }, callContext)) as {
    totals: { estimatedInputTokens: number }
    reported: { cumulative: { source: string } }
    tools: { ranked: { id: string; group: { name: string } }[] }
  }
  assert(report.totals.estimatedInputTokens > 0, "report has estimates")
  assert(report.reported.cumulative.source === "session.context-sum", "reported usage resolved")
  assert(report.tools.ranked.some(t => t.id === "github_create_issue" && t.group.name === "github"), "mcp grouping applied")

  const lines = formatReportLines(report as never)
  assert(lines.length > 20 && !lines.join("\n").includes("undefined"), "report renders")

  // Same-location cumulative usage event is applied (replace, not sum).
  host.channel.push({ type: "session.usage.updated", created: 99, location: { directory: "/work/project" }, data: { sessionID: "ses_test", tokens: { input: 5_000, output: 10, cache: { read: 0, write: 0 } } } })
  await sleep(20)
  const updated = (await rpcHandlers().report!({ sessionID: "ses_test" }, callContext)) as { reported: { cumulative: { tokens: { input: number } } } }
  assert(updated.reported.cumulative.tokens.input === 5_000, "live usage event applied")

  const diag2 = (await rpcHandlers().diagnostics!({}, callContext)) as { hookInvocations: number; capturesStored: number; captureFailures: number; sessionsWithSnapshots: number; persistence?: { status: string } }
  assert(diag2.hookInvocations === 2 && diag2.capturesStored === 1 && diag2.captureFailures === 1 && diag2.sessionsWithSnapshots === 1, "diagnostics counters reconcile")

  await cleanup()
  assert(disposed.includes("hook:context") && disposed.includes("rpc"), "cleanup disposes registrations")

  // Persistence roundtrip: a second plugin instance on the same state
  // directory must hydrate the flushed snapshot (plugin-reload equivalent).
  const secondSetup = (await plugin.setup(host.ctx as never)) as () => void | Promise<void>
  for (let i = 0; i < 500; i += 1) {
    const probe = (await rpcHandlers().diagnostics!({}, callContext)) as { persistence?: { status?: string; hydratedSessions?: number } }
    if (probe.persistence?.status === "active" && (probe.persistence?.hydratedSessions ?? 0) > 0) break
    await sleep(5)
  }
  const hydrated = (await rpcHandlers().diagnostics!({}, callContext)) as { persistence?: { status: string; hydratedSessions: number; dbPath?: string; retention?: { byteBudgetBytes: number } } }
  assert(hydrated.persistence?.status === "active", "persistence active")
  assert((hydrated.persistence?.hydratedSessions ?? 0) >= 1, "snapshot survived the reload-equivalent restart")
  // The database must live inside this instance's own private state directory.
  assert(
    typeof hydrated.persistence?.dbPath === "string" && hydrated.persistence.dbPath.startsWith(host.storageDirectory + "/"),
    `own state directory reported (dbPath ${hydrated.persistence?.dbPath} is not inside the private state directory)`,
  )
  const stats = (await rpcHandlers().stats!({ topN: 5 }, callContext)) as { available: boolean; totals: { sessions: number } }
  assert(stats.available === true && stats.totals.sessions >= 1, "cross-location stats answer from persisted rows")
  await secondSetup()
  host.removeState()

  console.log("SMOKE_OK: plugin loaded, hook observed non-mutatingly, list + report + typed errors + usage event + persistence roundtrip + stats + cleanup all verified")
}

void main().catch(error => {
  console.error("SMOKE_FAILED:", error instanceof Error ? error.message : error)
  process.exitCode = 1
})

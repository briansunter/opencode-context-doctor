/**
 * The wire contract, enforced on REAL payloads.
 *
 * rpc.test.ts validates hand-built payloads against the RPC schemas. The
 * TypeScript types those schemas mirror are hand-kept, so what actually proves
 * the lockstep is validating what the server really returns - and the shapes
 * that only exist with a live persistence worker behind them (`stats`, and the
 * `persistence` block of `diagnostics`) had never been validated at all before
 * this suite.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { ContextDoctor } from "../src/rpc.ts"
import plugin from "../src/index.ts"
import type { SchemaLike } from "./support/schema-validator.ts"
import { validate } from "./support/schema-validator.ts"
import { startPlugin, waitUntilFlushed, type PluginSession } from "./support/plugin-harness.ts"
import { fixtureEvent } from "./support/fixtures.ts"

type Methods = Record<string, { input?: SchemaLike; output?: SchemaLike; errors?: Record<string, SchemaLike> }>
const methods = ContextDoctor.methods as unknown as Methods
const capturedEventSchema = (ContextDoctor.events as unknown as { captured: { schema: SchemaLike } }).captured.schema

/** A plugin with a fast debounce, so a flush lands in ~100 ms instead of 1.5 s. */
async function start(): Promise<PluginSession> {
  return startPlugin(plugin, { pluginOptions: { mcpRefreshMs: 0, persistDebounceMs: 100 } })
}

async function capture(session: PluginSession, sessionID = "ses_test"): Promise<void> {
  session.context.contextHook()(fixtureEvent({ sessionID }))
}

const valid = (label: string, schema: SchemaLike | undefined, payload: unknown): void => {
  assert.deepEqual(validate(schema, payload), [], `${label} must satisfy the RPC schema`)
}

test("the real `list` payload satisfies its schema", async () => {
  const session = await start()
  try {
    valid("empty list", methods.list!.output, await session.call("list"))
    await capture(session)
    await capture(session, "ses_two")
    const list = (await session.call("list")) as { sessions: unknown[] }
    assert.equal(list.sessions.length, 2)
    valid("populated list", methods.list!.output, list)
  } finally {
    await session.cleanup()
  }
})

test("the real `report` payload and each of its three error payloads satisfy their schemas", async () => {
  const session = await start()
  try {
    await capture(session)
    session.context.contextHook()({ ...fixtureEvent({ sessionID: "ses_boom" }), get system() { throw new Error("boom") } })
    const report = await session.call("report", { sessionID: "ses_test" })
    assert.ok("totals" in (report as object))
    valid("report", methods.report!.output, report)

    const errors = methods.report!.errors!
    for (const [label, input, type] of [
      ["missing session id", {}, "invalid_input"],
      ["empty session id", { sessionID: "" }, "invalid_input"],
      ["never observed", { sessionID: "ses_elsewhere" }, "unknown_session"],
      ["captures failed", { sessionID: "ses_boom" }, "unknown_session"],
    ] as const) {
      const error = (await session.call("report", input)) as { type: string; message: string; data: unknown }
      assert.equal(error.type, type, label)
      valid(`${label}: ${type}`, errors[type], error.data)
    }
    const reasons = [
      ((await session.call("report", { sessionID: "ses_elsewhere" })) as { data: { reason: string } }).data.reason,
      ((await session.call("report", { sessionID: "ses_boom" })) as { data: { reason: string } }).data.reason,
    ]
    assert.deepEqual(reasons, ["no_capture", "hook_error"])
  } finally {
    await session.cleanup()
  }
})

test("the real `diagnostics` payload satisfies its schema before captures, after captures, and once persistence has flushed", async () => {
  const session = await start()
  try {
    const fresh = (await session.call("diagnostics")) as { persistence?: { status: string } }
    valid("diagnostics (fresh)", methods.diagnostics!.output, fresh)
    await capture(session)
    await waitUntilFlushed(session)
    const loaded = (await session.call("diagnostics")) as { persistence: { status: string; flushes: number; totals?: unknown } }
    valid("diagnostics (after flush)", methods.diagnostics!.output, loaded)
    assert.equal(loaded.persistence.status, "active")
    assert.ok(loaded.persistence.flushes >= 1)
    assert.ok(loaded.persistence.totals !== undefined, "the persistence block carries the worker's database totals")
    assert.equal(((await session.call("diagnostics")) as { hookInvocations: number }).hookInvocations, 1)
  } finally {
    await session.cleanup()
  }
})

test("the real `stats` payload satisfies its schema for every topN a caller can send, with the bound applied", async () => {
  const session = await start()
  try {
    await capture(session)
    await capture(session, "ses_two")
    await capture(session, "ses_three")
    await waitUntilFlushed(session)
    // The contract's bound: an integer clamped to [1, 50]; anything else is 15.
    const bound = (topN: unknown): number => (typeof topN === "number" && Number.isFinite(topN) ? Math.min(50, Math.max(1, Math.round(topN))) : 15)
    for (const topN of [undefined, 1, 2, 3, 5, 50, 51, 999, 0, -3, 2.7, "5", null]) {
      const stats = (await session.call("stats", typeof topN === "undefined" ? {} : { topN })) as { available: boolean; sessions: unknown[]; totals: { sessions: number } }
      valid(`stats (topN ${String(topN)})`, methods.stats!.output, stats)
      assert.deepEqual([stats.available, stats.totals.sessions, stats.sessions.length], [true, 3, Math.min(3, bound(topN))], `topN ${String(topN)}`)
    }
  } finally {
    await session.cleanup()
  }
})

test("with persistence disabled, `stats` is an explicit, schema-valid 'disabled' answer", async () => {
  const session = await startPlugin(plugin, { pluginOptions: { mcpRefreshMs: 0, persist: false } })
  try {
    await capture(session)
    const stats = (await session.call("stats")) as { available: boolean; reason?: string; sessions: unknown[]; totals: { sessions: number } }
    valid("stats (disabled)", methods.stats!.output, stats)
    assert.deepEqual([stats.available, stats.reason, stats.sessions.length, stats.totals.sessions], [false, "disabled", 0, 0])
    const diagnostics = (await session.call("diagnostics")) as { persistence?: unknown }
    valid("diagnostics (no persistence)", methods.diagnostics!.output, diagnostics)
    assert.equal(diagnostics.persistence, undefined, "no persistence block is claimed when persistence is off")
    const report = (await session.call("report", { sessionID: "ses_test" })) as { totals: { estimatedInputTokens: number } }
    assert.ok(report.totals.estimatedInputTokens > 0, "per-session analytics still work from memory")
  } finally {
    await session.cleanup()
  }
})

test("every `captured` event the server emits satisfies the event schema and carries ids and totals only", async () => {
  const session = await start()
  try {
    await capture(session)
    session.context.contextHook()(fixtureEvent()) // identical re-observation: no event
    await capture(session, "ses_two")
    await capture(session)
    assert.equal(session.context.emitted.length, 2, "one event per STORED snapshot")
    for (const event of session.context.emitted) {
      assert.equal(event.name, "captured")
      valid("captured event", capturedEventSchema, event.data)
      assert.deepEqual(Object.keys(event.data as object).sort(), ["capturedAt", "estimatedInputTokens", "sessionID"])
    }
  } finally {
    await session.cleanup()
  }
})

test("the schemas reject what they are documented to reject (the validator is not vacuous)", () => {
  // A guard on this suite itself: if validate() accepted everything, every
  // assertion above would be meaningless.
  assert.ok(validate(methods.report!.output, { version: 1 }).length > 0, "a truncated report is rejected")
  assert.ok(validate(methods.list!.output, { sessions: [{ sessionID: 7 }] }).length > 0)
  assert.ok(validate(methods.diagnostics!.output, { instanceDirectory: "/x", hookInvocations: 0, capturesStored: 0, captureFailures: 0, sessionsWithSnapshots: 0, sessionsWithErrorOnly: 0, maxSessions: 1, maxSnapshotsPerSession: 1, errata: true }).some(error => error.includes("errata")), "additional keys are rejected")
  assert.ok(validate(methods.stats!.output, { version: 1 }).length > 0)
  assert.ok(validate(capturedEventSchema, { sessionID: "s", capturedAt: 1, estimatedInputTokens: 1, raw: "text" }).some(error => error.includes("raw")))
  assert.ok(validate(methods.report!.errors!.unknown_session, { sessionID: "s", reason: "kaput" }).some(error => error.includes("not in enum")))
})

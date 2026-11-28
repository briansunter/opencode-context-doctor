/**
 * The closed error vocabularies (src/shared/error-codes.ts) and their
 * lockstep with the RPC schemas.
 *
 * Free-form error text can echo serialized prompt content, so the plugin only
 * ever stores and emits members of these lists. The RPC schemas embed the same
 * lists as enums; if the two drifted, a legitimate code would be rejected on
 * the wire (or an illegitimate string would be accepted).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { HOOK_ERROR_CODES, isHookErrorCode, PERSIST_ERROR_CODES } from "../../src/shared/error-codes.ts"
import { ContextDoctor } from "../../src/rpc.ts"
import { validate, type SchemaLike } from "../support/schema-validator.ts"

const enumOf = (schema: SchemaLike | undefined, ...path: string[]): readonly unknown[] => {
  let node: unknown = schema
  for (const key of path) node = (node as { properties?: Record<string, unknown> }).properties?.[key]
  return (node as { enum?: readonly unknown[] }).enum ?? []
}

test("the vocabularies are exactly the documented codes", () => {
  assert.deepEqual(HOOK_ERROR_CODES, ["analysis-failed"])
  assert.deepEqual(PERSIST_ERROR_CODES, [
    "worker-spawn-failed",
    "db-open-failed",
    "db-corrupt",
    "init-failed",
    "flush-failed",
    "busy-timeout",
    "hydrate-failed",
    "payload-invalid",
    "query-failed",
    "health-unavailable",
    "timeout",
    "disabled",
  ])
})

test("codes are unique, lowercase identifiers, and the two vocabularies are disjoint", () => {
  for (const [name, codes] of [["HOOK_ERROR_CODES", HOOK_ERROR_CODES], ["PERSIST_ERROR_CODES", PERSIST_ERROR_CODES]] as const) {
    assert.equal(new Set(codes).size, codes.length, `${name} has duplicates`)
    for (const code of codes) assert.match(code, /^[a-z]+(-[a-z]+)*$/, `${name}: "${code}" is not a kebab-case identifier`)
    for (const code of codes) assert.ok(!/\s/.test(code), `${name}: "${code}" must not contain whitespace (it is not a sentence)`)
  }
  assert.deepEqual(HOOK_ERROR_CODES.filter(code => (PERSIST_ERROR_CODES as readonly string[]).includes(code)), [])
})

test("isHookErrorCode accepts exactly the hook vocabulary", () => {
  assert.equal(isHookErrorCode("analysis-failed"), true)
  for (const other of ["", "ANALYSIS-FAILED", "analysis-failed ", " Analysis-failed", "db-corrupt", "disabled", "__proto__", "toString", "constructor"]) {
    assert.equal(isHookErrorCode(other), false, JSON.stringify(other))
  }
})

const methods = ContextDoctor.methods as unknown as Record<string, { output?: SchemaLike; errors?: Record<string, SchemaLike> }>

test("the RPC schemas embed these exact vocabularies (lockstep)", () => {
  assert.deepEqual(enumOf(methods.report!.errors!.unknown_session!, "lastErrorCode"), [...HOOK_ERROR_CODES])
  assert.deepEqual(enumOf(methods.report!.errors!.unknown_session!, "reason"), ["no_capture", "hook_error"])
  assert.deepEqual(enumOf(methods.diagnostics!.output, "lastFailureCode"), [...HOOK_ERROR_CODES])
  assert.deepEqual(enumOf(methods.diagnostics!.output, "persistence", "lastErrorCode"), [...PERSIST_ERROR_CODES])
  assert.deepEqual(enumOf(methods.stats!.output, "reason"), [...PERSIST_ERROR_CODES])
})

test("every code the server can emit is accepted by its schema", () => {
  // A sample of real failure codes on real error payloads.
  const unknown = methods.report!.errors!.unknown_session!
  for (const code of HOOK_ERROR_CODES) {
    assert.deepEqual(validate(unknown, { sessionID: "ses_x", reason: "hook_error", lastErrorCode: code }), [])
  }
  const persistence: Record<string, unknown> = { status: "degraded", mode: "sqlite-worker", flushes: 0, flushFailures: 0, flushedSessions: 0, dirtySessions: 0, hydratedSessions: 0, retention: { maxAgeMs: 1_000, byteBudgetBytes: 1, maxSessionsPerLocation: 1 } }
  for (const code of PERSIST_ERROR_CODES) assert.deepEqual(validate(methods.diagnostics!.output, { instanceDirectory: "/x", hookInvocations: 0, capturesStored: 0, captureFailures: 0, sessionsWithSnapshots: 0, sessionsWithErrorOnly: 0, maxSessions: 1, maxSnapshotsPerSession: 1, persistence: { ...persistence, lastErrorCode: code } }), [])
  for (const code of PERSIST_ERROR_CODES) assert.deepEqual(validate(methods.stats!.output, { ...unavailableStats(), reason: code }), [], `stats reason ${code}`)
})

function unavailableStats(): Record<string, unknown> {
  return {
    version: 1,
    available: false,
    reason: "disabled",
    generatedAt: 1,
    coverage: "captured-sessions",
    totals: { locations: 0, sessions: 0, snapshots: 0, payloadBytes: 0, rawBytes: 0 },
    context: { sessionsWithSnapshots: 0, avgLatestEstimatedInputTokens: 0, peakEstimatedInputTokens: 0, perModel: [] },
    sessions: [],
    locations: [],
    retention: { byteBudgetBytes: 1, maxAgeMs: 1_000, maxSessionsPerLocation: 1, sessions: 0, snapshots: 0 },
    notes: [],
  }
}

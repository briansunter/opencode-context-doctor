/**
 * Hook diagnostics counters (src/server/diagnostics.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { createHookDiagnostics } from "../../src/server/diagnostics.ts"
import { HOOK_ERROR_CODES } from "../../src/shared/error-codes.ts"

test("a fresh instance reports zero counters and omits the failure fields entirely", () => {
  assert.deepEqual(createHookDiagnostics().snapshot(), { hookInvocations: 0, capturesStored: 0, captureFailures: 0 })
})

test("invocations, stored captures, and failures are counted independently", () => {
  let clock = 1_000
  const diagnostics = createHookDiagnostics(() => clock)
  diagnostics.recordInvocation()
  diagnostics.recordInvocation()
  diagnostics.recordStored()
  clock = 2_000
  diagnostics.recordFailure(HOOK_ERROR_CODES[0])
  diagnostics.recordInvocation()
  diagnostics.recordStored()
  assert.deepEqual(diagnostics.snapshot(), { hookInvocations: 3, capturesStored: 2, captureFailures: 1, lastFailureAt: 2_000, lastFailureCode: "analysis-failed" })
})

test("only the most recent failure is remembered (time and code), while the count accumulates", () => {
  let clock = 0
  const diagnostics = createHookDiagnostics(() => clock)
  for (const at of [5, 50, 500]) {
    clock = at
    diagnostics.recordFailure("analysis-failed")
  }
  assert.deepEqual(diagnostics.snapshot(), { hookInvocations: 0, capturesStored: 0, captureFailures: 3, lastFailureAt: 500, lastFailureCode: "analysis-failed" })
})

test("snapshots are plain, bounded data with no function or error references", () => {
  const diagnostics = createHookDiagnostics(() => 42)
  diagnostics.recordFailure(HOOK_ERROR_CODES[0])
  const snapshot = diagnostics.snapshot()
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, "survives JSON round-trip (it is an RPC payload)")
  for (const value of Object.values(snapshot)) assert.ok(typeof value === "number" || typeof value === "string")
})

test("instances are independent and a snapshot does not change afterwards", () => {
  const a = createHookDiagnostics()
  const b = createHookDiagnostics()
  a.recordStored()
  const taken = a.snapshot()
  a.recordStored()
  assert.deepEqual(b.snapshot().hookInvocations, 0)
  assert.equal(taken.capturesStored, 1, "a snapshot is a copy, not a live view")
  assert.equal(a.snapshot().capturesStored, 2)
})

test("the failure code is typed to the closed vocabulary (compile-time)", () => {
  // Types are erased at runtime, so this is a compile-time check only: free-form
  // text is not assignable to HookErrorCode and `bun run typecheck` rejects it.
  // @ts-expect-error free-form text is not assignable to the closed vocabulary
  const notACode: Parameters<ReturnType<typeof createHookDiagnostics>["recordFailure"]>[0] = "exploded near SECRET"
  void notACode
  assert.ok(true)
})

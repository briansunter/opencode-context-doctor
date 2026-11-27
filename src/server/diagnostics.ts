/**
 * Instance-level diagnostics for the context hook.
 *
 * These counters survive store eviction and make the three failure modes
 * distinguishable from outside the process: the hook never firing
 * (invocations 0), the hook firing but failing (failures > 0), and healthy.
 *
 * Only fixed codes are ever recorded. Free-form error text, stacks, and causes
 * can echo serialized prompt content, and host log capture would persist them,
 * so nothing of that kind is accepted by this interface at all.
 */
import type { HookErrorCode } from "../shared/error-codes.ts"

export interface HookDiagnosticsSnapshot {
  readonly hookInvocations: number
  readonly capturesStored: number
  readonly captureFailures: number
  readonly lastFailureAt?: number
  /** Fixed code from HOOK_ERROR_CODES; never a free-form message. */
  readonly lastFailureCode?: string
}

export interface HookDiagnostics {
  /** Every invocation of the context hook, successful or not. */
  recordInvocation(): void
  /** A snapshot that was actually stored (unchanged re-observations do not count). */
  recordStored(): void
  recordFailure(code: HookErrorCode): void
  /** A bounded, content-free snapshot for the diagnostics RPC payload. */
  snapshot(): HookDiagnosticsSnapshot
}

export function createHookDiagnostics(now: () => number = () => Date.now()): HookDiagnostics {
  let hookInvocations = 0
  let capturesStored = 0
  let captureFailures = 0
  let lastFailureAt: number | undefined
  let lastFailureCode: HookErrorCode | undefined
  return {
    recordInvocation() {
      hookInvocations += 1
    },
    recordStored() {
      capturesStored += 1
    },
    recordFailure(code) {
      captureFailures += 1
      lastFailureAt = now()
      lastFailureCode = code
    },
    snapshot: () => ({
      hookInvocations,
      capturesStored,
      captureFailures,
      ...(lastFailureAt !== undefined ? { lastFailureAt } : {}),
      ...(lastFailureCode !== undefined ? { lastFailureCode } : {}),
    }),
  }
}

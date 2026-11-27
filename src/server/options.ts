/**
 * Server plugin options: the resolved, validated configuration.
 *
 * Every numeric option is clamped to a documented range, so a malformed config
 * can never produce an unbounded store, a zero-interval refresh timer, or a
 * negative retention budget. Unknown options are ignored; non-numeric values
 * fall back to the defaults documented in the README.
 */
import { persistDefaults } from "../persist/defaults.ts"
import { clampInt } from "../shared/numeric.ts"

export interface ResolvedOptions {
  readonly maxSessions: number
  readonly maxSnapshotsPerSession: number
  readonly sessionIdleMs: number
  /** MCP server-name cache refresh interval; 0 disables periodic refresh. */
  readonly mcpRefreshMs: number
  readonly maxRankedTools: number
  readonly maxLargestMessages: number
  /** Disk persistence (default on). */
  readonly persist: boolean
  /** Overrides the default user state directory for this plugin's own database. */
  readonly storageDirectory?: string
  readonly persistMaxAgeMs: number
  readonly persistByteBudgetBytes: number
  readonly persistDebounceMs: number
}

/** Range of each numeric option, in the order they appear in ResolvedOptions. */
export const OPTION_RANGES = Object.freeze({
  maxSessions: [1, 500, 50],
  maxSnapshotsPerSession: [1, 200, 20],
  sessionIdleMs: [1_000, 2_592_000_000, 24 * 60 * 60 * 1000],
  mcpRefreshMs: [0, 3_600_000, 60_000],
  maxRankedTools: [1, 50, 12],
  maxLargestMessages: [1, 20, 5],
  persistMaxAgeMs: [3_600_000, 365 * 24 * 60 * 60 * 1000, persistDefaults.maxAgeMs],
  persistByteBudgetBytes: [1_048_576, 1_073_741_824, persistDefaults.byteBudgetBytes],
  persistDebounceMs: [100, 60_000, persistDefaults.debounceMs],
} as const)

export function parseOptions(raw: unknown): ResolvedOptions {
  const options = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  return {
    maxSessions: clampInt(options.maxSessions, ...OPTION_RANGES.maxSessions),
    maxSnapshotsPerSession: clampInt(options.maxSnapshotsPerSession, ...OPTION_RANGES.maxSnapshotsPerSession),
    sessionIdleMs: clampInt(options.sessionIdleMs, ...OPTION_RANGES.sessionIdleMs),
    mcpRefreshMs: clampInt(options.mcpRefreshMs, ...OPTION_RANGES.mcpRefreshMs),
    maxRankedTools: clampInt(options.maxRankedTools, ...OPTION_RANGES.maxRankedTools),
    maxLargestMessages: clampInt(options.maxLargestMessages, ...OPTION_RANGES.maxLargestMessages),
    persist: options.persist !== false,
    ...(typeof options.storageDirectory === "string" && options.storageDirectory.length > 0
      ? { storageDirectory: options.storageDirectory }
      : {}),
    persistMaxAgeMs: clampInt(options.persistMaxAgeMs, ...OPTION_RANGES.persistMaxAgeMs),
    persistByteBudgetBytes: clampInt(options.persistByteBudgetBytes, ...OPTION_RANGES.persistByteBudgetBytes),
    persistDebounceMs: clampInt(options.persistDebounceMs, ...OPTION_RANGES.persistDebounceMs),
  }
}

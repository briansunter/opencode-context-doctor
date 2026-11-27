/**
 * Persistence defaults and internal tunables. Pure constants, shared by the
 * server option parser (fallback values) and the persistence manager.
 */
export const persistDefaults = Object.freeze({
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  byteBudgetBytes: 32 * 1024 * 1024,
  debounceMs: 1_500,
  maintenanceIntervalMs: 60_000,
  disposeTimeoutMs: 2_500,
})

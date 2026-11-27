/**
 * Numeric guards shared across layers.
 *
 * The plugin's inputs are host-controlled and user-configured, so every number
 * that crosses a trust boundary (plugin options, hook events, database rows)
 * is coerced through one of these instead of being trusted. They exist once
 * here rather than as per-file copies that drift.
 */

/** The value when it is a finite number, otherwise `fallback` (NaN, Infinity, wrong type, ...); default 0. */
export function finiteOr(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

/**
 * A finite number rounded into the inclusive range [min, max]; anything else
 * yields `fallback` verbatim (the fallback itself is trusted, never clamped).
 */
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

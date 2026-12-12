/**
 * Deterministic number, date, and model formatting primitives shared by the
 * dashboard view model and the plain-text report. Pure functions; every
 * output is stable across runs and locales (UTC, fixed digit grouping).
 */
import type { ReportPayload } from "../types.ts"

function groupDigits(value: number): string {
  const rounded = Math.round(value)
  const sign = rounded < 0 ? "-" : ""
  const digits = Math.abs(rounded).toString()
  let out = ""
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ","
    out += digits[i]!
  }
  return sign + out
}

export function formatTokens(value: number): string {
  return groupDigits(value)
}

export function formatCompact(value: number): string {
  if (Math.abs(value) >= 100_000) return `${(value / 1000).toFixed(0)}k`
  return groupDigits(value)
}

export function formatPercent(ratio: number | undefined, digits = 1): string {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return "n/a"
  return `${(ratio * 100).toFixed(digits)}%`
}

/** Compact ASCII bar chart: filled portion as #, remainder as dots. */
export function formatBar(ratio: number | undefined, width = 10): string {
  const safe = typeof ratio === "number" && Number.isFinite(ratio) ? ratio : 0
  const clamped = Math.max(0, Math.min(1, safe))
  const filled = Math.round(clamped * width)
  return "#".repeat(filled) + ".".repeat(Math.max(0, width - filled))
}

/**
 * Last instant of year 9999. Beyond it toISOString() switches to expanded
 * six-digit years (and past 8.64e15 it throws), which the fixed slices below
 * would mangle.
 */
const MAX_DATE_MS = 253_402_300_799_999

export function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) return "n/a"
  return `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")}Z`
}

export function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_DATE_MS) return "--:--:--"
  return new Date(ms).toISOString().slice(11, 19)
}

export function formatModel(ref: ReportPayload["model"]): string {
  const variant = ref.variant ? ` (variant ${ref.variant})` : ""
  return `${ref.providerID}/${ref.id}${variant}`
}

export function formatReportedTokens(tokens: {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}): string {
  return `in ${formatTokens(tokens.input)} · out ${formatTokens(tokens.output)} · reasoning ${formatTokens(tokens.reasoning)} · cache r ${formatTokens(tokens.cacheRead)} / w ${formatTokens(tokens.cacheWrite)}`
}

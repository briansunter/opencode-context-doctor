/**
 * Number/date/model formatting primitives (src/dashboard/format.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { formatBar, formatClock, formatCompact, formatModel, formatPercent, formatReportedTokens, formatTimestamp, formatTokens } from "../../src/dashboard/format.ts"

test("number formatting is deterministic", () => {
  assert.equal(formatTokens(0), "0")
  assert.equal(formatTokens(999), "999")
  assert.equal(formatTokens(1234567), "1,234,567")
  assert.equal(formatCompact(250_000), "250k")
  assert.equal(formatCompact(999), "999")
  assert.equal(formatPercent(0.36633), "36.6%")
  assert.equal(formatPercent(undefined), "n/a")
  assert.equal(formatTimestamp(1_700_000_000_000), "2023-11-14 22:13:20Z")
})

test("ascii bars render ratios in compact form", () => {
  assert.equal(formatBar(1), "##########")
  assert.equal(formatBar(0), "..........")
  assert.equal(formatBar(0.5, 4), "##..")
  assert.equal(formatBar(undefined), "..........")
  assert.equal(formatBar(2), "##########") // clamped
})


// ---------------------------------------------------------------------------
// the remaining primitives
// ---------------------------------------------------------------------------

test("formatTokens groups every three digits and keeps the sign", () => {
  assert.equal(formatTokens(1), "1")
  assert.equal(formatTokens(1_000), "1,000")
  assert.equal(formatTokens(10_000), "10,000")
  assert.equal(formatTokens(1_000_000), "1,000,000")
  assert.equal(formatTokens(1_234_567_890), "1,234,567,890")
  assert.equal(formatTokens(-1_234), "-1,234")
  assert.equal(formatTokens(-999), "-999")
  assert.equal(formatTokens(1_234.6), "1,235", "rounds to a whole token")
  assert.equal(formatTokens(1_234.4), "1,234")
  assert.equal(formatTokens(-0), "0", "negative zero prints without a sign")
})

test("formatTokens does NOT guard against non-finite input; its callers do", () => {
  // Pinning the division of labor: the primitives are total only for finite
  // numbers. formatHuman (layout.ts) is the guard that turns these into "n/a".
  assert.equal(formatTokens(Number.NaN), "NaN")
  assert.equal(formatCompact(Number.NaN), "NaN")
})

test("formatCompact switches to k at 100,000", () => {
  assert.equal(formatCompact(0), "0")
  assert.equal(formatCompact(999), "999")
  assert.equal(formatCompact(99_999), "99,999", "still exact below 100k")
  assert.equal(formatCompact(100_000), "100k")
  assert.equal(formatCompact(123_456), "123k", "no decimals")
  assert.equal(formatCompact(999_999), "1000k", "does not roll over to M")
  assert.equal(formatCompact(-250_000), "-250k")
})

test("formatPercent honors its digit count and rejects non-finite ratios", () => {
  assert.equal(formatPercent(0), "0.0%")
  assert.equal(formatPercent(0.36633), "36.6%")
  assert.equal(formatPercent(0.36633, 0), "37%")
  assert.equal(formatPercent(0.36633, 3), "36.633%")
  assert.equal(formatPercent(1), "100.0%")
  assert.equal(formatPercent(1.5), "150.0%", "above 100% is not clamped")
  assert.equal(formatPercent(-0.125), "-12.5%")
  for (const ratio of [undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) assert.equal(formatPercent(ratio), "n/a", String(ratio))
})

test("formatBar is an ASCII bar of the requested width", () => {
  assert.equal(formatBar(1), "##########", "the default width is 10")
  assert.equal(formatBar(0), "..........")
  assert.equal(formatBar(0.5, 4), "##..")
  assert.equal(formatBar(0.75, 4), "###.", "rounds to the nearest cell")
  assert.equal(formatBar(0.1, 4), "....", "0.4 of a cell rounds to zero")
  assert.equal(formatBar(0.15, 4), "#...", "0.6 of a cell rounds to one")
  assert.equal(formatBar(undefined), "..........")
  assert.equal(formatBar(2), "##########", "clamped high")
  assert.equal(formatBar(-2), "..........", "clamped low")
  assert.equal(formatBar(0.5, 0), "", "a zero-width bar is empty")
})

test("timestamps and clocks are UTC and explicit about missing values", () => {
  assert.equal(formatTimestamp(0), "n/a")
  assert.equal(formatTimestamp(-1), "n/a")
  assert.equal(formatTimestamp(Number.NaN), "n/a")
  // Finite but beyond what a Date can hold: toISOString() would throw.
  assert.equal(formatTimestamp(9e15), "n/a")
  assert.equal(formatClock(9e15), "--:--:--")
  // Past year 9999 toISOString() uses expanded years, which the slices would mangle.
  assert.equal(formatTimestamp(253_402_300_800_000), "n/a")
  assert.equal(formatClock(253_402_300_800_000), "--:--:--")
  assert.equal(formatTimestamp(253_402_300_799_000), "9999-12-31 23:59:59Z")
  assert.equal(formatTimestamp(Number.POSITIVE_INFINITY), "n/a")
  assert.equal(formatTimestamp(1_700_000_000_000), "2023-11-14 22:13:20Z")
  assert.equal(formatClock(1_700_000_000_000), "22:13:20")
  assert.equal(formatClock(1_700_000_000_000 + 86_400_000), "22:13:20", "the clock has no date: a day later reads the same")
  assert.equal(formatClock(0), "--:--:--")
  assert.equal(formatClock(Number.NaN), "--:--:--")
})

test("formatModel joins provider and id and appends a variant only when present", () => {
  const model = (providerID: string, id: string, variant?: string) => formatModel({ providerID, id, variant })
  assert.equal(model("anthropic", "claude-sonnet-4-5"), "anthropic/claude-sonnet-4-5")
  assert.equal(model("anthropic", "claude-sonnet-4-5", "high"), "anthropic/claude-sonnet-4-5 (variant high)")
  assert.equal(model("p", "m", ""), "p/m", "an empty variant is not shown")
})

test("formatReportedTokens lists all five counters in a fixed order", () => {
  const line = formatReportedTokens({ input: 1_000, output: 20, reasoning: 3, cacheRead: 400, cacheWrite: 50 })
  assert.equal(line, "in 1,000 · out 20 · reasoning 3 · cache r 400 / w 50")
})

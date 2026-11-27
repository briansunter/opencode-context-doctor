/**
 * Number/date/model formatting primitives (src/dashboard/format.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { formatBar, formatCompact, formatPercent, formatTimestamp, formatTokens } from "../../src/dashboard/format.ts"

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


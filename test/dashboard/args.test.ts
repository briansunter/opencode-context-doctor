/**
 * `/context-doctor` argument parsing (src/dashboard/args.ts).
 */
import test from "node:test"
import assert from "node:assert/strict"
import { parseReportArgs } from "../../src/dashboard/args.ts"

test("parseReportArgs extracts mode and lastN, ignoring junk", () => {
  assert.deepEqual(parseReportArgs(undefined), {})
  assert.deepEqual(parseReportArgs(""), {})
  assert.deepEqual(parseReportArgs("short"), { mode: "short" })
  assert.deepEqual(parseReportArgs("tools 5"), { mode: "tools", lastN: 5 })
  assert.deepEqual(parseReportArgs("7"), { lastN: 7 })
  assert.deepEqual(parseReportArgs("detailed banana 0"), { mode: "detailed" }) // 0 invalid, junk ignored
  assert.deepEqual(parseReportArgs("short tools"), { mode: "tools" }) // last mode wins
})


test("whitespace, repetition, and mixed separators are tolerated", () => {
  assert.deepEqual(parseReportArgs("  tools \t 5 \n"), { mode: "tools", lastN: 5 })
  assert.deepEqual(parseReportArgs("short\ndetailed"), { mode: "detailed" }, "the last mode wins")
  assert.deepEqual(parseReportArgs("5 7"), { lastN: 7 }, "the last number wins")
  assert.deepEqual(parseReportArgs("tools tools"), { mode: "tools" })
  assert.deepEqual(parseReportArgs("all all"), { stats: true })
})

test("the history bound is a positive integer, capped at 200", () => {
  for (const token of ["0", "00", "-3", "1.5", "1e3", "٣", "five", "+5", "5x", "0x10"]) {
    const options = parseReportArgs(token)
    assert.equal("lastN" in options, false, `"${token}" is not a history bound`)
  }
  assert.deepEqual(parseReportArgs("1"), { lastN: 1 })
  assert.deepEqual(parseReportArgs("200"), { lastN: 200 })
  assert.deepEqual(parseReportArgs("201"), { lastN: 200 }, "capped")
  assert.deepEqual(parseReportArgs("99999999999999999999"), { lastN: 200 }, "an absurd number is still capped, not NaN")
})

test("'all' and its alias 'stats' select the statistics view and combine with other arguments", () => {
  for (const token of ["all", "stats"]) {
    assert.deepEqual(parseReportArgs(token), { stats: true })
    assert.deepEqual(parseReportArgs(`${token} 4`), { stats: true, lastN: 4 })
    assert.deepEqual(parseReportArgs(`${token} tools`), { stats: true, mode: "tools" }, "both are recorded; the flow decides that stats wins")
  }
  assert.equal("stats" in parseReportArgs("totals"), false, "only the exact alias")
  assert.equal("stats" in parseReportArgs("ALL"), false, "arguments are case-sensitive")
})

test("the result only ever carries the three documented fields", () => {
  for (const input of [undefined, "", "short", "tools 5", "all", "stats detailed 199 banana", "\t\n", "0 -1 all"]) {
    for (const key of Object.keys(parseReportArgs(input))) assert.ok(["mode", "lastN", "stats"].includes(key), `"${input}" produced unexpected field ${key}`)
    const options = parseReportArgs(input)
    if ("mode" in options) assert.ok(["short", "detailed", "tools"].includes(options.mode!))
    if ("lastN" in options) assert.ok(Number.isInteger(options.lastN!) && options.lastN! >= 1 && options.lastN! <= 200)
    if ("stats" in options) assert.equal(options.stats, true)
  }
})

test("every call returns a fresh object (callers may not share one by accident)", () => {
  assert.notEqual(parseReportArgs("tools"), parseReportArgs("tools"))
  assert.deepEqual(parseReportArgs("tools"), parseReportArgs("tools"))
})

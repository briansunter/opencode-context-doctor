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


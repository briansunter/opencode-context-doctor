import test from "node:test"
import assert from "node:assert/strict"
import { countCharacters, defaultRatios, estimateJsonTokens, estimateTextTokens, isCJKChar, maxSerializedCharacters, measureJson, serializeJson } from "../../src/analytics/estimate.ts"

test("empty text estimates to zero tokens", () => {
  assert.equal(estimateTextTokens(""), 0)
})

test("latin text uses the chars-per-token ratio", () => {
  // 11 chars / 4 = 2.75 -> ceil 3
  assert.equal(estimateTextTokens("hello world"), 3)
  assert.equal(estimateTextTokens("hello world", { latinCharsPerToken: 2, cjkCharsPerToken: 1 }), 6)
})

test("cjk text uses the cjk ratio", () => {
  // 2 CJK chars / 1.5 = 1.33 -> ceil 2
  assert.equal(estimateTextTokens("你好"), 2)
})

test("mixed text splits by script", () => {
  // 2 CJK / 1.5 + 2 latin / 4 = 1.333 + 0.5 = 1.833 -> ceil 2
  assert.equal(estimateTextTokens("hi你好"), 2)
})

test("countCharacters counts code points", () => {
  const counts = countCharacters("a😀你")
  assert.equal(counts.total, 3)
  assert.equal(counts.cjk, 1)
})

test("estimation is monotonic in length", () => {
  const short = estimateTextTokens("token")
  const long = estimateTextTokens("token ".repeat(100))
  assert.ok(long > short)
})

test("default ratios are frozen and sane", () => {
  assert.equal(defaultRatios.latinCharsPerToken, 4)
  assert.equal(defaultRatios.cjkCharsPerToken, 1.5)
})

test("serializeJson handles cycles without throwing", () => {
  const value: Record<string, unknown> = { name: "x" }
  value.self = value
  const out = serializeJson(value)
  assert.ok(out.includes("[circular]"))
})

test("serializeJson caps pathological sizes", () => {
  const big = "x".repeat(1_000_000)
  assert.equal(serializeJson({ data: big }).length, 400_000)
})

test("estimateJsonTokens is deterministic and content-order-sensitive", () => {
  const a = estimateJsonTokens({ a: 1, b: [1, 2, 3] })
  const b = estimateJsonTokens({ a: 1, b: [1, 2, 3] })
  const c = estimateJsonTokens({ a: 1, b: [1, 2, 3, 4, 5, 6] })
  assert.equal(a, b)
  assert.ok(c > a)
})

// ---------------------------------------------------------------------------
// script detection boundaries and serialization guards
// ---------------------------------------------------------------------------

test("CJK detection covers exactly its ranges, at both ends", () => {
  const inside = [0x3000, 0x303f, 0x3040, 0x30ff, 0x3400, 0x4dbf, 0x4e00, 0x9fff, 0xac00, 0xd7af, 0xf900, 0xfaff, 0x20000, 0x2a6df]
  // One below and one above every range.
  const outside = [0, 0x2fff, 0x3100, 0x33ff, 0x4dc0, 0x4dff, 0xa000, 0xd7b0, 0xf8ff, 0xfb00, 0x1ffff, 0x2a6e0, 0x30000]
  for (const code of inside) assert.equal(isCJKChar(code), true, `U+${code.toString(16)}`)
  for (const code of outside) assert.equal(isCJKChar(code), false, `U+${code.toString(16)}`)
  // Every range is contiguous: the code just above each lower bound is inside too.
  for (const code of [0x3001, 0x3401, 0x4e01, 0xac01, 0xf901, 0x20001]) assert.equal(isCJKChar(code), true, `U+${code.toString(16)}`)
  assert.equal(isCJKChar(0x65e5), true, "日")
  assert.equal(isCJKChar(0x41), false, "A")
  assert.equal(isCJKChar(0x1f600), false, "an emoji is not CJK")
})

test("countCharacters iterates code points, not UTF-16 units", () => {
  assert.deepEqual(countCharacters("😀"), { total: 1, cjk: 0 })
  assert.deepEqual(countCharacters("😀😀"), { total: 2, cjk: 0 })
  assert.deepEqual(countCharacters("𠀀"), { total: 1, cjk: 1 }, "an astral CJK code point is one character")
  assert.deepEqual(countCharacters(""), { total: 0, cjk: 0 })
})

test("estimateTextTokens rounds each script up after summing, not per script", () => {
  // 1 CJK / 1.5 = 0.667 and 1 latin / 4 = 0.25 -> 0.917 -> ceil 2 (not 1 + 1 = 2 by accident: check a case that separates them)
  assert.equal(estimateTextTokens("a你"), 1, "0.25 + 0.667 = 0.917 -> 1")
  assert.equal(estimateTextTokens("aa你"), 2, "0.5 + 0.667 = 1.167 -> 2")
  // Custom ratios are honored per script.
  assert.equal(estimateTextTokens("你", { latinCharsPerToken: 4, cjkCharsPerToken: 1 }), 1)
  assert.equal(estimateTextTokens("你你", { latinCharsPerToken: 4, cjkCharsPerToken: 1 }), 2)
  assert.equal(estimateTextTokens("ab", { latinCharsPerToken: 1, cjkCharsPerToken: 1.5 }), 2)
})

test("serializeJson is deterministic, cycle-safe, and caps pathological sizes exactly", () => {
  assert.equal(serializeJson(undefined), "")
  assert.equal(serializeJson(() => 1), "")
  assert.equal(serializeJson(Symbol("x")), "")
  assert.equal(serializeJson(Number.NaN), "null", "JSON has no NaN: it becomes null")
  assert.equal(serializeJson(1n), '"1"', "a bigint is serialized as its decimal digits, since JSON has no bigint")
  assert.equal(serializeJson({ big: 10n }), '{"big":"10"}')
  const shared: Record<string, unknown> = { a: 1 }
  const graph: Record<string, unknown> = { left: shared, right: shared }
  shared.back = graph
  const serialized = serializeJson(graph)
  assert.ok(serialized.includes("[circular]"), "a cycle is marked, never thrown on")
  assert.equal(JSON.parse(serialized).left.a, 1, "the rest of the graph survives the cycle")
  assert.equal(serializeJson({ data: "x".repeat(maxSerializedCharacters) }).length, maxSerializedCharacters, "above the cap the output is sliced to the cap")
  // '{"data":"' + payload + '"}' is payload + 11 characters.
  assert.equal(serializeJson({ data: "x".repeat(maxSerializedCharacters - 11) }).length, maxSerializedCharacters, "exactly at the cap nothing is sliced")
  const below = serializeJson({ data: "x".repeat(maxSerializedCharacters - 12) })
  assert.equal(below.length, maxSerializedCharacters - 1, "below the cap nothing is sliced")
  assert.ok(below.endsWith('"}'), "and the output is still complete JSON")
})

test("estimateJsonTokens is 0 for values that cannot be serialized and grows with content", () => {
  assert.equal(estimateJsonTokens(undefined), 0)
  assert.equal(estimateJsonTokens(() => 1), 0)
  assert.ok(estimateJsonTokens({ a: "x".repeat(400) }) > estimateJsonTokens({ a: "x".repeat(40) }))
  assert.equal(estimateJsonTokens({ a: 1, b: [1, 2, 3] }), estimateJsonTokens({ a: 1, b: [1, 2, 3] }), "deterministic for identical input")
})

test("serializeJson yields an empty string when serialization itself throws", () => {
  // JSON.stringify calls a value's toJSON() first; one that throws must not
  // take the hook down with it.
  const hostile = {
    toJSON() {
      throw new Error("cannot be serialized")
    },
  }
  assert.equal(serializeJson(hostile), "")
  assert.equal(estimateJsonTokens(hostile), 0)
  assert.equal(estimateJsonTokens({ fine: 1, hostile }), 0, "the whole value is estimated as nothing rather than partially")
})

test("measureJson: exact uncapped length, capped estimate, and a guarded fallback for cycles and BigInt", () => {
  assert.deepEqual(measureJson({ a: "abcd" }), { characters: 12, estimatedTokens: estimateTextTokens('{"a":"abcd"}') })
  assert.deepEqual(measureJson(undefined), { characters: 0, estimatedTokens: 0 })
  const big = "y".repeat(maxSerializedCharacters + 100)
  const measured = measureJson(big)
  assert.equal(measured.characters, big.length + 2, "length is exact, not capped")
  assert.equal(measured.estimatedTokens, estimateTextTokens(JSON.stringify(big).slice(0, maxSerializedCharacters)), "the estimate is capped")
  const cyclic: Record<string, unknown> = { n: 1n }
  cyclic.self = cyclic
  const fallback = measureJson(cyclic)
  assert.equal(fallback.characters, serializeJson(cyclic).length)
  assert.equal(fallback.estimatedTokens, estimateTextTokens(serializeJson(cyclic)))
})

test("estimateJsonTokens agrees with measureJson, including shared non-cyclic sub-objects", () => {
  const shared = { text: "z".repeat(100) }
  const value = { a: shared, b: shared }
  assert.equal(estimateJsonTokens(value), measureJson(value).estimatedTokens)
  assert.equal(estimateJsonTokens(value), estimateTextTokens(JSON.stringify(value)))
})

test("measureJson never throws: a throwing toJSON falls back to the guarded serializer", () => {
  const hostile = { toJSON: () => { throw new Error("boom") } }
  assert.deepEqual(measureJson(hostile), { characters: 0, estimatedTokens: 0 })
})

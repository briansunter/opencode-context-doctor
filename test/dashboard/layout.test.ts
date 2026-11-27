/**
 * Layout primitives (src/dashboard/layout.ts): exact tier thresholds and
 * clamps, plus seeded property tests for the fit invariant that the whole
 * dashboard rests on - nothing this module emits is wider than it was told.
 *
 * Property tests are deterministic: a failure reports its case index and seed
 * (test/support/random.ts) and replays exactly.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { ALL_SESSIONS_TABS, SESSION_TABS } from "../../src/dashboard/dashboard.ts"
import {
  barCells,
  elideEnd,
  elideMiddle,
  footerHint,
  formatHuman,
  kpiGrid,
  layoutFor,
  ratioOf,
  tabBarRows,
  toneForShare,
  toneForUtilization,
  wrapProse,
  type Kpi,
} from "../../src/dashboard/layout.ts"
import { createRandom, runProperty, PROPERTY_SEED, type Random } from "../support/random.ts"

// All tiers, both boundaries, and the clamps - in terminal columns.
const WIDTHS = [0, 1, 20, 46, 47, 67, 68, 80, 95, 96, 119, 120, 200, 10_000]

/** Random text that stresses UTF-16 length accounting: ASCII, CJK, emoji, combining marks. */
function randomText(random: Random, maxLength: number): string {
  const alphabets = ["abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "日本語のテキスト かな漢字", "👍🎉 emoji 👨‍👩‍👧‍👦 text", "éèê combining á̲ text"]
  return random.string(random.int(0, maxLength), random.pick(alphabets))
}

// ---------------------------------------------------------------------------
// layoutFor: the responsive tier
// ---------------------------------------------------------------------------

test("layoutFor switches tier at exact content-width thresholds (56 and 84)", () => {
  assert.equal(layoutFor(67).contentWidth, 55)
  assert.equal(layoutFor(67).tier, "narrow")
  assert.equal(layoutFor(68).contentWidth, 56)
  assert.equal(layoutFor(68).tier, "medium")
  assert.equal(layoutFor(95).contentWidth, 83)
  assert.equal(layoutFor(95).tier, "medium")
  assert.equal(layoutFor(96).contentWidth, 84)
  assert.equal(layoutFor(96).tier, "wide")
})

test("layoutFor clamps the content width to [34, 108] columns", () => {
  assert.equal(layoutFor(0).contentWidth, 34, "floor: tiny terminals still get 34 columns")
  assert.equal(layoutFor(46).contentWidth, 34, "46 - 12 chrome = 34: the last width on the floor")
  assert.equal(layoutFor(47).contentWidth, 35)
  assert.equal(layoutFor(80).contentWidth, 68)
  assert.equal(layoutFor(120).contentWidth, 108, "ceiling: very wide terminals stop at 108")
  assert.equal(layoutFor(10_000).contentWidth, 108)
})

test("layoutFor degrades safely for degenerate input (same as an 80-column terminal)", () => {
  for (const degenerate of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined as never, null as never, "120" as never, {} as never]) {
    const layout = layoutFor(degenerate)
    assert.equal(layout.contentWidth, 68, `contentWidth for ${String(degenerate)}`)
    assert.equal(layout.tier, "medium", `tier for ${String(degenerate)}`)
  }
  assert.equal(layoutFor(80.9).contentWidth, 68, "fractional widths floor")
  assert.equal(layoutFor(-5).contentWidth, 34, "negative widths clamp to the floor")
})

test("layoutFor derives bar width and KPI columns from the tier", () => {
  const expected = [
    ["narrow", 7, 2],
    ["medium", 10, 4],
    ["wide", 14, 4],
  ] as const
  for (const width of WIDTHS) {
    const layout = layoutFor(width)
    const [, barWidth, kpiColumns] = expected.find(([tier]) => tier === layout.tier)!
    assert.equal(layout.barWidth, barWidth, `bar width at ${width}`)
    assert.equal(layout.kpiColumns, kpiColumns, `KPI columns at ${width}`)
    assert.ok(layout.contentWidth >= 34 && layout.contentWidth <= 108)
  }
})

test("the KPI grid fits the content width on every tier (4 columns need exactly 56)", () => {
  for (const width of WIDTHS) {
    const layout = layoutFor(width)
    const gap = 2
    const rowWidth = layout.kpiColumns * 12 + gap * (layout.kpiColumns - 1)
    assert.ok(rowWidth <= layout.contentWidth, `a full KPI row of minimum-width cells (${rowWidth}) must fit ${layout.contentWidth} columns at width ${width}`)
  }
})

// ---------------------------------------------------------------------------
// tab chrome and footer
// ---------------------------------------------------------------------------

/** Mirrors how <TabBar> renders one row: each item is marker + text, boxes separated by a 2-column gap. */
function renderedTabRowWidth(row: readonly { readonly text: string; readonly marker?: boolean }[]): number {
  return row.reduce((sum, tab, index) => sum + tab.text.length + (tab.marker ? 1 : 0) + (index > 0 ? 2 : 0), 0)
}

test("tab bars fit every tier: full titles on medium/wide, a digit row on narrow", () => {
  for (const tabs of [SESSION_TABS, ALL_SESSIONS_TABS]) {
    for (const width of WIDTHS) {
      const layout = layoutFor(width)
      const rows = tabBarRows(tabs, tabs[1]!.id, layout)
      if (layout.tier === "narrow") {
        assert.equal(rows.length, 2, "narrow terminals get a digit row plus the active title")
        assert.ok(renderedTabRowWidth(rows[0]!) <= layout.contentWidth)
        assert.ok(rows[1]![0]!.text.length <= layout.contentWidth)
        assert.equal(rows[1]![0]!.marker, false, "the title row must not repeat the marker")
        assert.equal(rows[1]![0]!.text, tabs[1]!.title)
      } else {
        assert.equal(rows.length, 1)
        assert.ok(renderedTabRowWidth(rows[0]!) <= layout.contentWidth, `tab row overflows at ${width} columns`)
        for (const tab of rows[0]!) assert.equal(tab.marker, true)
      }
      // Exactly one tab per row is active, and it is always the requested one
      // (on the narrow tier both the digit row and the title row mark it).
      for (const row of rows) assert.deepEqual(row.filter(tab => tab.active).map(tab => tab.active && tabs[1]!.id), [tabs[1]!.id])
    }
  }
})

test("the all-sessions tab set fits the medium tier by exactly one row - the tightest fit in the dashboard", () => {
  // "3 Sessions" is one column wider than "3 History"; at the medium floor
  // (68-column terminal => 56 content columns) the row is exactly 56 wide.
  const mediumFloor = layoutFor(68)
  assert.equal(mediumFloor.contentWidth, 56)
  assert.equal(renderedTabRowWidth(tabBarRows(ALL_SESSIONS_TABS, "overview", mediumFloor)[0]!), 56)
  assert.ok(renderedTabRowWidth(tabBarRows(SESSION_TABS, "overview", mediumFloor)[0]!) <= 56)
})

test("an unknown active tab id yields no active tab instead of throwing", () => {
  const rows = tabBarRows(SESSION_TABS, "does-not-exist", layoutFor(100))
  assert.equal(rows.flat().filter(tab => tab.active).length, 0)
  assert.equal(tabBarRows([], "x", layoutFor(100))[0]!.length, 0)
})

test("footer hints are tier-specific, non-empty, and fit", () => {
  const narrow = footerHint(layoutFor(46))
  const medium = footerHint(layoutFor(80))
  const wide = footerHint(layoutFor(120))
  assert.ok(narrow.length < medium.length && medium.length <= wide.length)
  assert.equal(new Set([narrow, medium, wide]).size, 3)
  for (const width of WIDTHS) assert.ok(footerHint(layoutFor(width)).length <= layoutFor(width).contentWidth)
  assert.ok(wide.includes("esc"), "the footer always tells how to close")
})

// ---------------------------------------------------------------------------
// numbers, elision, bars, tones
// ---------------------------------------------------------------------------

test("formatHuman is exact below 10k and compact above, including negatives and non-numbers", () => {
  assert.equal(formatHuman(0), "0")
  assert.equal(formatHuman(9_999), "9,999")
  assert.equal(formatHuman(10_000), "10.0k")
  assert.equal(formatHuman(99_999), "100.0k")
  assert.equal(formatHuman(100_000), "100k")
  assert.equal(formatHuman(999_999), "1000k")
  assert.equal(formatHuman(1_000_000), "1.0M")
  assert.equal(formatHuman(10_000_000), "10M")
  assert.equal(formatHuman(-12_345), "-12.3k")
  assert.equal(formatHuman(Number.NaN), "n/a")
  assert.equal(formatHuman(Number.POSITIVE_INFINITY), "n/a")
  assert.equal(formatHuman(Number.NEGATIVE_INFINITY), "n/a")
})

test("elideMiddle keeps a head and a tail; elideEnd keeps the head", () => {
  assert.equal(elideMiddle("ses_short", 20), "ses_short")
  assert.equal(elideMiddle("ses_abcdefghijk", 10), "ses_abc…jk")
  assert.equal(elideMiddle("x", 1), "x")
  assert.equal(elideMiddle("abcdef", 0), "")
  assert.equal(elideMiddle("abcdef", 3), "abc", "below 4 there is no room for an ellipsis")
  assert.equal(elideEnd("short", 10), "short")
  assert.equal(elideEnd("a-very-long-tool-name", 8), "a-very-…")
  assert.equal(elideEnd("tool", 1), "t")
  assert.equal(elideEnd("tool", 0), "")
})

for (const [name, elide, ellipsisFrom] of [["elideEnd", elideEnd, 2], ["elideMiddle", elideMiddle, 4]] as const) {
  test(`${name} never exceeds the width and is the identity when it fits (property)`, () => {
    // elideEnd marks a truncation from width 2; elideMiddle needs room for a
    // head, the ellipsis, and a tail, so below width 4 it hard-slices instead.
    runProperty(3_000, random => {
      const value = randomText(random, 40)
      const max = random.int(0, 44)
      const out = elide(value, max)
      assert.ok(out.length <= max, `${name}("${value}", ${max}) returned ${out.length} code units`)
      if (value.length <= max) assert.equal(out, value, `${name} must not alter a value that fits`)
      if (max >= 1 && value.length > 0) assert.ok(out.length > 0, `${name} must keep at least one code unit`)
      if (out.length < value.length) {
        if (max >= ellipsisFrom) assert.ok(out.includes("…"), `${name} marks a truncation with an ellipsis`)
        else assert.ok(value.startsWith(out), `${name} below width ${ellipsisFrom} keeps a plain prefix`)
      }
    })
  })
}

test("elision is idempotent: eliding an already-fitting result changes nothing (property)", () => {
  runProperty(1_500, random => {
    const max = random.int(0, 30)
    const once = elideEnd(randomText(random, 40), max)
    assert.equal(elideEnd(once, max), once)
    const middle = elideMiddle(randomText(random, 40), max)
    assert.equal(elideMiddle(middle, max), middle)
  })
})

test("bar cells always sum to the integer bar width and clamp the ratio", () => {
  assert.deepEqual(barCells(0, 10), { filled: 0, empty: 10 })
  assert.deepEqual(barCells(1, 10), { filled: 10, empty: 0 })
  assert.deepEqual(barCells(2, 10), { filled: 10, empty: 0 }, "ratios above 1 clamp")
  assert.deepEqual(barCells(-1, 10), { filled: 0, empty: 10 }, "negative ratios clamp")
  assert.deepEqual(barCells(Number.NaN, 10), { filled: 0, empty: 10 })
  assert.deepEqual(barCells(undefined, 10), { filled: 0, empty: 10 })
  assert.deepEqual(barCells(0.5, 7), { filled: 4, empty: 3 }, "rounds half up")
  assert.deepEqual(barCells(0.3, 7.9), { filled: 2, empty: 5 }, "the width floors")
  assert.deepEqual(barCells(0.5, 0), { filled: 0, empty: 0 })
  assert.deepEqual(barCells(0.5, -3), { filled: 0, empty: 0 }, "negative widths yield an empty bar")

  runProperty(2_000, random => {
    const width = random.int(-3, 40)
    const ratio = random.pick([random.next() * 3 - 1, Number.NaN, 0, 1, -5, 7.5])
    const { filled, empty } = barCells(ratio, width)
    assert.equal(filled + empty, Math.max(0, width), `filled + empty must equal the bar width (${width})`)
    assert.ok(filled >= 0 && filled <= Math.max(0, width))
  })
})

test("tones flip at their thresholds and never throw on missing input", () => {
  assert.equal(toneForShare(0), "success")
  assert.equal(toneForShare(0.5999), "success")
  assert.equal(toneForShare(0.6), "warning")
  assert.equal(toneForShare(0.8499), "warning")
  assert.equal(toneForShare(0.85), "error")
  assert.equal(toneForShare(1), "error")
  assert.equal(toneForUtilization(undefined), "muted")
  assert.equal(toneForUtilization(Number.NaN), "muted")
  assert.equal(toneForUtilization(0), "success")
  assert.equal(toneForUtilization(59.9), "success")
  assert.equal(toneForUtilization(60), "warning")
  assert.equal(toneForUtilization(84.9), "warning")
  assert.equal(toneForUtilization(85), "error")
  assert.equal(toneForUtilization(250), "error", "over 100% is still the error tone")
})

test("ratioOf guards a zero or negative total and non-finite numerators", () => {
  assert.equal(ratioOf(0, 0), 0)
  assert.equal(ratioOf(5, 0), 0)
  assert.equal(ratioOf(5, -10), 0)
  assert.equal(ratioOf(Number.NaN, 10), 0)
  assert.equal(ratioOf(Number.POSITIVE_INFINITY, 10), 0)
  assert.equal(ratioOf(3, 4), 0.75)
  assert.equal(ratioOf(10, 4), 2.5, "values above the total are not clamped here")
})

// ---------------------------------------------------------------------------
// KPI grid
// ---------------------------------------------------------------------------

test("kpiGrid chunks KPIs into rows and elides every field to the cell's text width", () => {
  const layout = layoutFor(46) // narrow: 2 columns, 16-column cells
  const long = "x".repeat(80)
  const grid = kpiGrid(Array.from({ length: 5 }, (_, i) => ({ label: `${long}${i}`, value: long, sub: long, tone: "base" as const })), layout)
  assert.equal(grid.cellWidth, 16)
  assert.deepEqual(grid.rows.map(row => row.length), [2, 2, 1])
  for (const kpi of grid.rows.flat()) {
    assert.equal(kpi.label.length, 14)
    assert.equal(kpi.value.length, 14)
    assert.equal(kpi.sub!.length, 14)
    assert.ok(kpi.label.endsWith("…"))
  }
})

test("kpiGrid preserves optional fields and tone (property over random KPIs)", () => {
  runProperty(600, random => {
    const layout = layoutFor(random.int(20, 220))
    const kpis: Kpi[] = Array.from({ length: random.int(0, 9) }, () => ({
      label: randomText(random, 30),
      value: randomText(random, 30),
      ...(random.boolean() ? { sub: randomText(random, 30) } : {}),
      tone: random.pick(["base", "muted", "accent", "success", "warning", "error", "info"] as const),
      ...(random.boolean() ? { estimate: true } : {}),
    }))
    const grid = kpiGrid(kpis, layout)
    assert.equal(grid.cellWidth, Math.max(12, Math.floor((layout.contentWidth - 2 * (layout.kpiColumns - 1)) / layout.kpiColumns)))
    const textWidth = grid.cellWidth - 2
    assert.deepEqual(grid.rows.flat().map(kpi => kpi.tone), kpis.map(kpi => kpi.tone), "tones and order are preserved")
    for (const row of grid.rows) assert.ok(row.length <= layout.kpiColumns)
    for (const [kpi, source] of zip(grid.rows.flat(), kpis)) {
      assert.equal(kpi.estimate, source.estimate)
      for (const [field, text] of [["label", kpi.label], ["value", kpi.value], ["sub", kpi.sub]] as const) {
        assert.ok(text === undefined || text.length <= textWidth, `${field} exceeds the ${textWidth}-column text width`)
        if (text !== undefined) assert.ok(source[field as "label" | "value" | "sub"]!.startsWith(text.replace(/…$/, "")), `${field} must be a prefix/elision of its source`)
      }
    }
  })
})

function zip<A, B>(a: readonly A[], b: readonly B[]): [A, B][] {
  assert.equal(a.length, b.length)
  return a.map((item, index) => [item, b[index]!])
}

// ---------------------------------------------------------------------------
// prose wrapping
// ---------------------------------------------------------------------------

test("wrapProse wraps on word boundaries within the width", () => {
  const text = "Estimates are local character-ratio heuristics and never a model tokenizer; provider counts are separate."
  const lines = wrapProse(text, 30)
  assert.ok(lines.length > 1)
  for (const line of lines) assert.ok(line.length <= 30, `wrapped line too long: "${line}"`)
  assert.equal(lines.join(" ").replace(/\s+/g, " ").trim(), text)
})

test("wrapProse preserves paragraphs and drops blank ones", () => {
  assert.deepEqual(wrapProse("a\n\nb c", 5), ["a", "b c"], "a blank paragraph produces no line")
  assert.deepEqual(wrapProse("", 5), [])
  assert.deepEqual(wrapProse("   \n  \t ", 5), [], "whitespace-only input wraps to nothing")
  assert.deepEqual(wrapProse("one", 100), ["one"])
  assert.deepEqual(wrapProse("  padded  ", 100), ["padded"], "leading/trailing whitespace is normalized")
})

test("wrapProse elides a word that cannot fit on any line instead of overflowing", () => {
  const [only] = wrapProse("abcdefghij", 5)
  assert.ok(only!.length <= 5)
  const [cjk] = wrapProse("日本語のテキスト", 4)
  assert.ok(cjk!.length <= 4)
  assert.deepEqual(wrapProse("", 0), [])
  assert.deepEqual(wrapProse("word", 0), [], "a zero-width line holds nothing and does not throw")
})

test("wrapProse: every line fits, and when words fit no word is lost or altered (property)", () => {
  runProperty(2_000, random => {
    const words = Array.from({ length: random.int(0, 30) }, () => random.string(random.int(1, 9), "abcdefghij klmnop"))
      .filter(word => word.length > 0)
    const paragraphs = Array.from({ length: random.int(1, 3) }, () => words.filter(() => random.boolean()).join("  "))
    const text = paragraphs.join("\n")
    const width = random.int(9, 60) // >= the longest word: nothing needs eliding
    const lines = wrapProse(text, width)
    for (const line of lines) assert.ok(line.length <= width, `line of ${line.length} exceeds width ${width}: "${line}"`)
    assert.deepEqual(
      lines.join(" ").split(/\s+/).filter(Boolean),
      text.split(/\s+/).filter(Boolean),
      "wrapping must preserve every word in order",
    )
  })
})

test("wrapProse: every line fits for any width, even when words must be elided (property)", () => {
  runProperty(2_000, random => {
    const text = Array.from({ length: random.int(0, 12) }, () => randomText(random, 24)).join(random.pick([" ", "  ", "\n"]))
    const width = random.int(0, 14)
    for (const line of wrapProse(text, width)) assert.ok(line.length <= width, `line of ${line.length} exceeds width ${width}`)
  })
})

test("property tests are reproducible: the same seed yields the same random stream", () => {
  const a = createRandom(PROPERTY_SEED)
  const b = createRandom(PROPERTY_SEED)
  for (let i = 0; i < 200; i += 1) assert.equal(a.next(), b.next())
  assert.throws(() => createRandom(-1), /non-negative integer/)
  assert.throws(() => createRandom(1.5), /non-negative integer/)
})

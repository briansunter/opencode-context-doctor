/**
 * The aligned-table engine (src/dashboard/table.ts).
 *
 * The property tests pin the fit contract stated in the module header: every
 * row fits the content width as long as the width can host the columns' 2-cell
 * floors (contentWidth >= 4*columns - 2). Below that the table cannot fit by
 * arithmetic and bottoms out at the floor. Fixed (non-shrinkable) columns are
 * only ever shrunk when even that is impossible.
 */
import test from "node:test"
import assert from "node:assert/strict"
import { TABLE_GAP_TEXT, buildTable, tableLines, type TableCellInput, type TableColumnSpec, type TableModel } from "../../src/dashboard/table.ts"
import { elideEnd, elideMiddle, layoutFor, type DashboardLayout } from "../../src/dashboard/layout.ts"
import { runProperty } from "../support/random.ts"

/** A layout with an arbitrary content width, to reach the paths real tiers cannot. */
function layoutWith(contentWidth: number): DashboardLayout {
  return { tier: "wide", contentWidth, barWidth: 14, kpiColumns: 4 }
}

const GAP = TABLE_GAP_TEXT.length
const joined = (cells: readonly string[]) => cells.join(TABLE_GAP_TEXT)

function fits(name: string, table: TableModel, contentWidth: number): void {
  assert.ok(table.width <= contentWidth, `${name}: table width ${table.width} exceeds the content width ${contentWidth}`)
  for (const [index, line] of tableLines(table).entries()) {
    assert.ok(line.length <= contentWidth, `${name}: line ${index} is ${line.length} wide (> ${contentWidth}): "${line}"`)
  }
}

test("natural widths come from content; every column fits without shrinking", () => {
  const specs: TableColumnSpec[] = [
    { title: "tool", align: "left" },
    { title: "tok", align: "right" },
  ]
  const rows = [
    [{ text: "read" }, { text: "1,234" }],
    [{ text: "github_create_issue" }, { text: "98" }],
  ]
  const table = buildTable(specs, rows, layoutFor(120))
  assert.deepEqual(table.columnWidths, [19, 5])
  assert.equal(table.width, 19 + GAP + 5)
  assert.deepEqual(table.header, ["tool".padEnd(19), "tok".padStart(5)], "the header is padded like a row")
  // Built, not hand-typed: the joined text must equal the cells plus the gap.
  assert.deepEqual(tableLines(table), [
    joined(["tool".padEnd(19), "tok".padStart(5)]),
    joined(["read".padEnd(19), "1,234".padStart(5)]),
    joined(["github_create_issue".padEnd(19), "98".padStart(5)]),
  ])
})

test("alignment: left columns pad on the right, right columns on the left", () => {
  const table = buildTable(
    [
      { title: "left", align: "left" },
      { title: "right", align: "right" },
    ],
    [[{ text: "x" }, { text: "y" }]],
    layoutFor(80),
  )
  assert.deepEqual(table.columnWidths, [4, 5])
  assert.deepEqual(table.rows[0]!.cells.map(cell => cell.padded), ["x".padEnd(4), "y".padStart(5)])
  assert.deepEqual(table.header, ["left", "right"], "the header is aligned the same way as its column")
})

test("a column's minimum width is honored even when its content is shorter", () => {
  const table = buildTable([{ title: "id", align: "left", min: 8 }], [[{ text: "x" }]], layoutFor(80))
  assert.deepEqual(table.columnWidths, [8])
  assert.equal(table.rows[0]!.cells[0]!.padded, "x".padEnd(8))
})

test("overflow: shrinkable columns elide while fixed columns keep their full content", () => {
  const contentWidth = 30
  const table = buildTable(
    [
      { title: "tool", align: "left", min: 4, elide: "middle" },
      { title: "tok (est)", align: "right", shrinkable: false },
    ],
    [[{ text: "github_create_issue_with_a_long_name" }, { text: "1,234,567" }]],
    layoutWith(contentWidth),
  )
  fits("overflow", table, contentWidth)
  const text = joined(table.rows[0]!.cells.map(cell => cell.padded))
  assert.ok(text.includes("1,234,567"), "a fixed numeric column is never elided while it fits")
  assert.equal(table.columnWidths[1], 9, "the fixed column keeps its natural width")
  // The shrink is distributed proportionally, so derive the expectation from the width chosen.
  assert.ok(table.columnWidths[0]! < 36, "the long name column shrank")
  assert.equal(table.rows[0]!.cells[0]!.padded.trim(), elideMiddle("github_create_issue_with_a_long_name", table.columnWidths[0]!))
})

test("elide mode is per column: middle for identifiers, a prefix (default) for prose", () => {
  const long = "abcdefghijklmnop"
  const cell = (elide: "middle" | "end" | undefined) => buildTable([{ title: "c", align: "left", elide }], [[{ text: long }]], layoutWith(12)).rows[0]!.cells[0]!.padded
  assert.equal(cell("middle"), "abcdefghi…op", "middle elision keeps a head AND a tail")
  assert.equal(cell(undefined), "abcdefghijk…", "the default keeps a prefix")
  assert.equal(cell("end"), "abcdefghijk…")
})

test("a cell's tone and bold flag pass through; tone defaults to base and bold to false", () => {
  const table = buildTable(
    [
      { title: "a", align: "left" },
      { title: "b", align: "left" },
    ],
    [[{ text: "x", tone: "accent", bold: true }, { text: "y" }]],
    layoutFor(80),
  )
  assert.deepEqual(table.rows[0]!.cells, [
    { padded: "x", tone: "accent", bold: true },
    { padded: "y", tone: "base", bold: false },
  ])
})

test("a row with fewer cells than columns renders only the cells it has", () => {
  // No builder does this (every builder emits exactly one cell per spec), but
  // the engine must neither throw nor invent cells for a short row.
  const table = buildTable(
    [
      { title: "a", align: "left" },
      { title: "b", align: "right" },
      { title: "c", align: "left" },
    ],
    [[{ text: "only" }], []],
    layoutFor(80),
  )
  assert.deepEqual(table.columnWidths, [4, 1, 1], "widths still follow the specs and the cells present")
  assert.deepEqual(table.rows[0]!.cells.map(cell => cell.padded), ["only"])
  assert.deepEqual(table.rows[1]!.cells, [])
})

test("header-only, row-less, and zero-column tables are well formed", () => {
  const layout = layoutFor(80)
  assert.deepEqual(tableLines(buildTable([{ title: "category", align: "left" }], [], layout)), ["category"])
  const empty = buildTable([], [], layout)
  assert.deepEqual(tableLines(empty), [""])
  assert.deepEqual(empty.columnWidths, [])
  assert.equal(empty.width, 0, "a table with no columns has no width (and never a negative one)")
})

test("last resort: fixed columns that cannot fit are shrunk too - to the 2-cell floor, never below", () => {
  const specs: TableColumnSpec[] = [
    { title: "first_header", align: "left", shrinkable: false },
    { title: "second_header", align: "right", shrinkable: false },
    { title: "third_header", align: "left", shrinkable: false },
  ]
  const rows = [[{ text: "x".repeat(40) }, { text: "9".repeat(40) }, { text: "y".repeat(40) }]]
  const table = buildTable(specs, rows, layoutWith(20))
  fits("last resort", table, 20)
  // Proportional shrink of three equal columns lands them all on 5 cells.
  assert.deepEqual(table.columnWidths, [5, 5, 5])
  assert.deepEqual(table.header, specs.map(spec => elideEnd(spec.title, 5)), "even headers are elided")
  assert.deepEqual(buildTable(specs, rows, layoutWith(13)).columnWidths, [3, 3, 3], "13 columns: the proportional shrink lands exactly on budget")
  assert.deepEqual(buildTable(specs, rows, layoutWith(10)).columnWidths, [2, 2, 2], "10 columns (the floors): every column ends on the 2-cell floor")
  const squeezed = buildTable(specs, rows, layoutWith(9))
  assert.deepEqual(squeezed.columnWidths, [2, 2, 2], "9 columns: cannot fit, and refuses to go below the floor")
  assert.equal(squeezed.width, 10)
})

test("when the width cannot host the floors, the table bottoms out instead of throwing", () => {
  const specs: TableColumnSpec[] = Array.from({ length: 6 }, () => ({ title: "header", align: "left" as const, shrinkable: false }))
  const rows = [specs.map(() => ({ text: "long" }))]
  const table = buildTable(specs, rows, layoutWith(14)) // floors need 6*2 + 5*2 = 22
  assert.deepEqual(table.columnWidths, [2, 2, 2, 2, 2, 2])
  assert.equal(table.width, 22, "exactly as narrow as the floors allow - it cannot fit, by arithmetic")
})

test("4*columns-2 is exactly the minimum width that can host a table", () => {
  for (const columns of [1, 2, 3, 5, 7, 9]) {
    const specs: TableColumnSpec[] = Array.from({ length: columns }, () => ({ title: "a_very_long_header", align: "left", shrinkable: false }))
    const rows = [specs.map(() => ({ text: "x".repeat(60) }))]
    fits(`floor for ${columns} columns`, buildTable(specs, rows, layoutWith(4 * columns - 2)), 4 * columns - 2)
  }
})

test("regression: the last-resort clamp reaches the fit state instead of running out of passes", () => {
  // Found by the property test below. Before the fix the final clamp cycled
  // right-to-left for a bounded number of passes; with one wide column and
  // five 1-cell columns it exhausted its budget before revisiting the wide
  // column and returned a 27-wide table for a 22-column layout.
  const specs: TableColumnSpec[] = [
    { title: "x".repeat(20), align: "left", shrinkable: false },
    ...Array.from({ length: 5 }, () => ({ title: "y", align: "left" as const, shrinkable: false as const })),
  ]
  const rows = [[{ text: "x".repeat(20) }, ...Array.from({ length: 5 }, () => ({ text: "x" }))]]
  const table = buildTable(specs, rows, layoutWith(4 * 6 - 2))
  assert.deepEqual(table.columnWidths, [2, 2, 2, 2, 2, 2])
  fits("regression", table, 4 * 6 - 2)
})

test("shipped table shapes fit every tier, and nothing changes when the table already fits (property)", () => {
  // Up to the widest shipped table (snapshot history on the wide tier: 7 columns).
  runProperty(2_000, random => {
    const columns = random.int(1, 7)
    const specs: TableColumnSpec[] = Array.from({ length: columns }, () => ({
      title: random.string(random.int(1, 12), "abcdefgh_"),
      align: random.pick(["left", "right"] as const),
      ...(random.boolean() ? { shrinkable: false } : {}),
      ...(random.boolean() ? { min: random.int(0, 6) } : {}),
      ...(random.boolean() ? { elide: random.pick(["end", "middle"] as const) } : {}),
    }))
    const rows: TableCellInput[][] = Array.from({ length: random.int(0, 10) }, () =>
      specs.map(() => ({ text: random.boolean() ? "" : random.string(random.int(1, 40), "abcdefghijklmnopqrstuvwxyz_0123456789") })),
    )
    const layout = layoutFor(random.int(20, 200))
    const table = buildTable(specs, rows, layout)
    fits("shipped shape", table, layout.contentWidth)
    assert.equal(table.columnWidths.length, columns)
    assert.equal(table.rows.length, rows.length)
    assert.equal(table.width, table.columnWidths.reduce((sum, width) => sum + width, 0) + GAP * (columns - 1))

    const natural = specs.map((spec, index) => Math.max(spec.title.length, spec.min ?? 0, ...rows.map(row => row[index]!.text.length)))
    if (natural.reduce((sum, width) => sum + width, 0) + GAP * (columns - 1) <= layout.contentWidth) {
      assert.deepEqual(table.columnWidths, natural, "a table that already fits keeps its natural widths")
      for (const [r, row] of table.rows.entries()) {
        for (const [index, spec] of specs.entries()) {
          const expected = spec.align === "right" ? rows[r]![index]!.text.padStart(natural[index]!) : rows[r]![index]!.text.padEnd(natural[index]!)
          assert.equal(row.cells[index]!.padded, expected, `row ${r}, column ${index}: content passes through unelided`)
        }
      }
    }
  })
})

test("arbitrary tables: rows fit whenever the width can host the floors; a table that cannot fit is exactly floor-wide (property)", () => {
  runProperty(4_000, random => {
    const columns = random.int(1, 6)
    const specs: TableColumnSpec[] = Array.from({ length: columns }, () => ({
      title: random.string(random.int(0, 14), "title_header_"),
      align: random.pick(["left", "right"] as const),
      ...(random.boolean() ? { shrinkable: false } : {}),
      ...(random.boolean() ? { min: random.int(0, 8) } : {}),
      ...(random.boolean() ? { elide: "middle" as const } : {}),
    }))
    const rows = Array.from({ length: random.int(0, 8) }, () =>
      Array.from({ length: random.int(0, columns) }, () => ({ text: random.string(random.int(0, 30), "cell text 0123456789 ") })),
    )
    const contentWidth = random.int(1, 90)
    const table = buildTable(specs, rows, layoutWith(contentWidth))
    assert.equal(table.rows.length, rows.length, "no row is ever dropped")
    assert.equal(table.columnWidths.length, columns)
    if (contentWidth >= 4 * columns - 2) {
      // Sufficient (not necessary: empty columns are 0 wide, so narrower tables can fit too).
      fits(`arbitrary ${columns} columns at ${contentWidth}`, table, contentWidth)
    }
    if (table.width > contentWidth) {
      // The table cannot fit: every column must be on its 2-cell floor, no wider.
      assert.deepEqual(table.columnWidths, Array.from({ length: columns }, () => 2), "a table that cannot fit has every column on the floor")
      assert.equal(table.width, 4 * columns - 2, "exactly as narrow as the floors allow")
      assert.ok(table.columnWidths.every(width => width >= 2))
    } else {
      fits(`fits at ${contentWidth}`, table, contentWidth)
    }
  })
})

test("tableLines and the JSX TableView assemble identical text from TABLE_GAP_TEXT", () => {
  // The fit tests measure tableLines; the dashboard renders <TableView>. Both
  // must join cells with the one shared constant or the tests would be
  // checking a different string than the one on screen.
  assert.equal(TABLE_GAP_TEXT, "  ")
  const table = buildTable(
    [
      { title: "a", align: "left" },
      { title: "b", align: "right" },
    ],
    [[{ text: "x" }, { text: "y" }]],
    layoutFor(80),
  )
  const asRenderedBy = (cells: readonly string[]) => cells.map((cell, index) => (index === 0 ? cell : `${TABLE_GAP_TEXT}${cell}`)).join("").trimEnd()
  const [header, row] = tableLines(table)
  assert.equal(header, asRenderedBy(table.header))
  assert.equal(row, asRenderedBy(table.rows[0]!.cells.map(cell => cell.padded)))
})

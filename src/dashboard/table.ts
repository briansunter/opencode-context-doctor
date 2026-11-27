/**
 * The aligned-table engine: deterministic column widths, shrinking, elision,
 * and padding for the dashboard's ranked tables.
 *
 * Widths come from content; when the natural widths overflow the layout's
 * content width, shrinkable columns absorb the overflow (eliding their cells)
 * until every row fits. The fit invariant always holds - even at extreme
 * widths where fixed numeric columns are shrunk as a last resort.
 */
import { elideEnd, elideMiddle, type DashboardLayout, type Tone } from "./layout.ts"

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export interface TableColumnSpec {
  readonly title: string
  readonly align: "left" | "right"
  /** Minimum width kept even when shrinking (defaults to title length). */
  readonly min?: number
  /** Allow this column to shrink/elide to fit (default true). */
  readonly shrinkable?: boolean
  readonly elide?: "end" | "middle"
}

export interface TableCellInput {
  readonly text: string
  readonly tone?: Tone
  readonly bold?: boolean
}

export interface TableCellModel {
  readonly padded: string
  readonly tone: Tone
  readonly bold: boolean
}

export interface TableRowModel {
  readonly cells: readonly TableCellModel[]
}

export interface TableModel {
  readonly header: readonly string[]
  readonly rows: readonly TableRowModel[]
  readonly width: number
  readonly columnWidths: readonly number[]
}

const TABLE_GAP = 2

/**
 * Deterministic aligned table: widths come from content, then shrinkable
 * columns absorb overflow (eliding their cells) until the whole row fits
 * `layout.contentWidth`. The result can never exceed the content width.
 */
export function buildTable(
  specs: readonly TableColumnSpec[],
  rows: readonly (readonly TableCellInput[])[],
  layout: DashboardLayout,
): TableModel {
  const count = specs.length
  const available = layout.contentWidth - TABLE_GAP * (count - 1)
  const natural = specs.map((spec, i) =>
    Math.max(
      spec.title.length,
      spec.min ?? 0,
      ...rows.map(row => (row[i]?.text ?? "").length),
    ),
  )

  let widths = [...natural]
  if (widths.reduce((sum, w) => sum + w, 0) > available) {
    const floors = specs.map((spec, i) => Math.min(widths[i]!, Math.max(spec.title.length, spec.min ?? 2)))
    const shrinkable = specs.map((spec, i) => (spec.shrinkable !== false ? widths[i]! : floors[i]!))
    const shrinkableTotal = shrinkable.reduce((sum, w) => sum + w, 0)
    const fixed = specs.map((spec, i) => (spec.shrinkable === false ? widths[i]! : 0)).reduce((sum, w) => sum + w, 0)
    const budget = Math.max(fixed + specs.length, available)
    widths = specs.map((spec, i) => {
      if (spec.shrinkable === false) return widths[i]!
      const share = shrinkableTotal > 0 ? shrinkable[i]! / shrinkableTotal : 1 / count
      return Math.max(floors[i]!, Math.floor((budget - fixed) * share))
    })
    // Distribute any remainder to the widest shrinkable columns.
    let remainder = available - widths.reduce((sum, w) => sum + w, 0)
    const order = specs
      .map((_, i) => i)
      .filter(i => specs[i]!.shrinkable !== false)
      .sort((a, b) => widths[b]! - widths[a]!)
    for (const i of order) {
      if (remainder <= 0) break
      widths[i]! += 1
      remainder -= 1
    }
    // Hard guarantee: if floors alone overflow, clamp right-to-left.
    let index = count - 1
    while (widths.reduce((sum, w) => sum + w, 0) > available && index >= 0) {
      if (specs[index]!.shrinkable !== false && widths[index]! > 1) widths[index]! -= 1
      index -= 1
    }
    // Last resort at extreme widths: shrink every column (including fixed
    // numeric ones), never below 2 cells, so the fit invariant always holds.
    let overflow = widths.reduce((sum, w) => sum + w, 0) - available
    if (overflow > 0) {
      const total = widths.reduce((sum, w) => sum + w, 0)
      widths = widths.map(width => Math.max(2, width - Math.ceil((overflow * width) / total)))
      let guard = 0
      let last = count - 1
      while (widths.reduce((sum, w) => sum + w, 0) > available && guard < available) {
        if (widths[last]! > 2) widths[last]! -= 1
        last = last <= 0 ? count - 1 : last - 1
        guard += 1
      }
    }
  }

  const fitCell = (text: string, i: number): string => {
    const width = widths[i]!
    if (text.length <= width) return text
    return specs[i]!.elide === "middle" ? elideMiddle(text, width) : elideEnd(text, width)
  }
  const pad = (text: string, i: number): string =>
    specs[i]!.align === "right" ? text.padStart(widths[i]!) : text.padEnd(widths[i]!)

  return {
    header: specs.map((spec, i) => pad(fitCell(spec.title, i), i)),
    columnWidths: widths,
    width: widths.reduce((sum, w) => sum + w, 0) + TABLE_GAP * (count - 1),
    rows: rows.map(row => ({
      cells: row.map((cell, i) => ({
        padded: pad(fitCell(cell.text, i), i),
        tone: cell.tone ?? "base",
        bold: cell.bold ?? false,
      })),
    })),
  }
}

function rowsOf(table: TableModel): string[] {
  return table.rows.map(row => row.cells.map(cell => cell.padded).join("  ".repeat(TABLE_GAP / 2)).trimEnd())
}

/** Joined plain rows (used by tests and the preview harness). */
export function tableLines(table: TableModel): readonly string[] {
  return [table.header.join("  ").trimEnd(), ...rowsOf(table)]
}

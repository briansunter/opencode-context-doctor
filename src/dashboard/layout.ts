/**
 * Layout geometry and text primitives for the dashboard: the responsive tier,
 * elision, bar cells and bar rows, tones, human-readable numbers, the KPI
 * grid, tab-bar and footer chrome, and prose wrapping.
 *
 * Everything here is deterministic, renderer-free, and shared by the view
 * models (./dashboard.ts, ./report-tables.ts) and the table engine
 * (./table.ts). The fit invariant is the contract: no string this module
 * produces is longer than the width it was given.
 */
import { formatTokens } from "./format.ts"

// ---------------------------------------------------------------------------
// Tab chrome
// ---------------------------------------------------------------------------

export interface DashboardTab {
  readonly id: string
  readonly title: string
  /** Keyboard digit bound to the tab (1-5). */
  readonly bind: string
}

export interface TabLabel {
  readonly text: string
  readonly active: boolean
  /** Draw the ▌ active marker before this label (single-row bars and digit rows). */
  readonly marker?: boolean
}

/**
 * Tab bar rows for the layout: full titles fit on one row at medium/wide;
 * narrow terminals get a digit row plus the active tab's title underneath.
 */
export function tabBarRows(tabs: readonly DashboardTab[], activeId: string, layout: DashboardLayout): readonly (readonly TabLabel[])[] {
  if (layout.tier !== "narrow") {
    return [tabs.map(tab => ({ text: `${tab.bind} ${tab.title}`, active: tab.id === activeId, marker: true }))]
  }
  return [
    tabs.map(tab => ({ text: tab.bind, active: tab.id === activeId, marker: true })),
    [{ text: tabs.find(tab => tab.id === activeId)?.title ?? "", active: true, marker: false }],
  ]
}

/** Footer hint scaled to the layout tier (never wraps). */
export function footerHint(layout: DashboardLayout): string {
  if (layout.tier === "narrow") return "1-5 tabs · ←/→ · ↑↓ · esc close"
  if (layout.tier === "medium") return "1-5 tabs · ←/→ switch · ↑/↓ scroll · esc close"
  return "1-5 tabs · ←/→ switch · ↑/↓/pgup/pgdn scroll · home/end top/bottom · esc close"
}
// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export type LayoutTier = "narrow" | "medium" | "wide"

export interface DashboardLayout {
  readonly tier: LayoutTier
  /** Max width every generated line must fit into (no horizontal clipping). */
  readonly contentWidth: number
  readonly barWidth: number
  readonly kpiColumns: number
}

/** Dialog chrome (frame + padding) estimate subtracted from the terminal. */
const HORIZONTAL_CHROME = 12

export function layoutFor(terminalWidth: number): DashboardLayout {
  const safe = Number.isFinite(terminalWidth) ? Math.floor(terminalWidth) : 80
  const contentWidth = Math.max(34, Math.min(108, safe - HORIZONTAL_CHROME))
  const tier: LayoutTier = contentWidth >= 84 ? "wide" : contentWidth >= 56 ? "medium" : "narrow"
  return {
    tier,
    contentWidth,
    barWidth: tier === "wide" ? 14 : tier === "medium" ? 10 : 7,
    kpiColumns: tier === "narrow" ? 2 : 4,
  }
}

// ---------------------------------------------------------------------------
// Numbers, elision, bars, tones
// ---------------------------------------------------------------------------

/** Human-readable token count: "12.4k" / "1.2M", exact below 10k. */
export function formatHuman(value: number): string {
  if (!Number.isFinite(value)) return "n/a"
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`
  if (abs >= 10_000) return `${(value / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`
  return formatTokens(value)
}

export function elideMiddle(value: string, max: number): string {
  if (max < 4) return value.slice(0, Math.max(0, max))
  if (value.length <= max) return value
  const keep = max - 1
  const head = Math.ceil(keep * 0.75)
  const tail = keep - head
  return `${value.slice(0, head)}…${tail > 0 ? value.slice(value.length - tail) : ""}`
}

export function elideEnd(value: string, max: number): string {
  if (value.length <= max) return value
  if (max <= 1) return value.slice(0, max)
  return `${value.slice(0, max - 1)}…`
}

export interface BarCells {
  readonly filled: number
  readonly empty: number
}

export function barCells(ratio: number | undefined, width: number): BarCells {
  const safe = typeof ratio === "number" && Number.isFinite(ratio) ? ratio : 0
  const clamped = Math.min(1, Math.max(0, safe))
  const cells = Math.max(0, Math.floor(width))
  const filled = Math.round(clamped * cells)
  return { filled, empty: Math.max(0, cells - filled) }
}

export type Tone = "base" | "muted" | "accent" | "success" | "warning" | "error" | "info"

/** Share-of-total color: small = calm, large = attention. */
export function toneForShare(share: number): Tone {
  if (share >= 0.85) return "error"
  if (share >= 0.6) return "warning"
  return "success"
}

/** Context-utilization color (percentage points). */
export function toneForUtilization(pct: number | undefined): Tone {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "muted"
  if (pct >= 85) return "error"
  if (pct >= 60) return "warning"
  return "success"
}

/** Exact ratio with a zero-total guard; the only place shares are computed. */
export function ratioOf(value: number, total: number): number {
  if (!(total > 0) || !Number.isFinite(value)) return 0
  return value / total
}

// ---------------------------------------------------------------------------
// KPI row
// ---------------------------------------------------------------------------

export interface Kpi {
  readonly label: string
  readonly value: string
  readonly sub?: string
  readonly tone: Tone
  /** True when the value is a local heuristic estimate (badge shown). */
  readonly estimate?: boolean
}

export interface KpiGrid {
  readonly rows: readonly (readonly Kpi[])[]
  readonly cellWidth: number
}

/** Split KPIs into fitted rows for the layout; values are elided, never wrapped. */
export function kpiGrid(kpis: readonly Kpi[], layout: DashboardLayout): KpiGrid {
  const gap = 2
  const cellWidth = Math.max(12, Math.floor((layout.contentWidth - gap * (layout.kpiColumns - 1)) / layout.kpiColumns))
  // The rendered cell draws a left border plus one padding column.
  const textWidth = cellWidth - 2
  const fit = (kpi: Kpi): Kpi => ({
    label: elideEnd(kpi.label, textWidth),
    value: elideEnd(kpi.value, textWidth),
    sub: kpi.sub === undefined ? undefined : elideEnd(kpi.sub, textWidth),
    tone: kpi.tone,
    estimate: kpi.estimate,
  })
  const rows: (readonly Kpi[])[] = []
  for (let i = 0; i < kpis.length; i += layout.kpiColumns) {
    rows.push(kpis.slice(i, i + layout.kpiColumns).map(fit))
  }
  return { rows, cellWidth }
}

// ---------------------------------------------------------------------------
// Bar rows
// ---------------------------------------------------------------------------

export interface AlignedBarRow {
  readonly label: string
  readonly bar: BarCells
  readonly value: string
  readonly percent: string
  readonly note: string
  readonly tone: Tone
}

// ---------------------------------------------------------------------------
// Prose wrapping
// ---------------------------------------------------------------------------

/** Greedy word wrap; only used for preflight/preview, the TUI wraps natively. */
export function wrapProse(text: string, width: number): readonly string[] {
  const lines: string[] = []
  for (const paragraph of text.split("\n")) {
    let line = ""
    for (const word of paragraph.split(/\s+/)) {
      if (word === "") continue
      const candidate = line === "" ? word : `${line} ${word}`
      if (candidate.length <= width) {
        line = candidate
      } else {
        if (line !== "") lines.push(line)
        line = word.length > width ? elideMiddle(word, width) : word
      }
    }
    if (line !== "") lines.push(line)
  }
  return lines
}

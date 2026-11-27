/**
 * Tables for the session report and the all-sessions statistics: the ranked
 * tool schema / transcript-I/O tables, message breakdowns, snapshot history,
 * and the cross-location model / session / location tables.
 *
 * Each builder maps a wire payload onto the generic engine (./table.ts) and
 * recomputes every share from raw token counts with an explicit denominator:
 * category shares are fractions of the message subtotal, per-tool schema
 * shares of the tool-schema subtotal. Rows are never wrapped, only elided.
 */
import { formatClock, formatPercent, formatTokens } from "./format.ts"
import {
  barCells,
  elideEnd,
  formatHuman,
  ratioOf,
  toneForShare,
  type AlignedBarRow,
  type DashboardLayout,
} from "./layout.ts"
import { buildTable, type TableCellInput, type TableColumnSpec, type TableModel } from "./table.ts"
import type { GlobalStatsPayload, ReportPayload } from "../types.ts"

// --- session tables ---------------------------------------------------------

export function categoriesTable(report: ReportPayload, layout: DashboardLayout): TableModel {
  const total = report.messages.categories.reduce((sum, entry) => sum + entry.estimatedTokens, 0)
  const specs: TableColumnSpec[] = [
    { title: "category", align: "left", min: 8 },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...(layout.tier === "narrow" ? [] : [{ title: "% msgs", align: "right" as const, shrinkable: false }]),
  ]
  const rows = report.messages.categories
    .filter(entry => entry.parts > 0 || entry.estimatedTokens > 0)
    .map(entry => {
      const share = ratioOf(entry.estimatedTokens, total)
      const cells: TableCellInput[] = [
        { text: entry.category, tone: "base" },
        { text: String(entry.parts), tone: "muted" },
        { text: formatTokens(entry.estimatedTokens), tone: "base" },
      ]
      if (layout.tier !== "narrow") cells.push({ text: formatPercent(share), tone: toneForShare(share) })
      return cells
    })
  return buildTable(specs, rows, layout)
}

export function toolSchemaTable(report: ReportPayload, layout: DashboardLayout): TableModel {
  const total = report.tools.estimatedTokens
  const specs: TableColumnSpec[] = [
    { title: "#", align: "right", shrinkable: false },
    { title: "tool", align: "left", min: 8, elide: "middle" },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...(layout.tier === "narrow"
      ? []
      : [
          { title: "% tools", align: "right" as const, shrinkable: false },
          ...(layout.tier === "wide"
            ? [
                { title: "props", align: "right" as const, shrinkable: false },
                { title: "group", align: "left" as const, min: 5, elide: "end" as const },
              ]
            : []),
        ]),
  ]
  const rows = report.tools.ranked.map((tool, index) => {
    const share = ratioOf(tool.estimatedTokens, total)
    const group = tool.group.kind === "mcp-server" ? `mcp:${tool.group.name}?` : "other"
    const cells: TableCellInput[] = [
      { text: String(index + 1), tone: "muted" },
      { text: tool.id, tone: index === 0 ? "accent" : "base", bold: index === 0 },
      { text: formatTokens(tool.estimatedTokens), tone: "base" },
    ]
    if (layout.tier !== "narrow") {
      cells.push({ text: formatPercent(share), tone: toneForShare(share) })
      if (layout.tier === "wide") {
        cells.push({ text: String(tool.schemaProperties), tone: "muted" })
        cells.push({ text: group, tone: "muted" })
      }
    }
    return cells
  })
  return buildTable(specs, rows, layout)
}

export function toolGroupsBlock(report: ReportPayload, layout: DashboardLayout): readonly AlignedBarRow[] {
  if (report.tools.groups.length <= 1) return []
  const labelWidth = Math.max(...report.tools.groups.map(group => group.name.length))
  const valueWidth = Math.max(6, ...report.tools.groups.map(group => formatHuman(group.estimatedTokens).length))
  return report.tools.groups.map(group => ({
    label: elideEnd(group.name, Math.max(labelWidth, 8)).padEnd(Math.max(labelWidth, 8)),
    bar: barCells(group.share, layout.barWidth),
    value: formatHuman(group.estimatedTokens).padStart(valueWidth),
    percent: formatPercent(group.share).padStart(6),
    note: layout.tier === "narrow" ? "" : `${group.tools} tools`,
    tone: "accent",
  }))
}

export function toolIOTable(report: ReportPayload, layout: DashboardLayout): TableModel {
  const io = report.tools.io
  const specs: TableColumnSpec[] = [
    { title: "tool", align: "left", min: 8, elide: "middle" },
    ...(layout.tier === "narrow"
      ? []
      : [
          { title: "calls", align: "right" as const, shrinkable: false },
          { title: "results", align: "right" as const, shrinkable: false },
        ]),
    { title: "tok (est)", align: "right", shrinkable: false },
  ]
  const rows = io.ranked.map((entry, index) => {
    const cells: TableCellInput[] = [{ text: entry.name, tone: index === 0 ? "accent" : "base" }]
    if (layout.tier !== "narrow") {
      cells.push({ text: `${entry.calls}x`, tone: "muted" })
      cells.push({ text: `${entry.results}x`, tone: "muted" })
    }
    cells.push({ text: formatTokens(entry.estimatedTokens), tone: "base" })
    return cells
  })
  return buildTable(specs, rows, layout)
}

export function rolesTable(report: ReportPayload, layout: DashboardLayout): TableModel {
  const specs: TableColumnSpec[] = [
    { title: "role", align: "left" },
    { title: "msgs", align: "right", shrinkable: false },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...(layout.tier === "wide" ? [{ title: "chars", align: "right" as const, shrinkable: false }] : []),
  ]
  const rows = report.messages.byRole.map(role => {
    const cells: TableCellInput[] = [
      { text: role.role, tone: "base" },
      { text: String(role.messages), tone: "muted" },
      { text: String(role.parts), tone: "muted" },
      { text: formatTokens(role.estimatedTokens), tone: "base" },
    ]
    if (layout.tier === "wide") cells.push({ text: formatTokens(role.characters), tone: "muted" })
    return cells
  })
  return buildTable(specs, rows, layout)
}

export function partTypesTable(report: ReportPayload, layout: DashboardLayout): TableModel {
  const specs: TableColumnSpec[] = [
    { title: "part type", align: "left" },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
  ]
  const rows = report.messages.byPartType.map(part => [
    { text: part.countedOnly ? `${part.partType} *` : part.partType, tone: "base" },
    { text: String(part.parts), tone: "muted" },
    { text: part.countedOnly && part.estimatedTokens === 0 ? "—" : formatTokens(part.estimatedTokens), tone: "muted" },
  ] as readonly TableCellInput[])
  return buildTable(specs, rows, layout)
}

export function largestMessagesTable(report: ReportPayload, layout: DashboardLayout): TableModel {
  if (report.messages.largest.length === 0) return buildTable([{ title: "no messages", align: "left" }], [], layout)
  const specs: TableColumnSpec[] = [
    { title: "#", align: "right", shrinkable: false },
    { title: "role", align: "left" },
    { title: "parts", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
    ...(layout.tier === "wide" ? [{ title: "chars", align: "right" as const, shrinkable: false }] : []),
  ]
  const rows = report.messages.largest.map(message => {
    const cells: TableCellInput[] = [
      { text: String(message.index), tone: "muted" },
      { text: message.role, tone: "base" },
      { text: String(message.parts), tone: "muted" },
      { text: formatTokens(message.estimatedTokens), tone: "base" },
    ]
    if (layout.tier === "wide") cells.push({ text: formatTokens(message.characters), tone: "muted" })
    return cells
  })
  return buildTable(specs, rows, layout)
}

export interface HistoryModel {
  readonly points: number
  readonly totalPoints: number
  readonly table: TableModel
  readonly note: string
}

export function historyModel(report: ReportPayload, layout: DashboardLayout, lastN: number | undefined): HistoryModel {
  const all = report.history
  const points = lastN !== undefined ? all.slice(-lastN) : all
  const totalPoints = all.length
  const specs: TableColumnSpec[] = [
    { title: "time", align: "left", shrinkable: false },
    { title: "est total", align: "right", shrinkable: false },
    ...(layout.tier === "medium" || layout.tier === "wide"
      ? [{ title: "delta", align: "right" as const, shrinkable: false }]
      : []),
    { title: "msgs", align: "right", shrinkable: false },
    ...(layout.tier !== "narrow"
      ? [
          { title: "sys", align: "right" as const, shrinkable: false },
          { title: "msg", align: "right" as const, shrinkable: false },
          { title: "tools", align: "right" as const, shrinkable: false },
        ]
      : []),
  ]
  const rows = points.map((point, index) => {
    const previous = index > 0 ? points[index - 1] : undefined
    const delta = previous === undefined ? undefined : point.estimatedInputTokens - previous.estimatedInputTokens
    const deltaText =
      delta === undefined ? "—" : `${delta >= 0 ? "+" : ""}${formatHuman(delta)}`
    const cells: TableCellInput[] = [
      { text: `${formatClock(point.capturedAt)}Z`, tone: "muted" },
      { text: formatTokens(point.estimatedInputTokens), tone: "base" },
    ]
    if (layout.tier !== "narrow") cells.push({ text: deltaText, tone: delta !== undefined && delta > 0 ? "warning" : "muted" })
    cells.push({ text: String(point.messageCount), tone: "muted" })
    if (layout.tier !== "narrow") {
      cells.push({ text: formatHuman(point.systemTokens), tone: "muted" })
      cells.push({ text: formatHuman(point.messageTokens), tone: "muted" })
      cells.push({ text: formatHuman(point.toolTokens), tone: "muted" })
    }
    return cells
  })
  return {
    points: points.length,
    totalPoints,
    table: buildTable(specs, rows, layout),
    note:
      totalPoints <= 1
        ? "One snapshot so far — history grows as the session continues (a snapshot is taken each time the agent loop assembles context)."
        : `Newest last${lastN !== undefined ? ` · showing the last ${points.length} of ${totalPoints}` : ""}.`,
  }
}

// --- all-sessions tables ------------------------------------------------------

export function perModelTable(stats: GlobalStatsPayload, layout: DashboardLayout): TableModel {
  const narrow = layout.tier === "narrow"
  const specs: TableColumnSpec[] = [
    { title: "model", align: "left", min: 8, elide: "end" },
    { title: narrow ? "ses" : "sessions", align: "right", shrinkable: false },
    { title: narrow ? "avg" : "avg latest", align: "right", shrinkable: false },
    { title: "peak", align: "right", shrinkable: false },
  ]
  const rows = stats.context.perModel.map((model, index) => [
    { text: `${model.providerID}/${model.id}`, tone: index === 0 ? "accent" : "base" },
    { text: String(model.sessions), tone: "muted" },
    { text: formatHuman(model.avgLatestEstimatedInputTokens), tone: "base" },
    { text: formatHuman(model.peakEstimatedInputTokens), tone: "base" },
  ] as readonly TableCellInput[])
  return buildTable(specs, rows, layout)
}

export function allSessionsToolTables(stats: GlobalStatsPayload, layout: DashboardLayout): { schema: TableModel; io: TableModel } {
  const schemaSpecs: TableColumnSpec[] = [
    { title: "tool", align: "left", min: 8, elide: "middle" },
    { title: "sessions", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
  ]
  const schema = buildTable(
    schemaSpecs,
    stats.tools?.schema.map((tool, index) => [
      { text: tool.id, tone: index === 0 ? "accent" : "base" },
      { text: String(tool.sessions), tone: "muted" },
      { text: formatTokens(tool.estimatedTokens), tone: "base" },
    ] as readonly TableCellInput[]) ?? [],
    layout,
  )
  const ioSpecs: TableColumnSpec[] = [
    { title: "tool", align: "left", min: 8, elide: "middle" },
    { title: "calls", align: "right", shrinkable: false },
    { title: "results", align: "right", shrinkable: false },
    { title: "tok (est)", align: "right", shrinkable: false },
  ]
  const io = buildTable(
    ioSpecs,
    stats.tools?.io.map((entry, index) => [
      { text: entry.name, tone: index === 0 ? "accent" : "base" },
      { text: String(entry.calls), tone: "muted" },
      { text: String(entry.results), tone: "muted" },
      { text: formatTokens(entry.estimatedTokens), tone: "base" },
    ] as readonly TableCellInput[]) ?? [],
    layout,
  )
  return { schema, io }
}

export function allSessionsSessionsTable(stats: GlobalStatsPayload, layout: DashboardLayout): TableModel {
  const specs: TableColumnSpec[] = [
    { title: "session", align: "left", min: 8, elide: "middle" },
    { title: "dir", align: "left", elide: "middle" },
    { title: "latest est", align: "right", shrinkable: false },
    ...(layout.tier === "narrow" ? [] : [{ title: "peak", align: "right" as const, shrinkable: false }]),
    { title: "snaps", align: "right", shrinkable: false },
  ]
  const rows = stats.sessions.map(session => {
    const directory = session.directory.split("/").filter(Boolean).pop() ?? session.directory
    const cells: TableCellInput[] = [
      { text: session.sessionID, tone: "base" },
      { text: directory || "?", tone: "muted" },
      { text: formatHuman(session.latestEstimatedInputTokens), tone: "base" },
    ]
    if (layout.tier !== "narrow") cells.push({ text: formatHuman(session.peakEstimatedInputTokens), tone: "muted" })
    cells.push({ text: String(session.snapshotCount), tone: "muted" })
    return cells
  })
  return buildTable(specs, rows, layout)
}

export function locationsTable(stats: GlobalStatsPayload, layout: DashboardLayout): TableModel {
  const specs: TableColumnSpec[] = [
    { title: "directory", align: "left", min: 8, elide: "middle" },
    { title: "sessions", align: "right", shrinkable: false },
    { title: "snapshots", align: "right", shrinkable: false },
    ...(layout.tier === "narrow" ? [] : [{ title: "last active", align: "left" as const, shrinkable: false }]),
  ]
  const rows = stats.locations.map(location => {
    const cells: TableCellInput[] = [
      { text: location.directory || "?", tone: "base" },
      { text: String(location.sessions), tone: "muted" },
      { text: String(location.snapshots), tone: "muted" },
    ]
    if (layout.tier !== "narrow") cells.push({ text: `${formatClock(location.lastActiveAt)}Z`, tone: "muted" })
    return cells
  })
  return buildTable(specs, rows, layout)
}

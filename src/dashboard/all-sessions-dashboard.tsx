/**
 * The all-sessions dashboard: `/context-doctor all` (cross-location
 * statistics). Tab bodies (Overview / Tools / Sessions / Usage / Details)
 * rendered from the pure view model, an explicit unavailable state, and the
 * `AllSessionsDashboard` component that mounts them in the shared shell.
 */
import { TextAttributes } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { useTerminalDimensions } from "@opentui/solid"
import type { KeymapLayer } from "@opencode/plugin/tui/context"
import { createMemo } from "solid-js"
import { kpiGrid, layoutFor, type DashboardLayout } from "./layout.ts"
import { allSessionsSessionsTable, allSessionsToolTables, perModelTable } from "./report-tables.ts"
import { allSessionsDialogPlan, allSessionsDetails, allSessionsHeader, allSessionsKpis, allSessionsUsageModel } from "./dashboard.ts"
import { paletteFrom, type DashboardPalette } from "./palette.ts"
import { DashboardShell, HeaderView, KpiView, KeyValueRows, NoteLines, ProseBlocks, SectionTitle, TableView } from "./shell.tsx"
import type { GlobalStatsPayload } from "../types.ts"

// --- all-sessions tab bodies ---------------------------------------------------

function AllOverviewTab(props: { readonly stats: GlobalStatsPayload; readonly colors: DashboardPalette; readonly layout: DashboardLayout }): JSX.Element {
  const stats = props.stats
  return (
    <box flexDirection="column">
      <KpiView grid={kpiGrid(allSessionsKpis(stats), props.layout)} colors={props.colors} />
      <SectionTitle title="Estimated context by model (per-session latest snapshot)" colors={props.colors} />
      <TableView model={perModelTable(stats, props.layout)} colors={props.colors} />
      <NoteLines
        lines={[
          "Per-session snapshot estimates only: repeated snapshots of one session are never summed as consumption. Reported usage lives on the Usage tab.",
        ]}
        colors={props.colors}
      />
    </box>
  )
}

function AllToolsTab(props: { readonly stats: GlobalStatsPayload; readonly colors: DashboardPalette; readonly layout: DashboardLayout }): JSX.Element {
  const tables = allSessionsToolTables(props.stats, props.layout)
  return (
    <box flexDirection="column">
      <SectionTitle title="Tool schema footprint (each session's latest context only)" colors={props.colors} />
      <TableView model={tables.schema} colors={props.colors} />
      <SectionTitle title="Tool transcript I/O (each session's latest context only)" colors={props.colors} />
      <TableView model={tables.io} colors={props.colors} />
      <NoteLines lines={["Totals aggregate each session's latest retained snapshot; repeated snapshots of the same session are never summed."]} colors={props.colors} />
    </box>
  )
}

function AllSessionsTab(props: { readonly stats: GlobalStatsPayload; readonly colors: DashboardPalette; readonly layout: DashboardLayout }): JSX.Element {
  return (
    <box flexDirection="column">
      <SectionTitle title={`Newest sessions (top ${props.stats.sessions.length})`} colors={props.colors} />
      <TableView model={allSessionsSessionsTable(props.stats, props.layout)} colors={props.colors} />
    </box>
  )
}

function AllUsageTab(props: { readonly stats: GlobalStatsPayload; readonly colors: DashboardPalette; readonly layout: DashboardLayout }): JSX.Element {
  const usage = allSessionsUsageModel(props.stats)
  return (
    <box flexDirection="column">
      <SectionTitle title="Provider-reported usage totals (not estimates)" colors={props.colors} />
      {usage.available ? <KpiView grid={kpiGrid(usage.kpis, props.layout)} colors={props.colors} /> : <NoteLines lines={["No sessions observed with provider-reported usage yet."]} colors={props.colors} />}
      <KeyValueRows rows={usage.kv} colors={props.colors} />
    </box>
  )
}

function AllDetailsTab(props: { readonly stats: GlobalStatsPayload; readonly colors: DashboardPalette; readonly layout: DashboardLayout }): JSX.Element {
  return <ProseBlocks blocks={allSessionsDetails(props.stats, props.layout)} colors={props.colors} />
}

function allSessionsTabBody(tabId: string, stats: GlobalStatsPayload, colors: DashboardPalette, layout: DashboardLayout): JSX.Element {
  switch (tabId) {
    case "tools":
      return <AllToolsTab stats={stats} colors={colors} layout={layout} />
    case "sessions":
      return <AllSessionsTab stats={stats} colors={colors} layout={layout} />
    case "usage":
      return <AllUsageTab stats={stats} colors={colors} layout={layout} />
    case "details":
      return <AllDetailsTab stats={stats} colors={colors} layout={layout} />
    default:
      return <AllOverviewTab stats={stats} colors={colors} layout={layout} />
  }
}

/** All-sessions dashboard: /context-doctor all (cross-location aggregate). */
export function AllSessionsDashboard(props: {
  readonly stats: GlobalStatsPayload
  readonly layer: (factory: () => KeymapLayer) => void
  readonly theme?: unknown
  readonly themeMode?: string
}): JSX.Element {
  const colors = paletteFrom(props.theme, props.themeMode)
  const dimensions = useTerminalDimensions()
  const layout = createMemo(() => layoutFor(dimensions().width))
  // One source of truth for the tabs and the opening tab, mirroring how the
  // session dashboard consumes sessionDialogPlan().
  const plan = allSessionsDialogPlan()
  if (!props.stats.available) {
    return (
      <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
        <text fg={colors.heading} attributes={TextAttributes.BOLD}>Context Doctor · all sessions</text>
        <text fg={colors.error}>Unavailable: {props.stats.reason ?? "unknown"}</text>
        <text fg={colors.muted} wrapMode="word">Per-session reports continue to work from memory; disk persistence is not active.</text>
        <text fg={colors.muted}>esc close</text>
      </box>
    )
  }
  return (
    <DashboardShell
      tabs={plan.tabs}
      initialTabId={plan.initialTabId}
      colors={colors}
      layout={layout}
      layer={props.layer}
      header={(c, l) => {
        const model = allSessionsHeader(props.stats, l)
        return <HeaderView colors={c} title={model.title} badge={model.badge} badgeTone={model.badgeTone} meta={model.meta} />
      }}
      body={(tabId, c, l) => allSessionsTabBody(tabId, props.stats, c, l)}
    />
  )
}

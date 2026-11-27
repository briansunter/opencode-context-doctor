/**
 * The session report dashboard: `/context-doctor [short|detailed|tools] [N]`.
 *
 * Tab bodies (Overview / Tools / History / Usage / Details) rendered from the
 * pure view model, plus the `SessionDashboard` component that mounts them in
 * the shared shell.
 */
import type { JSX } from "@opentui/solid"
import { useTerminalDimensions } from "@opentui/solid"
import type { KeymapLayer } from "@opencode/plugin/tui/context"
import { createMemo } from "solid-js"
import { kpiGrid, layoutFor, type DashboardLayout } from "./layout.ts"
import { categoriesTable, historyModel, toolGroupsBlock, toolIOTable, toolSchemaTable } from "./report-tables.ts"
import { compositionBlock, dominantConsumerInsight, sessionDetails, sessionDialogPlan, sessionHeader, sessionKpis, sessionUsageModel, topSchemaToolInsight } from "./dashboard.ts"
import { paletteFrom, toneColor, type DashboardPalette } from "./palette.ts"
import { BarRows, DashboardShell, HeaderView, InsightLine, KpiView, KeyValueRows, NoteLines, ProseBlocks, SectionTitle, TableView, spanAttrs } from "./shell.tsx"
import type { ReportPayload } from "../types.ts"

// --- session tab bodies ------------------------------------------------------

function SessionOverviewTab(props: {
  readonly report: ReportPayload
  readonly colors: DashboardPalette
  readonly layout: DashboardLayout
}): JSX.Element {
  const report = props.report
  const composition = compositionBlock(report, props.layout)
  const insight = dominantConsumerInsight(report)
  return (
    <box flexDirection="column">
      <KpiView grid={kpiGrid(sessionKpis(report), props.layout)} colors={props.colors} />
      <SectionTitle title="Estimated input by section" colors={props.colors} />
      <text fg={props.colors.base}>
        <span {...spanAttrs(props.colors.info, undefined)}>≈</span>
        {` ${composition.totalText} tok total (heuristic estimate · exact numbers below)`}
      </text>
      <BarRows rows={composition.rows} colors={props.colors} />
      {insight === undefined ? null : <InsightLine text={insight.text} tone={insight.tone} colors={props.colors} />}
      <SectionTitle title="Message categories (est, % of messages)" colors={props.colors} />
      <TableView model={categoriesTable(report, props.layout)} colors={props.colors} />
      <NoteLines
        lines={["Estimates are local heuristics, not tokenizer output; provider counts are on the Usage tab, attribution notes on Details."]}
        colors={props.colors}
      />
    </box>
  )
}

function SessionToolsTab(props: {
  readonly report: ReportPayload
  readonly colors: DashboardPalette
  readonly layout: DashboardLayout
}): JSX.Element {
  const report = props.report
  const insight = topSchemaToolInsight(report)
  const groups = toolGroupsBlock(report, props.layout)
  return (
    <box flexDirection="column">
      {insight === undefined ? null : <InsightLine text={insight.text} tone={insight.tone} colors={props.colors} />}
      <SectionTitle title={`Tool schemas in the request (${report.tools.total} tools · top ${report.tools.ranked.length} shown)`} colors={props.colors} />
      <TableView model={toolSchemaTable(report, props.layout)} colors={props.colors} />
      {groups.length > 0 ? (
        <box flexDirection="column">
          <SectionTitle title="Groups (heuristic attribution)" colors={props.colors} />
          <BarRows rows={groups} colors={props.colors} />
        </box>
      ) : null}
      <SectionTitle title="Tool I/O in transcript (est · subset of messages, not additive)" colors={props.colors} />
      <TableView model={toolIOTable(report, props.layout)} colors={props.colors} />
      <NoteLines
        lines={[
          `Schema figures come from the direct per-request tool definitions, not the full registered catalog (${report.tools.total} tools in this snapshot).`,
          "Transcript I/O is already counted inside the messages total — never add it on top.",
        ]}
        colors={props.colors}
      />
    </box>
  )
}

function SessionHistoryTab(props: {
  readonly report: ReportPayload
  readonly colors: DashboardPalette
  readonly layout: DashboardLayout
  readonly lastN: number | undefined
}): JSX.Element {
  const history = historyModel(props.report, props.layout, props.lastN)
  return (
    <box flexDirection="column">
      <SectionTitle title={`Snapshot history (${history.points} shown of ${history.totalPoints})`} colors={props.colors} />
      <NoteLines lines={[history.note]} colors={props.colors} />
      <TableView model={history.table} colors={props.colors} />
    </box>
  )
}

function SessionUsageTab(props: {
  readonly report: ReportPayload
  readonly colors: DashboardPalette
  readonly layout: DashboardLayout
}): JSX.Element {
  const usage = sessionUsageModel(props.report, props.layout)
  return (
    <box flexDirection="column">
      <SectionTitle title="Provider-reported usage (actual counts, not estimates)" colors={props.colors} />
      {usage.available ? <KpiView grid={kpiGrid(usage.kpis, props.layout)} colors={props.colors} /> : null}
      <KeyValueRows rows={usage.kv} colors={props.colors} />
      {usage.auxiliary.length > 0 ? (
        <box flexDirection="column">
          <SectionTitle title="Auxiliary requests (never summed)" colors={props.colors} />
          <KeyValueRows rows={usage.auxiliary} colors={props.colors} />
        </box>
      ) : null}
      {usage.utilization !== undefined ? (
        <box flexDirection="column">
          <SectionTitle title="Context window (estimate over registry limit)" colors={props.colors} />
          <text>
            <span {...spanAttrs(props.colors.muted, undefined)}>{`${usage.utilization.label}  `}</span>
            <span {...spanAttrs(toneColor(usage.utilization.tone, props.colors), undefined)}>{"█".repeat(usage.utilization.bar.filled)}</span>
            <span {...spanAttrs(props.colors.barEmpty, undefined)}>{"░".repeat(usage.utilization.bar.empty)}</span>
            <span {...spanAttrs(props.colors.base, undefined)}>{` ${usage.utilization.value}`}</span>
            {usage.utilization.percent === undefined ? null : (
              <span {...spanAttrs(toneColor(usage.utilization.tone, props.colors), undefined)}>{` ${usage.utilization.percent}`}</span>
            )}
          </text>
        </box>
      ) : (
        <NoteLines lines={["Context-window limit unavailable from the model registry; utilization not computed."]} colors={props.colors} />
      )}
      <SectionTitle title="Notes" colors={props.colors} />
      <NoteLines lines={usage.notes} colors={props.colors} />
    </box>
  )
}

function SessionDetailsTab(props: {
  readonly report: ReportPayload
  readonly colors: DashboardPalette
  readonly layout: DashboardLayout
}): JSX.Element {
  return <ProseBlocks blocks={sessionDetails(props.report, props.layout)} colors={props.colors} />
}

function sessionTabBody(
  tabId: string,
  report: ReportPayload,
  plan: { readonly lastN?: number },
  colors: DashboardPalette,
  layout: DashboardLayout,
): JSX.Element {
  switch (tabId) {
    case "tools":
      return <SessionToolsTab report={report} colors={colors} layout={layout} />
    case "history":
      return <SessionHistoryTab report={report} colors={colors} layout={layout} lastN={plan.lastN} />
    case "usage":
      return <SessionUsageTab report={report} colors={colors} layout={layout} />
    case "details":
      return <SessionDetailsTab report={report} colors={colors} layout={layout} />
    default:
      return <SessionOverviewTab report={report} colors={colors} layout={layout} />
  }
}

/** Session dashboard: /context-doctor [short|detailed|tools] [N]. */
export function SessionDashboard(props: {
  readonly report: ReportPayload
  readonly plan: ReturnType<typeof sessionDialogPlan>
  readonly layer: (factory: () => KeymapLayer) => void
  readonly theme?: unknown
  readonly themeMode?: string
}): JSX.Element {
  const colors = paletteFrom(props.theme, props.themeMode)
  const dimensions = useTerminalDimensions()
  const layout = createMemo(() => layoutFor(dimensions().width))
  return (
    <DashboardShell
      tabs={props.plan.tabs}
      initialTabId={props.plan.initialTabId}
      colors={colors}
      layout={layout}
      layer={props.layer}
      header={(c, l) => {
        const model = sessionHeader(props.report, l)
        return <HeaderView colors={c} title={model.title} badge={model.badge} badgeTone={model.badgeTone} meta={model.meta} />
      }}
      body={(tabId, c, l) => sessionTabBody(tabId, props.report, props.plan, c, l)}
    />
  )
}

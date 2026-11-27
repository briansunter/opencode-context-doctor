/**
 * Dashboard component library: the shared dialog chrome and the small
 * presentational primitives the tab bodies are built from.
 *
 * `DashboardShell` owns header, tab bar, scrollable tab body, footer, and the
 * modal keymap layer that exists only while the dashboard is mounted. All
 * layout, math, and elision live in the pure view model (./dashboard.ts);
 * these components only map semantic tones onto theme colors.
 */
import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { useTerminalDimensions } from "@opentui/solid"
import type { KeymapLayer } from "@opencode/plugin/tui/context"
import { createMemo, createSignal, For } from "solid-js"
import { dashboardCommands } from "./commands.ts"
import { footerHint, tabBarRows, type AlignedBarRow, type DashboardLayout, type DashboardTab, type KpiGrid, type Tone } from "./layout.ts"
import { TABLE_GAP_TEXT, type TableModel } from "./table.ts"
import { toneColor, type DashboardPalette } from "./palette.ts"

/**
 * `span` accepts fg/attributes at runtime (TextNodeOptions) but its JSX prop
 * type is narrowed to `{}`; build the attribute object with a local cast.
 */
export function spanAttrs(fg: string | undefined, attributes: number | undefined): JSX.IntrinsicElements["span"] {
  return { fg, attributes } as unknown as JSX.IntrinsicElements["span"]
}

export function HeaderView(props: {
  readonly title: string
  readonly badge: string
  readonly badgeTone: Tone
  readonly meta: readonly string[]
  readonly colors: DashboardPalette
}): JSX.Element {
  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1}>
        <text fg={props.colors.heading} attributes={TextAttributes.BOLD}>{props.title}</text>
        <text fg={toneColor(props.badgeTone, props.colors)}>[{props.badge}]</text>
      </box>
      <text fg={props.colors.muted}>{props.meta.join(" · ")}</text>
    </box>
  )
}

export function TabBar(props: {
  readonly tabs: readonly DashboardTab[]
  readonly active: () => string
  readonly colors: DashboardPalette
  readonly layout: DashboardLayout
}): JSX.Element {
  return (
    <box flexDirection="column" paddingTop={1} paddingBottom={1}>
      <For each={tabBarRows(props.tabs, props.active(), props.layout)}>
        {row => (
          <box flexDirection="row" gap={2}>
            <For each={row}>
              {tab => (
                <text
                  fg={tab.active ? props.colors.accent : props.colors.muted}
                  attributes={tab.active ? TextAttributes.BOLD : undefined}
                >
                  {tab.active && tab.marker ? `▌${tab.text}` : tab.marker ? ` ${tab.text}` : tab.text}
                </text>
              )}
            </For>
          </box>
        )}
      </For>
    </box>
  )
}

export function KpiView(props: { readonly grid: KpiGrid; readonly colors: DashboardPalette }): JSX.Element {
  return (
    <For each={props.grid.rows}>
      {row => (
        <box flexDirection="row" gap={2} paddingBottom={1}>
          <For each={row}>
            {kpi => (
              <box
                flexDirection="column"
                width={props.grid.cellWidth}
                border={["left"]}
                borderColor={toneColor(kpi.tone, props.colors)}
                paddingLeft={1}
              >
                <text fg={props.colors.muted}>{kpi.label}</text>
                <text fg={toneColor(kpi.tone, props.colors)} attributes={TextAttributes.BOLD}>{kpi.value}</text>
                {kpi.sub === undefined ? null : <text fg={props.colors.muted}>{kpi.sub}</text>}
              </box>
            )}
          </For>
        </box>
      )}
    </For>
  )
}

export function BarRows(props: { readonly rows: readonly AlignedBarRow[]; readonly colors: DashboardPalette }): JSX.Element {
  return (
    <For each={props.rows}>
      {row => (
        <text>
          <span {...spanAttrs(props.colors.muted, undefined)}>{`${row.label}  `}</span>
          <span {...spanAttrs(toneColor(row.tone, props.colors), undefined)}>{"█".repeat(row.bar.filled)}</span>
          <span {...spanAttrs(props.colors.barEmpty, undefined)}>{"░".repeat(row.bar.empty)}</span>
          <span {...spanAttrs(props.colors.base, undefined)}>{` ${row.value} `}</span>
          <span {...spanAttrs(toneColor(row.tone, props.colors), undefined)}>{row.percent}</span>
          {row.note === "" ? null : <span {...spanAttrs(props.colors.muted, undefined)}>{`  ${row.note}`}</span>}
        </text>
      )}
    </For>
  )
}

export function TableView(props: { readonly model: TableModel; readonly colors: DashboardPalette }): JSX.Element {
  return (
    <box flexDirection="column">
      <text fg={props.colors.muted} attributes={TextAttributes.BOLD}>{props.model.header.join(TABLE_GAP_TEXT).trimEnd()}</text>
      <For each={props.model.rows}>
        {row => (
          <text>
            <For each={row.cells}>
              {(cell, index) => (
                <span
                  {...spanAttrs(toneColor(cell.tone, props.colors), cell.bold ? TextAttributes.BOLD : undefined)}
                >
                  {index() === 0 ? cell.padded : `${TABLE_GAP_TEXT}${cell.padded}`}
                </span>
              )}
            </For>
          </text>
        )}
      </For>
    </box>
  )
}

export function SectionTitle(props: { readonly title: string; readonly colors: DashboardPalette }): JSX.Element {
  return <text fg={props.colors.heading} attributes={TextAttributes.BOLD} paddingTop={1}>{props.title}</text>
}

export function InsightLine(props: { readonly text: string; readonly tone: Tone; readonly colors: DashboardPalette }): JSX.Element {
  return (
    <text fg={toneColor(props.tone, props.colors)}>
      {`▸ ${props.text}`}
    </text>
  )
}

export function NoteLines(props: { readonly lines: readonly string[]; readonly colors: DashboardPalette }): JSX.Element {
  return (
    <For each={props.lines}>
      {line => (
        <text fg={props.colors.muted} wrapMode="word">{line}</text>
      )}
    </For>
  )
}

export function KeyValueRows(props: {
  readonly rows: readonly { readonly key: string; readonly value: string; readonly tone?: Tone }[]
  readonly colors: DashboardPalette
}): JSX.Element {
  const keyWidth = props.rows.reduce((max, row) => Math.max(max, row.key.length), 0)
  return (
    <For each={props.rows}>
      {row => (
        <text>
          <span {...spanAttrs(props.colors.muted, undefined)}>{`${row.key.padEnd(keyWidth)}  `}</span>
          <span {...spanAttrs(toneColor(row.tone ?? "base", props.colors), undefined)}>{row.value}</span>
        </text>
      )}
    </For>
  )
}

export function ProseBlocks(props: {
  readonly blocks: readonly { readonly title: string; readonly lines: readonly string[] }[]
  readonly colors: DashboardPalette
}): JSX.Element {
  return (
    <For each={props.blocks}>
      {block => (
        <box flexDirection="column" paddingBottom={1}>
          <SectionTitle title={block.title} colors={props.colors} />
          <For each={block.lines}>
            {line => (
              <text fg={props.colors.base} wrapMode="word">{line}</text>
            )}
          </For>
        </box>
      )}
    </For>
  )
}

/**
 * Shared dialog chrome: header, tab bar, scrollable tab body, footer, and the
 * modal keymap layer that exists only while this component is mounted.
 */
export function DashboardShell(props: {
  readonly tabs: readonly DashboardTab[]
  readonly initialTabId: string
  readonly colors: DashboardPalette
  readonly layout: () => DashboardLayout
  readonly layer: (factory: () => KeymapLayer) => void
  readonly header: (colors: DashboardPalette, layout: DashboardLayout) => JSX.Element
  readonly body: (tabId: string, colors: DashboardPalette, layout: DashboardLayout) => JSX.Element
}): JSX.Element {
  const dimensions = useTerminalDimensions()
  const [active, setActive] = createSignal(props.initialTabId)
  // Height budget: the shell (header + tab bar + footer + padding) needs
  // roughly 8-12 rows; the scroll area takes the rest so the root column
  // never exceeds the terminal/dialog height (overflow would compress the
  // header and overlap its rows).
  const maxHeight = createMemo(() => Math.max(6, dimensions().height - 12))

  let scroll: ScrollBoxRenderable | undefined
  const scrollBy = (delta: number) => {
    if (scroll && !scroll.isDestroyed) scroll.scrollBy(delta)
  }
  const select = (id: string) => {
    if (!props.tabs.some(tab => tab.id === id)) return
    setActive(id)
    if (scroll && !scroll.isDestroyed) scroll.scrollTop = 0
  }

  // Bindings live only while this dialog component is mounted (modal mode).
  props.layer(() => ({
    mode: "modal",
    commands: dashboardCommands(
      {
        tabs: props.tabs,
        current: active,
        select,
        pageSize: () => Math.max(3, Math.floor(maxHeight() * 0.6)),
      },
      scrollBy,
    ) as KeymapLayer["commands"],
  }))

  return (
    <box flexDirection="column" paddingBottom={1} paddingLeft={2} paddingRight={2}>
      {props.header(props.colors, props.layout())}
      <TabBar tabs={props.tabs} active={active} colors={props.colors} layout={props.layout()} />
      <scrollbox
        ref={(node: ScrollBoxRenderable) => {
          scroll = node
        }}
        maxHeight={maxHeight()}
        paddingLeft={1}
        paddingRight={1}
        scrollX={false}
      >
        {() => props.body(active(), props.colors, props.layout())}
      </scrollbox>
      <text fg={props.colors.muted}>{footerHint(props.layout())}</text>
    </box>
  )
}

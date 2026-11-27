/**
 * Keyboard navigation for the dashboard dialog as pure command descriptors.
 *
 * The commands are turned into a MODAL keymap layer by the dialog shell, so
 * the bindings exist only while the dashboard is mounted and never steal host
 * keys otherwise. No OpenTUI or SDK imports: the shape is structural, and
 * `tui.tsx`'s shell adapts it to the host's `KeymapLayer` type.
 */

// ---------------------------------------------------------------------------
// Keyboard navigation (pure command factory)
// ---------------------------------------------------------------------------

export interface DashboardNavigation {
  readonly tabs: readonly { readonly id: string; readonly title?: string }[]
  readonly current: () => string
  readonly select: (id: string) => void
  /** Viewport-relative page size in rows (defaults to 20). */
  readonly pageSize?: () => number
}

export type DashboardCommands = readonly {
  readonly id: string
  readonly title: string
  readonly group: string
  readonly bind: string
  readonly run: () => void
}[]

const JUMP = 1_000_000

/**
 * Modal-layer commands for the dashboard dialog. The layer is created by the
 * dialog component itself (see DashboardShell), so these bindings exist only
 * while the dialog is mounted and never steal host keys otherwise.
 */
export function dashboardCommands(nav: DashboardNavigation, scrollBy: (delta: number) => void): DashboardCommands {
  const page = () => Math.max(3, nav.pageSize?.() ?? 20)
  const step = (delta: number) => {
    const index = nav.tabs.findIndex(tab => tab.id === nav.current())
    if (index === -1 || nav.tabs.length === 0) return
    const next = (index + delta + nav.tabs.length) % nav.tabs.length
    nav.select(nav.tabs[next]!.id)
  }
  return [
    { id: "context-doctor.scroll.up", title: "Scroll up", group: "Context Doctor", bind: "up", run: () => scrollBy(-1) },
    { id: "context-doctor.scroll.down", title: "Scroll down", group: "Context Doctor", bind: "down", run: () => scrollBy(1) },
    { id: "context-doctor.scroll.page-up", title: "Page up", group: "Context Doctor", bind: "pageup", run: () => scrollBy(-page()) },
    { id: "context-doctor.scroll.page-down", title: "Page down", group: "Context Doctor", bind: "pagedown", run: () => scrollBy(page()) },
    { id: "context-doctor.scroll.top", title: "Jump to top", group: "Context Doctor", bind: "home", run: () => scrollBy(-JUMP) },
    { id: "context-doctor.scroll.bottom", title: "Jump to bottom", group: "Context Doctor", bind: "end", run: () => scrollBy(JUMP) },
    { id: "context-doctor.scroll.top-vim", title: "Jump to top (vim)", group: "Context Doctor", bind: "g", run: () => scrollBy(-JUMP) },
    { id: "context-doctor.scroll.bottom-vim", title: "Jump to bottom (vim)", group: "Context Doctor", bind: "G", run: () => scrollBy(JUMP) },
    { id: "context-doctor.tab.next", title: "Next tab", group: "Context Doctor", bind: "right", run: () => step(1) },
    { id: "context-doctor.tab.prev", title: "Previous tab", group: "Context Doctor", bind: "left", run: () => step(-1) },
    ...nav.tabs.map((tab, index) => ({
      id: `context-doctor.tab.${tab.id}`,
      title: `Open ${tab.title ?? tab.id} tab`,
      group: "Context Doctor",
      bind: String(index + 1),
      run: () => nav.select(tab.id),
    })),
  ]
}

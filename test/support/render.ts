/**
 * Shared offscreen-render harness for the dashboard components.
 *
 * Used by the isolated-renderer tests (test/dashboard/render.test.tsx) and by
 * the visual harnesses (scripts/preview.tsx, scripts/screenshots.tsx), so all
 * three mount, switch tabs, and capture frames through ONE code path.
 *
 * REACTIVITY PRECONDITION - read before changing how these are launched.
 * The dashboard is Solid JSX. Its reactivity depends on the Solid transform
 * being registered BEFORE any component module is compiled, which only
 * `--preload @opentui/solid/preload` (npm scripts) or bunfig.toml's
 * `[test] preload` guarantees. An inline `import "@opentui/solid/preload"` is
 * too late: ESM links the whole static import graph before evaluating anything,
 * so every .tsx in it is already compiled with the non-reactive runtime. The
 * symptom is silent and nasty - signals update, the frame does not, and a
 * "Tools tab" screenshot shows Overview content under a Tools label.
 * `switchTab` therefore FAILS LOUDLY when a tab switch does not change the
 * frame; never weaken that check to "make a harness run".
 */
import type { TestRendererSetup } from "@opentui/core/testing"
import type { JSX } from "@opentui/solid"
import { testRender } from "@opentui/solid"
import type { KeymapLayer } from "@opencode/plugin/tui/context"

/** Minimal shape of the keymap-layer commands the dashboards register. */
export interface DashboardCommand {
  readonly id: string
  readonly title: string
  readonly group: string
  readonly bind: string
  readonly run: () => void
}

export type LayerFactory = () => KeymapLayer

/** Collects the keymap-layer factories a dashboard registers with the host. */
export interface LayerCollector {
  readonly factories: readonly LayerFactory[]
  readonly layer: (factory: LayerFactory) => void
}

export function makeLayerCollector(): LayerCollector {
  const factories: LayerFactory[] = []
  return {
    factories,
    layer: factory => {
      factories.push(factory)
    },
  }
}

export interface TerminalSize {
  readonly width: number
  readonly height: number
}

export interface MountedDashboard {
  readonly setup: TestRendererSetup
  readonly collector: LayerCollector
  /** The modal layer's commands; asserts the dashboard registered exactly one layer. */
  commands(): readonly DashboardCommand[]
  /** Current character frame (padded to the full terminal size). */
  frame(): string
  /** Frame split into lines with trailing whitespace removed. */
  lines(): string[]
  /** Resize the terminal; the layout adapts without remounting. */
  resize(size: TerminalSize): Promise<void>
  /** Runs any bound command (e.g. "end", "pageup") and returns the settled frame. */
  run(bind: string): Promise<string>
  /**
   * Runs the tab command bound to `bind` and returns the new frame. Throws if the
   * frame did not switch to that tab (non-reactive runtime - see header).
   * `expect` is the active-tab marker to require; it defaults to `▌<bind>` and
   * must be given for arrow keys (`right` lands on `▌3`, not `▌right`).
   */
  switchTab(bind: string, options?: { expect?: string }): Promise<string>
  dispose(): Promise<void>
}

export const MISSING_PRELOAD_MESSAGE =
  "dashboard tab switch had no effect: the @opentui/solid preload was not applied before the components were compiled " +
  '(the JSX graph is non-reactive). Launch with `bun --preload @opentui/solid/preload <script>` ' +
  "(npm scripts already do this; `bun test` gets it from bunfig.toml)."

/** Time for Solid effects to flush after a command; matches the historical harnesses. */
const SETTLE_MS = 30

/**
 * `render` receives the keymap-layer registrar and returns the dashboard tree,
 * e.g. `layer => <SessionDashboard … layer={layer} />`.
 */
export async function mountDashboard(render: (layer: LayerCollector["layer"]) => JSX.Element, size: TerminalSize): Promise<MountedDashboard> {
  const collector = makeLayerCollector()
  const setup = await testRender(() => render(collector.layer), { width: size.width, height: size.height })
  await setup.flush()
  const commands = (): readonly DashboardCommand[] => {
    if (collector.factories.length !== 1) {
      throw new Error(`expected exactly one keymap-layer factory per mount, got ${collector.factories.length}`)
    }
    return (collector.factories[0]!().commands ?? []) as readonly DashboardCommand[]
  }
  const run = async (bind: string): Promise<string> => {
    const command = commands().find(candidate => candidate.bind === bind)
    if (command === undefined) throw new Error(`no dashboard command bound to "${bind}"`)
    command.run()
    await new Promise(resolve => setTimeout(resolve, SETTLE_MS))
    await setup.flush()
    return setup.captureCharFrame()
  }
  return {
    setup,
    collector,
    commands,
    frame: () => setup.captureCharFrame(),
    lines: () => setup.captureCharFrame().split("\n").map(line => line.replace(/\s+$/, "")),
    async resize(next) {
      setup.resize(next.width, next.height)
      await setup.flush()
    },
    run,
    async switchTab(bind, options = {}) {
      const marker = options.expect ?? `▌${bind}`
      const before = setup.captureCharFrame()
      const alreadyActive = before.includes(marker)
      const after = await run(bind)
      if (!after.includes(marker) || (after === before && !alreadyActive)) throw new Error(MISSING_PRELOAD_MESSAGE)
      return after
    },
    dispose: () => setup.dispose(),
  }
}

/**
 * Offline TUI preview harness: renders the /context-doctor dashboards on an
 * isolated OpenTUI test renderer (no TTY, no host app) and writes character
 * frames for several terminal sizes and tabs. Used for visual verification
 * during development; the same coverage is asserted in
 * test/dashboard/render.test.tsx.
 *
 * Usage: bun run preview [outPath]
 *
 * The default output is a transient file in the OS temp directory (override
 * with the first argument or an explicit docs path when you want to keep it).
 *
 * LAUNCH WITH THE PRELOAD (`bun run preview` does): the Solid transform must be
 * registered before any component is compiled. Launched without it, tab
 * switches silently render stale frames - the shared harness refuses to
 * continue in that case (see test/support/render.ts).
 */
import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { JSX } from "@opentui/solid"
import { AllSessionsDashboard } from "../src/dashboard/all-sessions-dashboard.tsx"
import { SessionDashboard } from "../src/dashboard/session-dashboard.tsx"
import { sessionDialogPlan } from "../src/dashboard/dashboard.ts"
import { fixtureReport, fixtureStats } from "../test/support/fixtures.ts"
import { mountDashboard, type LayerCollector } from "../test/support/render.ts"

const OUT = process.argv[2] ?? join(tmpdir(), "context-doctor-preview.txt")

interface Preview {
  readonly title: string
  readonly width: number
  readonly height: number
  /** Digit key of the tab to open before capturing. */
  readonly tab?: string
}

const SESSION_PREVIEWS: readonly Preview[] = [
  { title: "session · wide 110x34 · Overview", width: 110, height: 34 },
  { title: "session · wide 110x34 · Tools", width: 110, height: 34, tab: "2" },
  { title: "session · wide 110x34 · History", width: 110, height: 34, tab: "3" },
  { title: "session · wide 110x34 · Usage", width: 110, height: 34, tab: "4" },
  { title: "session · wide 110x34 · Details", width: 110, height: 34, tab: "5" },
  { title: "session · medium 76x30 · Overview", width: 76, height: 30 },
  { title: "session · medium 76x30 · Tools", width: 76, height: 30, tab: "2" },
  { title: "session · narrow 46x26 · Overview", width: 46, height: 26 },
  { title: "session · narrow 46x26 · Tools", width: 46, height: 26, tab: "2" },
]

const ALL_PREVIEWS: readonly Preview[] = [
  { title: "all-sessions · wide 110x34 · Overview", width: 110, height: 34 },
  { title: "all-sessions · wide 110x34 · Sessions", width: 110, height: 34, tab: "3" },
]

// Simple sequential mount per preview (clearest output, still fast).
async function renderPreview(preview: Preview, mount: (layer: LayerCollector["layer"]) => JSX.Element): Promise<string> {
  const mounted = await mountDashboard(mount, { width: preview.width, height: preview.height })
  const frame = preview.tab === undefined ? mounted.frame() : await mounted.switchTab(preview.tab)
  await mounted.dispose()
  return `\n===== ${preview.title} =====\n${frame}`
}

const parts: string[] = []
for (const preview of SESSION_PREVIEWS) {
  parts.push(await renderPreview(preview, layer => <SessionDashboard report={fixtureReport()} plan={sessionDialogPlan({})} layer={layer} />))
}
for (const preview of ALL_PREVIEWS) {
  parts.push(await renderPreview(preview, layer => <AllSessionsDashboard stats={fixtureStats()} layer={layer} />))
}
const out = parts.join("\n")
writeFileSync(OUT, out)
console.log(`wrote ${OUT} (${out.length} chars)`)

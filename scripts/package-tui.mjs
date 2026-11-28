// GitHub installs live inside node_modules, where OpenCode 2.3.x does not
// apply its Solid JSX transform to plugin source. Use the same transform at
// packaging time, leaving OpenCode and its UI runtime imports to the host.
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"

const output = "dist/tui.js"
const result = await Bun.build({
  entrypoints: ["tui.tsx"],
  target: "bun",
  format: "esm",
  plugins: [createSolidTransformPlugin()],
  external: ["solid-js", "solid-js/*", "@opentui/*", "@opencode/*"],
  write: false,
})

if (!result.success || result.outputs.length !== 1) {
  throw new Error("Expected one compiled TUI entry", { cause: result.logs })
}
const bundle = await result.outputs[0].text()

if (process.argv.includes("--check")) {
  const committed = await readFile(output, "utf8").catch(() => undefined)
  if (bundle !== committed) throw new Error("TUI bundle is stale. Run bun run package:tui.")
} else {
  await mkdir("dist", { recursive: true })
  await writeFile(output, bundle)
}

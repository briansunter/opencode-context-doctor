/**
 * Captures every console.* call made while `fn` runs, restoring the original
 * methods even if it throws. Used to prove the plugin never logs raw error
 * text (host log capture would persist it).
 */
export interface ConsoleCapture {
  readonly calls: readonly (readonly unknown[])[]
  readonly text: string
}

/** Best-effort single-line rendering of an argument; never throws. */
function render(arg: unknown): string {
  if (typeof arg === "string") return arg
  try {
    return String(JSON.stringify(arg) ?? arg)
  } catch {
    return String(arg)
  }
}

export async function captureConsole<T>(fn: () => T | Promise<T>): Promise<{ result: T; console: ConsoleCapture }> {
  const calls: unknown[][] = []
  const originals = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug } as const
  const record = (...args: unknown[]) => {
    calls.push(args)
  }
  console.log = record
  console.warn = record
  console.error = record
  console.info = record
  console.debug = record
  try {
    const result = await fn()
    return { result, console: { calls, text: calls.map(args => args.map(render).join(" ")).join("\n") } }
  } finally {
    console.log = originals.log
    console.warn = originals.warn
    console.error = originals.error
    console.info = originals.info
    console.debug = originals.debug
  }
}

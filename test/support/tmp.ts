/**
 * Small async/temp-directory helpers shared by the test suites and the
 * development harnesses (smoke, bench).
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** A private directory under the OS temp dir; returns its absolute path. */
export function tempDirectory(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix.endsWith("-") ? prefix : `${prefix}-`))
}

export function removeDirectory(directory: string): void {
  rmSync(directory, { recursive: true, force: true })
}

export interface WaitOptions {
  readonly timeoutMs?: number
  readonly intervalMs?: number
  readonly label?: string
}

/** Polls until `predicate` is true; throws (never hangs) on timeout. */
export async function waitUntil(predicate: () => boolean | Promise<boolean>, options: WaitOptions = {}): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 1_000
  const intervalMs = options.intervalMs ?? 5
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return
    if (Date.now() >= deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${options.label ?? "condition"}`)
    await sleep(intervalMs)
  }
}

/** Resolves once the persistence manager leaves the `pending` state. */
export function waitForActive(persistence: { health(): { status: string } }, options: WaitOptions = {}): Promise<void> {
  return waitUntil(() => persistence.health().status !== "pending", { label: "persistence to become ready", ...options })
}

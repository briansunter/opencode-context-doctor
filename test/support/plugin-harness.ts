/**
 * Server-plugin test context: an in-memory stand-in for the OpenCode V2 host
 * (`ctx`) that the real plugin definition is wired to.
 *
 * Shared by the plugin tests (test/plugin.test.ts), the smoke harness
 * (scripts/smoke.ts), and the architecture/privacy suites, so every one of
 * them drives the SAME SDK-shaped surface: hook registration, typed RPC
 * registration, the public event stream, and MCP/model/session lookups.
 *
 * Persistence is hermetic and real: each context gets its own state directory
 * (real worker thread + real SQLite), removed by `removeState()`.
 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { McpListOutput, ModelListOutput, SessionMessageInfo } from "@opencode/client"
import { fixtureModels, fixtureSessionMessages } from "./fixtures.ts"
import { waitUntil } from "./tmp.ts"

// ---------------------------------------------------------------------------
// SDK response shapes (compile-time pins)
//
// These mock the @opencode/client 2.0.30 generated outputs the plugin context
// proxies to. The typed assignments are deliberate: if the SDK's response
// wrappers change, this file stops typechecking (model.list / mcp.list return
// `{ location, data }` wrappers; session.context returns the bare array).
// ---------------------------------------------------------------------------

export const serversOutput: McpListOutput = {
  location: { directory: "/work/project" },
  data: [
    { name: "github", status: { status: "connected" } },
    { name: "docs", status: { status: "pending" } },
  ],
}

export const modelsOutput: ModelListOutput = {
  location: { directory: "/work/project" },
  data: fixtureModels() as ModelListOutput["data"],
}

export const contextMessages: SessionMessageInfo[] = fixtureSessionMessages() as unknown as SessionMessageInfo[]

/** Pushable async iterable standing in for the public event stream. */
export function eventChannel(signal?: AbortSignal) {
  const queued: unknown[] = []
  let wake: (() => void) | undefined
  let done = false
  const push = (event: unknown) => {
    queued.push(event)
    wake?.()
  }
  signal?.addEventListener("abort", () => {
    done = true
    wake?.()
  })
  const iterable: AsyncIterable<unknown> = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (queued.length > 0) return { value: queued.shift(), done: false }
          if (done) return { value: undefined, done: true }
          await new Promise<void>(resolve => {
            wake = resolve
          })
          if (queued.length > 0) return { value: queued.shift(), done: false }
          return { value: undefined, done: true }
        },
      }
    },
  }
  return { push, iterable }
}

export interface RpcCallContext {
  signal: AbortSignal
  error: (type: string, message: string, data?: unknown) => { type: string; message: string; data: unknown }
}

export const callContext: RpcCallContext = {
  signal: new AbortController().signal,
  error: (type, message, data) => ({ type, message, data }),
}

type RpcHandler = (input: unknown, context: RpcCallContext) => Promise<unknown>

export interface PluginContextOverrides {
  /** `ctx.options` passed to the plugin (no defaults are injected). */
  readonly pluginOptions?: Record<string, unknown>
  /** Location directory the plugin instance is bound to. */
  readonly directory?: string
  readonly appVersion?: string
  readonly mcpList?: () => Promise<unknown>
  readonly modelList?: () => Promise<unknown>
  readonly sessionContext?: () => Promise<unknown[]>
}

export interface PluginContext {
  /** The host context; pass to `plugin.setup(ctx as never)`. */
  readonly ctx: unknown
  readonly storageDirectory: string
  readonly channel: ReturnType<typeof eventChannel>
  readonly hookRegistrations: { name: string; callback: (event: unknown) => void }[]
  /** Events emitted through the typed RPC registration. */
  readonly emitted: { name: string; data: unknown }[]
  readonly disposed: string[]
  /** Handlers of the most recent `rpc.register` call. */
  handlers(): Record<string, RpcHandler>
  /** The registered `context` hook callback (asserts it exists). */
  contextHook(): (event: unknown) => void
  removeState(): void
}

export function createPluginContext(overrides: PluginContextOverrides = {}): PluginContext {
  const hookRegistrations: { name: string; callback: (event: unknown) => void }[] = []
  const emitted: { name: string; data: unknown }[] = []
  const disposed: string[] = []
  const channel = eventChannel()
  // Hermetic persistence: a private state directory per context (real worker + real sqlite).
  const storageDirectory = mkdtempSync(path.join(tmpdir(), "context-doctor-test-"))
  const directory = overrides.directory ?? "/work/project"
  let handlers: Record<string, RpcHandler> = {}

  const ctx = {
    app: { version: overrides.appVersion ?? "2.0.30-test", channel: "test" },
    location: { directory, project: { id: "p1", directory, canonical: directory } },
    // The private state directory is always injected (and stays overridable).
    options: { storageDirectory, ...(overrides.pluginOptions ?? {}) },
    mcp: { list: async () => (overrides.mcpList ? overrides.mcpList() : serversOutput) },
    model: { list: async () => (overrides.modelList ? overrides.modelList() : modelsOutput) },
    session: {
      context: async () => (overrides.sessionContext ? overrides.sessionContext() : contextMessages),
      hook: async (name: string, callback: (event: unknown) => void) => {
        hookRegistrations.push({ name, callback })
        return { dispose: async () => disposed.push(`hook:${name}`) }
      },
    },
    rpc: {
      register: async (definition: unknown, impl: Record<string, RpcHandler>) => {
        assert.equal((definition as { id: string }).id, "context-doctor")
        handlers = impl
        return {
          dispose: async () => disposed.push("rpc"),
          events: { emit: async (name: string, data: unknown) => void emitted.push({ name, data }) },
        }
      },
    },
    event: { subscribe: () => channel.iterable },
  }

  return {
    ctx,
    storageDirectory,
    channel,
    hookRegistrations,
    emitted,
    disposed,
    handlers: () => handlers,
    contextHook: () => {
      const hook = hookRegistrations.find(registration => registration.name === "context")
      assert.ok(hook, "context hook not registered")
      return hook.callback
    },
    removeState: () => rmSync(storageDirectory, { recursive: true, force: true }),
  }
}

/**
 * Structural stand-in for a `Plugin` definition: accepts the SDK `Context`
 * shape and returns the SDK's `Promise<Cleanup | void> | Cleanup | void`.
 */
export type PluginDefinitionLike = { readonly setup: (context: never) => unknown }

/**
 * Resolves once the debounced flush has landed: at least one flush, none
 * failed, nothing left dirty. Call it after captures; `session.call` alone
 * says nothing about what reached disk.
 */
export function waitUntilFlushed(session: Pick<PluginSession, "call">, options: { timeoutMs?: number } = {}): Promise<void> {
  return waitUntil(
    async () => {
      const health = ((await session.call("diagnostics")) as { persistence?: { flushes: number; flushFailures: number; dirtySessions: number } }).persistence
      return health !== undefined && health.flushes >= 1 && health.flushFailures === 0 && health.dirtySessions === 0
    },
    // Comfortably below Bun's default 5 s per-test timeout (a flush lands in
    // ~100 ms): when it never lands, THIS throws its clear message first and
    // the test's own cleanup runs, instead of the runner's generic timeout
    // firing at the same instant and its late rejection landing on the next test.
    { label: "the debounced flush to land", timeoutMs: 3_000, ...options },
  )
}

export interface PluginSession {
  readonly context: PluginContext
  /** Invoke a registered RPC handler (input defaults to `{}`). */
  call(method: string, input?: unknown): Promise<unknown>
  /** The plugin's cleanup, plus removal of the private state directory. */
  cleanup(): Promise<void>
}

/** Runs the real plugin definition against a fresh `PluginContext`. */
export async function startPlugin(plugin: PluginDefinitionLike, overrides: PluginContextOverrides = {}): Promise<PluginSession> {
  const context = createPluginContext(overrides)
  const returned = await plugin.setup(context.ctx as never)
  const rawCleanup = typeof returned === "function" ? (returned as () => void | Promise<void>) : undefined
  return {
    context,
    call: (method, input) => {
      const handler = context.handlers()[method]
      assert.ok(handler, `rpc method not registered: ${method}`)
      return handler(input ?? {}, callContext)
    },
    cleanup: async () => {
      await rawCleanup?.()
      context.removeState()
    },
  }
}

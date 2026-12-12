/**
 * MCP server-name cache for the heuristic tool-group attribution.
 *
 * The context hook sits on the model-request path and must stay cheap and
 * synchronous, so it never queries the MCP registry itself: names are read
 * here (registry reads, not connections) into a small cache that the hook
 * consults synchronously. Any failure keeps the previous cache, and tool
 * grouping simply degrades to "other".
 */

/** Keeps the string, non-empty `name` of each entry; drops non-objects and malformed names. */
export function extractMcpServerNames(data: readonly unknown[]): readonly string[] {
  const names: string[] = []
  for (const server of data) {
    const name = server && typeof server === "object" ? (server as { name?: unknown }).name : undefined
    if (typeof name === "string" && name.length > 0) names.push(name)
  }
  return names
}

export interface McpNameCache {
  /** Current cached server names (empty until the first refresh resolves). */
  names(): readonly string[]
  /**
   * Re-reads the registry. Never throws. Only a well-formed reply replaces the
   * cache; a throw or a malformed reply keeps the previous names.
   */
  refresh(): Promise<void>
  /**
   * Resolves once the first refresh settles or `timeoutMs` elapses, whichever
   * comes first, so plugin setup can never hang on a slow registry. A refresh
   * that outlives the timeout still lands in the cache when it completes.
   */
  ready(timeoutMs: number): Promise<void>
}

export function createMcpNameCache(list: () => Promise<unknown>): McpNameCache {
  let cached: readonly string[] = []
  const refresh = async (): Promise<void> => {
    try {
      const data = (await list()) as { data?: unknown } | null | undefined
      const servers = data?.data
      // An array replaces the cache (even when it yields no names); anything
      // else is a malformed reply and leaves the previous cache in place.
      if (Array.isArray(servers)) cached = extractMcpServerNames(servers)
    } catch {
      // Keep the previous cache; grouping degrades to "other".
    }
  }
  return {
    names: () => cached,
    refresh,
    ready: async timeoutMs => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          refresh(),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, timeoutMs)
            ;(timer as { unref?: () => void }).unref?.()
          }),
        ])
      } finally {
        // A fast registry must not leave the timeout pending behind it.
        if (timer !== undefined) clearTimeout(timer)
      }
    },
  }
}

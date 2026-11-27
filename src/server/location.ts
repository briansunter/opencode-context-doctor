/**
 * Location identity for one plugin instance.
 *
 * The server runs one plugin instance per location (project directory). Each
 * instance receives every public server event, so it must filter events by
 * location before applying them; events without a verifiable location are
 * ignored (fail closed). The location's canonical directory is also the
 * per-location isolation key for on-disk persistence.
 */

export interface PluginLocation {
  readonly directory: string
  readonly workspaceID?: string
}

/** True only when the event carries exactly this instance's directory (and no conflicting workspace). */
export function locationMatches(event: unknown, plugin: PluginLocation): boolean {
  if (typeof event !== "object" || event === null) return false
  const e = event as { directory?: unknown; workspaceID?: unknown }
  if (typeof e.directory !== "string" || e.directory.length === 0) return false
  if (e.directory !== plugin.directory) return false
  if (plugin.workspaceID !== undefined && typeof e.workspaceID === "string" && e.workspaceID !== plugin.workspaceID) {
    return false
  }
  return true
}

/**
 * The directory that identifies this instance's location for persistence.
 * The host's canonical project directory is preferred when it provides one
 * (symlinks and moved checkouts then share one location key); otherwise the
 * instance's own directory is used. Empty when neither is usable.
 */
export function resolveCanonicalDirectory(location: unknown): string {
  const info = location as { directory?: unknown; project?: { canonical?: unknown } | null } | null | undefined
  if (typeof info?.project?.canonical === "string" && info.project.canonical.length > 0) return info.project.canonical
  return typeof info?.directory === "string" && info.directory.length > 0 ? info.directory : ""
}

/**
 * Reported-usage handling for the unfiltered public event stream.
 *
 * Every location's plugin instance receives every public server event, so each
 * one is filtered before it is applied:
 *
 *  1. only the two usage event types are considered,
 *  2. the event's location must be verifiably this instance's own (fail closed),
 *  3. the session must be one this instance tracks (session ownership),
 *  4. cumulative totals replace, auxiliary records are kept apart, and
 *  5. persistence is only notified when usage state actually changed
 *     (a stale cumulative event keeps the old object and is a no-op).
 *
 * Malformed events are ignored, never thrown.
 */
import { applyAuxiliary, applyCumulative, classifyUsageEvent, type SessionUsage } from "../session/usage.ts"
import { locationMatches, type PluginLocation } from "./location.ts"

/** What the handler needs from the owning plugin: tracked sessions and a change notification. */
export interface UsageEventSink {
  /**
   * The LIVE record of a tracked session, or undefined for a session this
   * location does not track. The handler assigns the new usage state onto the
   * returned object (`record.usage = next`), so it must be the record itself -
   * a copy or a fresh wrapper would silently discard every update.
   */
  get(sessionID: string): { usage: SessionUsage } | undefined
  /** Called after a session's usage state actually changed (e.g. to mark it dirty for persistence). */
  usageChanged(sessionID: string): void
}

/**
 * Applies one public event. Returns true when it changed a tracked session's
 * usage. Never throws - not even for an event with hostile accessors: the
 * subscription loop must keep running whatever the stream delivers (the loop
 * also guards the call, as defense in depth).
 */
export function applyUsageEvent(
  event: unknown,
  plugin: PluginLocation,
  sink: UsageEventSink,
  now: () => number = () => Date.now(),
): boolean {
  try {
    return apply(event, plugin, sink, now)
  } catch {
    return false
  }
}

function apply(event: unknown, plugin: PluginLocation, sink: UsageEventSink, now: () => number): boolean {
  const e = event as { type?: unknown; created?: unknown; location?: unknown; data?: unknown } | null | undefined
  if (e?.type !== "session.usage.updated" && e?.type !== "session.usage.recorded") return false
  // Every location's plugin sees every public event; only accept our own.
  if (!locationMatches(e.location, plugin)) return false
  const classified = classifyUsageEvent(e as { type: string; created?: number; data?: unknown })
  if (classified.kind === "ignored" || classified.tokens === undefined) return false
  const sessionID = classified.sessionID ?? ""
  const entry = sink.get(sessionID)
  if (!entry) return false // session ownership: only sessions this location tracks
  const at = typeof e.created === "number" ? e.created : now()
  const next =
    classified.kind === "cumulative"
      ? applyCumulative(entry.usage, classified.tokens, at)
      : applyAuxiliary(entry.usage, classified.source ?? "unknown", classified.tokens, at)
  if (next === entry.usage) return false
  entry.usage = next
  sink.usageChanged(sessionID)
  return true
}

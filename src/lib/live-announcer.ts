export type AnnounceableEvent = {
  type: string;
  /** Set on `match.scored`: the whole tournament is decided. */
  complete?: unknown;
};

/**
 * Turns the events that arrived since the last announcement into at most one
 * sentence for a screen-reader live region. A burst (a corrected result that
 * rewrites a bracket, or a reconnect that replays several) must not read out
 * as a stream of interruptions, so the most important fact wins and the rest
 * is counted. Roster edits are silent: spectators watch results, not seeding.
 */
export function summarizeForAnnouncement(
  events: readonly AnnounceableEvent[],
): string | null {
  if (events.some((e) => e.type === "match.scored" && e.complete === true))
    return "The tournament is complete.";
  if (events.some((e) => e.type === "tournament.started"))
    return "The tournament has started.";
  const results = events.filter((e) => e.type === "match.scored").length;
  if (results === 0) return null;
  return results === 1
    ? "A match result was updated."
    : `${results} match results were updated.`;
}

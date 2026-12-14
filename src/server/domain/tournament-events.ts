import type { Prisma } from "@prisma/client";

/** Events kept per tournament. A client further behind than this reloads instead of replaying. */
export const EVENT_RETENTION = 500;
/** Version of the event envelope below; bump it when a consumer would misread an old event. */
export const EVENT_VERSION = 1;

export type TournamentEventType =
  "roster.changed" | "tournament.started" | "match.scored";

export type TournamentEventData = Record<string, Prisma.InputJsonValue>;

/** One change as a client receives it. `seq` is the tournament revision the change produced. */
export type TournamentEventRecord = {
  seq: number;
  type: string;
  payload: Prisma.JsonValue;
  createdAt: Date;
};

/**
 * Writes the event for the revision the caller has just taken. Call it inside
 * the transaction that made the change: both commit or neither does, so a
 * client never hears about a change that was rolled back, and never misses one
 * that was kept. Old events beyond the retention window are pruned in the same
 * transaction.
 */
export async function appendTournamentEvent(
  tx: Prisma.TransactionClient,
  tournamentId: string,
  seq: number,
  type: TournamentEventType,
  data: TournamentEventData,
): Promise<void> {
  await tx.tournamentEvent.create({
    data: { tournamentId, seq, type, payload: { v: EVENT_VERSION, ...data } },
  });
  await tx.tournamentEvent.deleteMany({
    where: { tournamentId, seq: { lte: seq - EVENT_RETENTION } },
  });
}

/**
 * Whether a client that last saw `after` can be caught up by replay. It cannot
 * when it is older than the retention window, or ahead of the tournament (for
 * example after a database restore); it must reload the page state instead.
 */
export function canReplayFrom(after: number, revision: number): boolean {
  return after >= revision - EVENT_RETENTION && after <= revision;
}

/** Everything a source can supply. Pick'em availability is derived from the capabilities a snapshot declares. */
export const SOURCE_CAPABILITIES = [
  "phases",
  "entrants",
  "seeds",
  "matches",
  "games",
  "characters",
  "maps",
  "standings",
  "statistics",
] as const;

export type SourceCapability = (typeof SOURCE_CAPABILITIES)[number];

/** The local `TournamentFormat` values, plus UNKNOWN when the source does not say how a phase is played. */
export type SourceFormat =
  | "SINGLE_ELIMINATION"
  | "DOUBLE_ELIMINATION"
  | "ROUND_ROBIN"
  | "SWISS"
  | "FFA"
  | "UNKNOWN";

export type SourcePlayer = { externalId: string; name: string };

export type SourceEntrant = {
  externalId: string;
  name: string;
  /** Null when the source does not seed this entrant. */
  seed: number | null;
  players: SourcePlayer[];
};

/** A pool or group inside a phase. */
export type SourceGroup = { externalId: string; name: string };

export type SourcePhase = {
  externalId: string;
  name: string;
  format: SourceFormat;
  /** Position of the phase in the event, lowest first. */
  order: number;
  groups: SourceGroup[];
};

export type SourceStatValue = number | string | boolean;

/** `playerId` is null for a statistic of the whole entrant. */
export type SourceStat = {
  entrantId: string;
  playerId: string | null;
  key: string;
  value: SourceStatValue;
};

export type SourceSelection = {
  entrantId: string;
  playerId: string | null;
  character: string;
};

export type SourceGame = {
  /** The games of a match are numbered 1 to n. */
  number: number;
  winnerId: string | null;
  map: string | null;
  selections: SourceSelection[];
  stats: SourceStat[];
};

/** `entrantId` is null while the source has not decided who plays this slot. */
export type SourceSlot = {
  entrantId: string | null;
  score: number | null;
  placement: number | null;
};

export type SourceMatchState = "pending" | "in_progress" | "completed";

export type SourceMatch = {
  externalId: string;
  phaseId: string;
  groupId: string | null;
  /** Negative on the losers side of a double-elimination bracket. */
  round: number;
  label: string;
  state: SourceMatchState;
  slots: SourceSlot[];
  winnerId: string | null;
  games: SourceGame[];
  startsAt: string | null;
  completedAt: string | null;
  /** Changes whenever the source changes this result; used for idempotent sync. */
  version: string;
};

/** Tied entrants share a placement. */
export type SourceStanding = {
  phaseId: string;
  groupId: string | null;
  entrantId: string;
  placement: number;
};

/**
 * One event of one game, as the source publishes it. The snapshot is cached as JSON: dates are
 * ISO 8601 UTC strings and every id is the source's external id.
 */
export type SourceTournament = {
  externalId: string;
  name: string;
  sourceUrl: string;
  game: string | null;
  startsAt: string | null;
  /** What this snapshot supplies; the data of an undeclared capability is absent. */
  capabilities: SourceCapability[];
  phases: SourcePhase[];
  entrants: SourceEntrant[];
  matches: SourceMatch[];
  standings: SourceStanding[];
};

/** Adapters normalize public source data. Imported tournaments remain read-only. */
export interface TournamentConnector {
  /** Stable, lowercase `[a-z0-9-]`. */
  readonly id: string;
  /** Shown as attribution. */
  readonly name: string;
  /** The most this source can ever supply. */
  readonly capabilities: readonly SourceCapability[];
  /** Turns an administrator-typed URL or slug into an external id, or null when it is not this source's. Never fetches. */
  resolve(input: string): string | null;
  /** Fails with a `ConnectorError`. */
  fetchTournament(
    externalId: string,
    signal?: AbortSignal,
  ): Promise<SourceTournament>;
}

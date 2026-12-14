import { createHash } from "node:crypto";
import { ConnectorError } from "~/server/connectors/errors";
import {
  SOURCE_CAPABILITIES,
  type SourceCapability,
  type SourceFormat,
  type SourceMatch,
  type SourceMatchState,
  type SourceTournament,
  type TournamentConnector,
} from "~/server/connectors/types";

/** The pretend upstream payload: numeric ids, unix seconds and its own codes. */
type UpstreamEvent = {
  slug: string;
  title: string;
  game: string;
  startAt: number;
  phases: {
    id: number;
    name: string;
    type: string;
    order: number;
    pools: { id: number; name: string }[];
  }[];
  entrants: { id: number; playerId: number; name: string; seed: number }[];
  sets: UpstreamSet[];
  standings: { phase: number; pool: number; entrant: number; place: number }[];
};

type UpstreamSet = {
  id: number;
  phase: number;
  pool: number | null;
  round: number;
  label: string;
  state: 1 | 2 | 3;
  entrants: (number | null)[];
  scores: (number | null)[];
  winner: number | null;
  startAt: number | null;
  endAt: number | null;
  games: {
    order: number;
    winner: number | null;
    stage: string | null;
    picks: [entrant: number, character: string][];
    damage: [entrant: number, value: number][];
  }[];
};

const START = 1780736400; // 2026-06-06T09:00:00Z

/** Group stage: [pool, round, home, away, home score, away score]. */
const GROUP_RESULTS = [
  [11, 1, 101, 104, 2, 0],
  [11, 2, 101, 105, 2, 1],
  [11, 3, 104, 105, 2, 1],
  [12, 1, 102, 103, 2, 1],
  [12, 2, 102, 106, 2, 0],
  [12, 3, 103, 106, 2, 0],
] as const;

const UPSTREAM: UpstreamEvent = {
  slug: "fixture-invitational",
  title: "Fixture Invitational",
  game: "Example Arena",
  startAt: START,
  phases: [
    {
      id: 1,
      name: "Groups",
      type: "round_robin",
      order: 1,
      pools: [
        { id: 11, name: "Group A" },
        { id: 12, name: "Group B" },
      ],
    },
    {
      id: 2,
      name: "Playoffs",
      type: "single_elimination",
      order: 2,
      pools: [],
    },
  ],
  entrants: ["Atlas", "Birch", "Cedar", "Delta", "Ember", "Flint"].map(
    (name, index) => ({
      id: 101 + index,
      playerId: 1 + index,
      name: `Player ${name}`,
      seed: 1 + index,
    }),
  ),
  sets: [
    ...GROUP_RESULTS.map(
      ([pool, round, home, away, homeScore, awayScore], index) => ({
        id: pool * 100 + round,
        phase: 1,
        pool,
        round,
        label: `${pool === 11 ? "Group A" : "Group B"} round ${round}`,
        state: 3 as const,
        entrants: [home, away],
        scores: [homeScore, awayScore],
        winner: homeScore > awayScore ? home : away,
        startAt: START + index * 1800,
        endAt: START + index * 1800 + 1200,
        games: [],
      }),
    ),
    {
      id: 2001,
      phase: 2,
      pool: null,
      round: 1,
      label: "Semifinal 1",
      state: 3,
      entrants: [101, 103],
      scores: [2, 0],
      winner: 101,
      startAt: START + 14400,
      endAt: START + 15600,
      games: [
        {
          order: 1,
          winner: 101,
          stage: "Map Harbor",
          picks: [
            [101, "Knight"],
            [103, "Ranger"],
          ],
          damage: [
            [101, 1840],
            [103, 920],
          ],
        },
        {
          order: 2,
          winner: 101,
          stage: "Map Quarry",
          picks: [
            [101, "Knight"],
            [103, "Mage"],
          ],
          damage: [
            [101, 1510],
            [103, 1330],
          ],
        },
      ],
    },
    {
      id: 2002,
      phase: 2,
      pool: null,
      round: 1,
      label: "Semifinal 2",
      state: 2,
      entrants: [102, 104],
      scores: [1, 0],
      winner: null,
      startAt: START + 14400,
      endAt: null,
      games: [
        {
          order: 1,
          winner: 102,
          stage: "Map Quarry",
          picks: [
            [102, "Rogue"],
            [104, "Knight"],
          ],
          damage: [
            [102, 1700],
            [104, 1120],
          ],
        },
      ],
    },
    {
      id: 2003,
      phase: 2,
      pool: null,
      round: 2,
      label: "Final",
      state: 1,
      entrants: [101, null],
      scores: [null, null],
      winner: null,
      startAt: START + 18000,
      endAt: null,
      games: [],
    },
  ],
  standings: [
    { phase: 1, pool: 11, entrant: 101, place: 1 },
    { phase: 1, pool: 11, entrant: 104, place: 2 },
    { phase: 1, pool: 11, entrant: 105, place: 3 },
    { phase: 1, pool: 12, entrant: 102, place: 1 },
    { phase: 1, pool: 12, entrant: 103, place: 2 },
    { phase: 1, pool: 12, entrant: 106, place: 3 },
  ],
};

const FORMATS: Record<string, SourceFormat> = {
  round_robin: "ROUND_ROBIN",
  single_elimination: "SINGLE_ELIMINATION",
};
const STATES: Record<UpstreamSet["state"], SourceMatchState> = {
  1: "pending",
  2: "in_progress",
  3: "completed",
};
const ref = (id: number | null) => (id === null ? null : String(id));
const isoTime = (seconds: number | null) =>
  seconds === null ? null : new Date(seconds * 1000).toISOString();

/** Maps the upstream payload to the contract and leaves out what the source does not supply. */
function normalize(supplies: ReadonlySet<SourceCapability>): SourceTournament {
  const has = (capability: SourceCapability) => supplies.has(capability);
  const playerOf = new Map(
    UPSTREAM.entrants.map((entrant) => [entrant.id, String(entrant.playerId)]),
  );
  return {
    externalId: UPSTREAM.slug,
    name: UPSTREAM.title,
    sourceUrl: `https://example.invalid/tournaments/${UPSTREAM.slug}`,
    game: UPSTREAM.game,
    startsAt: isoTime(UPSTREAM.startAt),
    capabilities: SOURCE_CAPABILITIES.filter(has),
    phases: has("phases")
      ? UPSTREAM.phases.map((phase) => ({
          externalId: String(phase.id),
          name: phase.name,
          format: FORMATS[phase.type] ?? "UNKNOWN",
          order: phase.order,
          groups: phase.pools.map((pool) => ({
            externalId: String(pool.id),
            name: pool.name,
          })),
        }))
      : [],
    entrants: has("entrants")
      ? UPSTREAM.entrants.map((entrant) => ({
          externalId: String(entrant.id),
          name: entrant.name,
          seed: has("seeds") ? entrant.seed : null,
          players: [
            { externalId: String(entrant.playerId), name: entrant.name },
          ],
        }))
      : [],
    matches: has("matches")
      ? UPSTREAM.sets.map((set) => {
          const match: Omit<SourceMatch, "version"> = {
            externalId: String(set.id),
            phaseId: String(set.phase),
            groupId: ref(set.pool),
            round: set.round,
            label: set.label,
            state: STATES[set.state],
            slots: set.entrants.map((entrant, index) => ({
              entrantId: ref(entrant),
              score: set.scores[index] ?? null,
              placement: null,
            })),
            winnerId: ref(set.winner),
            games: has("games")
              ? set.games.map((game) => ({
                  number: game.order,
                  winnerId: ref(game.winner),
                  map: has("maps") ? game.stage : null,
                  selections: has("characters")
                    ? game.picks.map(([entrant, character]) => ({
                        entrantId: String(entrant),
                        playerId: playerOf.get(entrant) ?? null,
                        character,
                      }))
                    : [],
                  stats: has("statistics")
                    ? game.damage.map(([entrant, value]) => ({
                        entrantId: String(entrant),
                        playerId: playerOf.get(entrant) ?? null,
                        key: "damage",
                        value,
                      }))
                    : [],
                }))
              : [],
            startsAt: isoTime(set.startAt),
            completedAt: isoTime(set.endAt),
          };
          // The upstream has no revision numbers, so the version hashes everything the match reports.
          const version = createHash("sha256")
            .update(JSON.stringify(match))
            .digest("base64url");
          return { ...match, version };
        })
      : [],
    standings: has("standings")
      ? UPSTREAM.standings.map((standing) => ({
          phaseId: String(standing.phase),
          groupId: String(standing.pool),
          entrantId: String(standing.entrant),
          placement: standing.place,
        }))
      : [],
  };
}

export type FixtureConnectorOptions = {
  /** Thrown by the next fetches, one per fetch, before fetches succeed again. */
  failures?: readonly ConnectorError[];
  /** What the source supplies, every capability by default; the snapshot really leaves out the rest. */
  capabilities?: readonly SourceCapability[];
};

/** A synthetic source for tests and the connector guide: no network, never registered in production. */
export function createFixtureConnector(
  options: FixtureConnectorOptions = {},
): TournamentConnector {
  const capabilities = options.capabilities ?? SOURCE_CAPABILITIES;
  const failures = [...(options.failures ?? [])];
  return {
    id: "fixture",
    name: "Synthetic fixture",
    capabilities,
    resolve(input) {
      const url = URL.parse(input.trim());
      if (url?.protocol !== "https:" || url.hostname !== "example.invalid")
        return null;
      return (
        /^\/tournaments\/([a-z0-9-]+)(?:\/|$)/.exec(url.pathname)?.[1] ?? null
      );
    },
    async fetchTournament(externalId, signal) {
      if (signal?.aborted)
        throw new ConnectorError("aborted", "The fixture request was aborted.");
      const failure = failures.shift();
      if (failure) throw failure;
      if (externalId !== UPSTREAM.slug)
        throw new ConnectorError(
          "not_found",
          "The fixture source has no tournament with that id.",
        );
      return normalize(new Set(capabilities));
    },
  };
}

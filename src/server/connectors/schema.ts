import { z } from "zod";
import { ConnectorError } from "./errors";
import {
  SOURCE_CAPABILITIES,
  type SourceCapability,
  type SourceFormat,
  type SourceMatchState,
  type SourceTournament,
  type TournamentConnector,
} from "./types";

/** Data that cannot exist without other data: a match is played by entrants inside a phase, a map belongs to a game. */
const REQUIRES: { [C in SourceCapability]: readonly SourceCapability[] } = {
  phases: [],
  entrants: [],
  seeds: ["entrants"],
  matches: ["phases", "entrants"],
  games: ["matches"],
  characters: ["games"],
  maps: ["games"],
  standings: ["phases", "entrants"],
  statistics: ["games"],
};

const MAX = {
  phases: 64,
  groupsPerPhase: 1024,
  entrants: 8192,
  playersPerEntrant: 64,
  matches: 16384,
  slotsPerMatch: 128,
  gamesPerMatch: 64,
  selectionsPerGame: 256,
  statsPerGame: 2048,
  standings: 16384,
};

const id = z.string().min(1).max(128);
const text = (max: number) => z.string().max(max).regex(/\S/);
const date = z.iso.datetime().nullable();

const capabilities = z
  .array(z.enum(SOURCE_CAPABILITIES))
  .max(SOURCE_CAPABILITIES.length)
  .superRefine((list, ctx) => {
    if (new Set(list).size !== list.length)
      ctx.addIssue({ code: "custom", message: "Capabilities must be unique." });
    for (const capability of list)
      for (const needed of REQUIRES[capability])
        if (!list.includes(needed))
          ctx.addIssue({
            code: "custom",
            message: `Capability "${capability}" requires "${needed}".`,
          });
  });

const format = z.enum({
  SINGLE_ELIMINATION: "SINGLE_ELIMINATION",
  DOUBLE_ELIMINATION: "DOUBLE_ELIMINATION",
  ROUND_ROBIN: "ROUND_ROBIN",
  SWISS: "SWISS",
  FFA: "FFA",
  UNKNOWN: "UNKNOWN",
} satisfies { [F in SourceFormat]: F });

const state = z.enum({
  pending: "pending",
  in_progress: "in_progress",
  completed: "completed",
} satisfies { [S in SourceMatchState]: S });

const participant = { entrantId: id, playerId: id.nullable() };

const game = z.strictObject({
  number: z.int().min(1),
  winnerId: id.nullable(),
  map: text(128).nullable(),
  selections: z
    .array(z.strictObject({ ...participant, character: text(128) }))
    .max(MAX.selectionsPerGame),
  stats: z
    .array(
      z.strictObject({
        ...participant,
        key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        value: z.union([z.number(), z.string().max(256), z.boolean()]),
      }),
    )
    .max(MAX.statsPerGame),
});

const match = z.strictObject({
  externalId: id,
  phaseId: id,
  groupId: id.nullable(),
  round: z.int().min(-1024).max(1024),
  label: text(256),
  state,
  slots: z
    .array(
      z.strictObject({
        entrantId: id.nullable(),
        score: z.number().nullable(),
        placement: z.int().min(1).nullable(),
      }),
    )
    .max(MAX.slotsPerMatch),
  winnerId: id.nullable(),
  games: z.array(game).max(MAX.gamesPerMatch),
  startsAt: date,
  completedAt: date,
  version: z.string().min(1).max(256),
});

export const sourceTournamentSchema = z.strictObject({
  externalId: id,
  name: text(256),
  sourceUrl: z
    .url({ protocol: /^https$/, hostname: z.regexes.domain })
    .max(2048)
    .refine((value) => {
      const url = URL.parse(value);
      return url !== null && !url.username && !url.password;
    }, "The source URL must not carry credentials."),
  game: text(128).nullable(),
  startsAt: date,
  capabilities,
  phases: z
    .array(
      z.strictObject({
        externalId: id,
        name: text(256),
        format,
        order: z.int().min(0).max(1024),
        groups: z
          .array(z.strictObject({ externalId: id, name: text(256) }))
          .max(MAX.groupsPerPhase),
      }),
    )
    .max(MAX.phases),
  entrants: z
    .array(
      z.strictObject({
        externalId: id,
        name: text(256),
        seed: z.int().min(1).nullable(),
        players: z
          .array(z.strictObject({ externalId: id, name: text(256) }))
          .max(MAX.playersPerEntrant),
      }),
    )
    .max(MAX.entrants),
  matches: z.array(match).max(MAX.matches),
  standings: z
    .array(
      z.strictObject({
        phaseId: id,
        groupId: id.nullable(),
        entrantId: id,
        placement: z.int().min(1),
      }),
    )
    .max(MAX.standings),
}) satisfies z.ZodType<SourceTournament>;

/**
 * Validates what a connector returned and checks that it holds together: every reference
 * resolves, and the data of a capability the snapshot does not declare is absent.
 */
export function parseSourceTournament(
  connector: Pick<TournamentConnector, "id" | "capabilities">,
  value: unknown,
): SourceTournament {
  function fail(path: string, problem: string, cause?: unknown): never {
    throw new ConnectorError(
      "malformed",
      `Snapshot from connector "${connector.id}" is malformed: ${path} ${problem}.`,
      { cause },
    );
  }

  const parsed = sourceTournamentSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = (issue?.path ?? []).reduce<string>(
      (text, key) =>
        typeof key === "number"
          ? `${text}[${key}]`
          : `${text}${text ? "." : ""}${String(key)}`,
      "",
    );
    // An unrecognized key is named by the upstream data, so it stays out of the message.
    fail(
      path || "snapshot",
      issue?.code === "unrecognized_keys"
        ? "has unexpected keys"
        : `is invalid (${issue?.message})`,
      parsed.error,
    );
  }
  const snapshot = parsed.data;
  const declared = new Set(snapshot.capabilities);

  function assertUnique(
    keys: readonly (string | number | null)[],
    path: (index: number) => string,
    problem: string,
  ) {
    const seen = new Set<string | number>();
    keys.forEach((key, index) => {
      if (key === null) return;
      if (seen.has(key)) fail(path(index), problem);
      seen.add(key);
    });
  }
  function assertDeclared(
    capability: SourceCapability,
    present: boolean,
    path: string,
  ) {
    if (present && !declared.has(capability))
      fail(path, `is present without the "${capability}" capability`);
  }

  snapshot.capabilities.forEach((capability, index) => {
    if (!connector.capabilities.includes(capability))
      fail(
        `capabilities[${index}]`,
        `declares "${capability}", which the connector does not supply`,
      );
  });
  for (const collection of [
    "phases",
    "entrants",
    "matches",
    "standings",
  ] as const)
    assertDeclared(collection, snapshot[collection].length > 0, collection);

  assertUnique(
    snapshot.phases.map((phase) => phase.externalId),
    (index) => `phases[${index}].externalId`,
    "repeats the id of another phase",
  );
  assertUnique(
    snapshot.phases.map((phase) => phase.order),
    (index) => `phases[${index}].order`,
    "repeats the order of another phase",
  );
  snapshot.phases.forEach((phase, p) =>
    assertUnique(
      phase.groups.map((group) => group.externalId),
      (index) => `phases[${p}].groups[${index}].externalId`,
      "repeats the id of another group of this phase",
    ),
  );
  assertUnique(
    snapshot.entrants.map((entrant) => entrant.externalId),
    (index) => `entrants[${index}].externalId`,
    "repeats the id of another entrant",
  );
  assertUnique(
    snapshot.entrants.map((entrant) => entrant.seed),
    (index) => `entrants[${index}].seed`,
    "repeats the seed of another entrant",
  );
  snapshot.entrants.forEach((entrant, e) => {
    assertDeclared("seeds", entrant.seed !== null, `entrants[${e}].seed`);
    assertUnique(
      entrant.players.map((player) => player.externalId),
      (index) => `entrants[${e}].players[${index}].externalId`,
      "repeats the id of another player of this entrant",
    );
  });

  const groupsOf = new Map(
    snapshot.phases.map((phase) => [
      phase.externalId,
      new Set(phase.groups.map((group) => group.externalId)),
    ]),
  );
  const playersOf = new Map(
    snapshot.entrants.map((entrant) => [
      entrant.externalId,
      new Set(entrant.players.map((player) => player.externalId)),
    ]),
  );
  function assertPlace(path: string, phaseId: string, groupId: string | null) {
    const groups = groupsOf.get(phaseId);
    if (!groups) fail(`${path}.phaseId`, "references an unknown phase");
    if (groupId !== null && !groups.has(groupId))
      fail(`${path}.groupId`, "references a group outside its phase");
  }

  assertUnique(
    snapshot.matches.map((match) => match.externalId),
    (index) => `matches[${index}].externalId`,
    "repeats the id of another match",
  );
  snapshot.matches.forEach((match, m) => {
    const path = `matches[${m}]`;
    assertPlace(path, match.phaseId, match.groupId);
    match.slots.forEach(({ entrantId }, s) => {
      if (entrantId === null && match.state === "completed")
        fail(`${path}.slots[${s}].entrantId`, "is empty in a completed match");
      if (entrantId !== null && !playersOf.has(entrantId))
        fail(`${path}.slots[${s}].entrantId`, "references an unknown entrant");
    });
    assertUnique(
      match.slots.map((slot) => slot.entrantId),
      (index) => `${path}.slots[${index}].entrantId`,
      "repeats an entrant of this match",
    );
    const sides = new Set(match.slots.map((slot) => slot.entrantId));
    function assertSide(at: string, entrantId: string | null) {
      if (entrantId !== null && !sides.has(entrantId))
        fail(at, "is not an entrant of this match");
    }
    function assertPlayer(
      at: string,
      entry: { entrantId: string; playerId: string | null },
    ) {
      assertSide(`${at}.entrantId`, entry.entrantId);
      if (
        entry.playerId !== null &&
        !playersOf.get(entry.entrantId)?.has(entry.playerId)
      )
        fail(`${at}.playerId`, "is not a player of that entrant");
    }

    assertSide(`${path}.winnerId`, match.winnerId);
    assertDeclared("games", match.games.length > 0, `${path}.games`);
    assertUnique(
      match.games.map((game) => game.number),
      (index) => `${path}.games[${index}].number`,
      "repeats the number of another game",
    );
    match.games.forEach((game, g) => {
      const at = `${path}.games[${g}]`;
      if (game.number > match.games.length)
        fail(`${at}.number`, `is outside 1 to ${match.games.length}`);
      assertSide(`${at}.winnerId`, game.winnerId);
      assertDeclared("maps", game.map !== null, `${at}.map`);
      assertDeclared(
        "characters",
        game.selections.length > 0,
        `${at}.selections`,
      );
      assertDeclared("statistics", game.stats.length > 0, `${at}.stats`);
      game.selections.forEach((selection, index) =>
        assertPlayer(`${at}.selections[${index}]`, selection),
      );
      game.stats.forEach((stat, index) =>
        assertPlayer(`${at}.stats[${index}]`, stat),
      );
      assertUnique(
        game.stats.map((stat) =>
          JSON.stringify([stat.entrantId, stat.playerId, stat.key]),
        ),
        (index) => `${at}.stats[${index}]`,
        "repeats a statistic of the same entrant or player",
      );
    });
  });

  snapshot.standings.forEach((standing, s) => {
    assertPlace(`standings[${s}]`, standing.phaseId, standing.groupId);
    if (!playersOf.has(standing.entrantId))
      fail(`standings[${s}].entrantId`, "references an unknown entrant");
  });
  assertUnique(
    snapshot.standings.map((standing) =>
      JSON.stringify([standing.phaseId, standing.groupId, standing.entrantId]),
    ),
    (index) => `standings[${index}]`,
    "ranks an entrant already ranked in this phase and group",
  );

  return snapshot;
}

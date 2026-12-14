import { describe, expect, it } from "vitest";
import {
  validateRound,
  validateStatDefinition,
  type GameCatalog,
  type RoundParticipant,
  type RoundValidation,
  type StatDefinition,
} from "~/server/domain/games";

const stat = (overrides: Partial<StatDefinition>): StatDefinition => ({
  key: "kills",
  label: "Kills",
  type: "INTEGER",
  scope: "PLAYER",
  min: 0,
  max: 99,
  options: [],
  required: false,
  retired: false,
  ...overrides,
});

const catalog = (
  stats: StatDefinition[],
  overrides: Partial<GameCatalog> = {},
): GameCatalog => ({
  characters: ["Ember Knight", "Tide Witch"],
  maps: ["Glass Harbor", "Old Mill"],
  stats,
  ...overrides,
});

const team: RoundParticipant[] = [
  { entrantId: "red", players: ["Ana", "Bo"] },
  { entrantId: "blue", players: ["Cy"] },
];

function issuesOf(result: RoundValidation) {
  if (result.ok) throw new Error("Expected the round to be refused.");
  return result.issues;
}

describe("validateStatDefinition", () => {
  const base = {
    key: "kills",
    label: "Kills",
    type: "INTEGER" as const,
    scope: "PLAYER" as const,
  };

  it("accepts a bounded integer and refuses malformed keys", () => {
    expect(validateStatDefinition({ ...base, min: 0, max: 10 })).toEqual([]);
    for (const key of ["Kills", "1st", "has space", "", "a".repeat(41)])
      expect(validateStatDefinition({ ...base, key })).toEqual([
        expect.objectContaining({ path: "key" }),
      ]);
  });

  it("refuses inverted, fractional-integer and non-numeric bounds", () => {
    expect(validateStatDefinition({ ...base, min: 5, max: 1 })[0]?.path).toBe(
      "max",
    );
    expect(validateStatDefinition({ ...base, min: 0.5 })[0]?.path).toBe("min");
    expect(
      validateStatDefinition({ ...base, type: "BOOLEAN", max: 1 })[0]?.path,
    ).toBe("min");
    expect(
      validateStatDefinition({ ...base, type: "DECIMAL", min: 0.5, max: 1.5 }),
    ).toEqual([]);
  });

  it("needs two to twenty distinct options for a choice only", () => {
    const choice = { ...base, type: "CHOICE" as const };
    expect(
      validateStatDefinition({ ...choice, options: ["win"] }),
    ).toHaveLength(1);
    expect(
      validateStatDefinition({ ...choice, options: ["Win", "win"] }),
    ).toHaveLength(1);
    expect(
      validateStatDefinition({ ...choice, options: ["win", "loss"] }),
    ).toEqual([]);
    expect(
      validateStatDefinition({ ...base, options: ["a", "b"] })[0]?.path,
    ).toBe("options");
  });
});

describe("validateRound statistics", () => {
  it("accepts typed values and normalizes choices, maps and characters to the catalog spelling", () => {
    const result = validateRound(
      catalog([
        stat({}),
        stat({
          key: "outcome",
          label: "Outcome",
          type: "CHOICE",
          scope: "ENTRANT",
          min: null,
          max: null,
          options: ["Win", "Loss"],
        }),
      ]),
      team,
      {
        map: "glass harbor",
        selections: [
          { entrantId: "red", playerId: "ana", character: "TIDE WITCH" },
        ],
        stats: [
          { key: "kills", entrantId: "red", playerId: "ANA", value: 7 },
          { key: "outcome", entrantId: "blue", value: "loss" },
        ],
      },
    );
    expect(result).toEqual({
      ok: true,
      round: {
        map: "Glass Harbor",
        selections: [
          { entrantId: "red", playerId: "Ana", character: "Tide Witch" },
        ],
        stats: [
          { key: "kills", entrantId: "red", playerId: "Ana", value: 7 },
          { key: "outcome", entrantId: "blue", playerId: null, value: "Loss" },
        ],
      },
    });
  });

  it("enforces numeric bounds inclusively and rejects values of the wrong type", () => {
    const run = (value: unknown, definition = stat({})) =>
      validateRound(catalog([definition]), team, {
        stats: [
          { key: definition.key, entrantId: "red", playerId: "Ana", value },
        ],
      }).ok;
    expect(run(0)).toBe(true);
    expect(run(99)).toBe(true);
    expect(run(-1)).toBe(false);
    expect(run(100)).toBe(false);
    expect(run(2.5)).toBe(false);
    expect(run("7")).toBe(false);
    expect(run(Number.NaN)).toBe(false);
    expect(
      run(Number.POSITIVE_INFINITY, stat({ type: "DECIMAL", max: null })),
    ).toBe(false);
    expect(run(2.5, stat({ type: "DECIMAL" }))).toBe(true);
    expect(run("true", stat({ type: "BOOLEAN", min: null, max: null }))).toBe(
      false,
    );
    expect(run(false, stat({ type: "BOOLEAN", min: null, max: null }))).toBe(
      true,
    );
  });

  it("keeps scope straight: entrant statistics take no player and player statistics need one on the roster", () => {
    const definitions = catalog([
      stat({}),
      stat({ key: "score", label: "Score", scope: "ENTRANT" }),
    ]);
    const run = (row: { key: string; entrantId: string; playerId?: string }) =>
      validateRound(definitions, team, { stats: [{ ...row, value: 1 }] });
    expect(run({ key: "score", entrantId: "red" }).ok).toBe(true);
    expect(run({ key: "score", entrantId: "red", playerId: "Ana" }).ok).toBe(
      false,
    );
    expect(run({ key: "kills", entrantId: "red" }).ok).toBe(false);
    expect(run({ key: "kills", entrantId: "red", playerId: "Cy" }).ok).toBe(
      false,
    );
    expect(run({ key: "kills", entrantId: "green", playerId: "Ana" }).ok).toBe(
      false,
    );
  });

  it("refuses unknown, retired and duplicated statistics", () => {
    const definitions = catalog([
      stat({}),
      stat({ key: "old", retired: true }),
    ]);
    const row = { entrantId: "red", playerId: "Ana", value: 1 };
    const result = validateRound(definitions, team, {
      stats: [
        { ...row, key: "mystery" },
        { ...row, key: "old" },
        { ...row, key: "kills" },
        { ...row, key: "kills", playerId: "ana" },
      ],
    });
    expect(issuesOf(result).map((issue) => issue.path)).toEqual([
      "stats[0].key",
      "stats[1].key",
      "stats[3]",
    ]);
  });

  it("requires every required statistic for each entrant or rostered player", () => {
    const required = catalog([
      stat({ required: true }),
      stat({ key: "score", label: "Score", scope: "ENTRANT", required: true }),
      stat({ key: "old", label: "Old", required: true, retired: true }),
    ]);
    const result = validateRound(required, team, {
      stats: [
        { key: "kills", entrantId: "red", playerId: "Ana", value: 1 },
        { key: "score", entrantId: "red", value: 10 },
      ],
    });
    expect(issuesOf(result).map((issue) => issue.message)).toEqual([
      "Kills is required for Bo.",
      "Kills is required for Cy.",
      "Score is required for entrant blue.",
    ]);
  });

  it("does not demand a per-player statistic from a solo entrant without a roster", () => {
    const result = validateRound(
      catalog([stat({ required: true })]),
      [{ entrantId: "solo", players: [] }],
      {},
    );
    expect(result.ok).toBe(true);
  });

  it("reports every problem with its path instead of stopping at the first", () => {
    const result = validateRound(catalog([stat({})]), team, {
      map: "Nowhere",
      selections: [{ entrantId: "red", character: "Nobody" }],
      stats: [{ key: "kills", entrantId: "red", playerId: "Ana", value: 1000 }],
    });
    expect(issuesOf(result).map((issue) => issue.path)).toEqual([
      "map",
      "selections[0].character",
      "stats[0].value",
    ]);
  });
});

describe("validateRound maps and characters", () => {
  it("says so when the game has no maps or characters, and refuses a second pick for the same slot", () => {
    const bare = catalog([], { maps: [], characters: [] });
    expect(
      issuesOf(
        validateRound(bare, team, {
          map: "Old Mill",
          selections: [{ entrantId: "red", character: "Ember Knight" }],
        }),
      ).map((issue) => issue.message),
    ).toEqual(["This game has no maps.", "This game has no characters."]);

    const twice = validateRound(catalog([]), team, {
      selections: [
        { entrantId: "red", playerId: "Ana", character: "Ember Knight" },
        { entrantId: "red", playerId: "ana", character: "Tide Witch" },
        { entrantId: "red", playerId: "Bo", character: "Tide Witch" },
      ],
    });
    expect(issuesOf(twice).map((issue) => issue.path)).toEqual([
      "selections[1]",
    ]);
  });

  it("treats a null map as no map and never mutates its inputs", () => {
    const frozen = Object.freeze({
      map: null,
      stats: Object.freeze([
        Object.freeze({
          key: "kills",
          entrantId: "red",
          playerId: "Ana",
          value: 3,
        }),
      ]),
    });
    const definitions = catalog([stat({})]);
    const result = validateRound(definitions, Object.freeze(team), frozen);
    expect(result).toMatchObject({ ok: true, round: { map: null } });
  });
});

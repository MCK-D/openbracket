import { describe, expect, it } from "vitest";
import { ConnectorError, parseRetryAfter } from "~/server/connectors/errors";
import {
  connectors,
  createConnectorRegistry,
} from "~/server/connectors/registry";
import { parseSourceTournament } from "~/server/connectors/schema";
import {
  SOURCE_CAPABILITIES,
  type SourceCapability,
  type SourceTournament,
  type TournamentConnector,
} from "~/server/connectors/types";
import { describeConnectorContract } from "./contract";
import { createFixtureConnector } from "./fixture-connector";

describeConnectorContract("fixture", () => ({
  connector: createFixtureConnector(),
  knownExternalId: "fixture-invitational",
  unknownExternalId: "fixture-missing",
  resolvable:
    "https://example.invalid/tournaments/fixture-invitational/standings",
  unresolvable: "https://example.org/tournaments/fixture-invitational",
}));

describeConnectorContract("reduced fixture", () => ({
  connector: createFixtureConnector({
    capabilities: ["phases", "entrants", "matches"],
  }),
  knownExternalId: "fixture-invitational",
  unknownExternalId: "fixture-missing",
  resolvable: "https://example.invalid/tournaments/fixture-invitational",
  unresolvable: "fixture-invitational",
}));

const fetchFixture = (capabilities?: readonly SourceCapability[]) =>
  createFixtureConnector({ capabilities }).fetchTournament(
    "fixture-invitational",
  );
const allBut = (...removed: SourceCapability[]) =>
  SOURCE_CAPABILITIES.filter((capability) => !removed.includes(capability));

function get<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`The fixture has no item ${index}.`);
  return item;
}
/** A game of the completed semifinal, which has two. */
const game = (snapshot: SourceTournament, index: number) =>
  get(get(snapshot.matches, 6).games, index);

function thrownBy(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectorError);
    return error as ConnectorError;
  }
  throw new Error("Nothing was thrown.");
}

function malformation(
  value: unknown,
  connector: Pick<TournamentConnector, "id" | "capabilities"> = {
    id: "fixture",
    capabilities: SOURCE_CAPABILITIES,
  },
) {
  const error = thrownBy(() => parseSourceTournament(connector, value));
  expect(error).toMatchObject({ kind: "malformed", transient: false });
  return error.message;
}

describe("parseSourceTournament", () => {
  it.each<[string, (snapshot: SourceTournament) => void, RegExp]>([
    [
      "a repeated phase id",
      (s) => (get(s.phases, 1).externalId = "1"),
      /phases\[1\]\.externalId repeats/,
    ],
    [
      "a repeated phase order",
      (s) => (get(s.phases, 1).order = 1),
      /phases\[1\]\.order repeats/,
    ],
    [
      "a repeated group id in a phase",
      (s) => (get(get(s.phases, 0).groups, 1).externalId = "11"),
      /phases\[0\]\.groups\[1\]\.externalId repeats/,
    ],
    [
      "a repeated entrant id",
      (s) => (get(s.entrants, 1).externalId = "101"),
      /entrants\[1\]\.externalId repeats/,
    ],
    [
      "a repeated seed",
      (s) => (get(s.entrants, 1).seed = 1),
      /entrants\[1\]\.seed repeats/,
    ],
    [
      "a repeated player id in an entrant",
      (s) =>
        get(s.entrants, 0).players.push({
          externalId: "1",
          name: "Player Atlas",
        }),
      /entrants\[0\]\.players\[1\]\.externalId repeats/,
    ],
    [
      "a repeated match id",
      (s) => (get(s.matches, 1).externalId = "1101"),
      /matches\[1\]\.externalId repeats/,
    ],
    [
      "a match in an unknown phase",
      (s) => (get(s.matches, 0).phaseId = "9"),
      /matches\[0\]\.phaseId references an unknown phase/,
    ],
    [
      "a match in a group of another phase",
      (s) => (get(s.matches, 8).groupId = "11"),
      /matches\[8\]\.groupId references a group outside its phase/,
    ],
    [
      "a slot with an unknown entrant",
      (s) => (get(get(s.matches, 0).slots, 0).entrantId = "999"),
      /matches\[0\]\.slots\[0\]\.entrantId references an unknown entrant/,
    ],
    [
      "an entrant in two slots of a match",
      (s) => (get(get(s.matches, 0).slots, 1).entrantId = "101"),
      /matches\[0\]\.slots\[1\]\.entrantId repeats/,
    ],
    [
      "a completed match with an empty slot",
      (s) => (get(get(s.matches, 0).slots, 1).entrantId = null),
      /matches\[0\]\.slots\[1\]\.entrantId is empty in a completed match/,
    ],
    [
      "a winner outside the match",
      (s) => (get(s.matches, 0).winnerId = "106"),
      /matches\[0\]\.winnerId is not an entrant of this match/,
    ],
    [
      "a repeated game number",
      (s) => (game(s, 1).number = 1),
      /matches\[6\]\.games\[1\]\.number repeats/,
    ],
    [
      "a gap in game numbers",
      (s) => (game(s, 1).number = 3),
      /matches\[6\]\.games\[1\]\.number is outside 1 to 2/,
    ],
    [
      "a game winner outside the match",
      (s) => (game(s, 0).winnerId = "106"),
      /games\[0\]\.winnerId is not an entrant of this match/,
    ],
    [
      "a selection by an entrant outside the match",
      (s) => (get(game(s, 0).selections, 0).entrantId = "106"),
      /selections\[0\]\.entrantId is not an entrant of this match/,
    ],
    [
      "a selection by a player of another entrant",
      (s) => (get(game(s, 0).selections, 0).playerId = "6"),
      /selections\[0\]\.playerId is not a player of that entrant/,
    ],
    [
      "a statistic of an entrant outside the match",
      (s) => (get(game(s, 0).stats, 0).entrantId = "106"),
      /stats\[0\]\.entrantId is not an entrant of this match/,
    ],
    [
      "a statistic of a player of another entrant",
      (s) => (get(game(s, 0).stats, 0).playerId = "6"),
      /stats\[0\]\.playerId is not a player of that entrant/,
    ],
    [
      "a repeated statistic",
      (s) => game(s, 0).stats.push({ ...get(game(s, 0).stats, 0) }),
      /stats\[2\] repeats a statistic/,
    ],
    [
      "a standing in an unknown phase",
      (s) => (get(s.standings, 0).phaseId = "9"),
      /standings\[0\]\.phaseId references an unknown phase/,
    ],
    [
      "a standing in a group of another phase",
      (s) => (get(s.standings, 0).phaseId = "2"),
      /standings\[0\]\.groupId references a group outside its phase/,
    ],
    [
      "a standing of an unknown entrant",
      (s) => (get(s.standings, 0).entrantId = "999"),
      /standings\[0\]\.entrantId references an unknown entrant/,
    ],
    [
      "an entrant ranked twice in a group",
      (s) => s.standings.push({ ...get(s.standings, 0) }),
      /standings\[6\] ranks an entrant already ranked/,
    ],
    [
      "a plain HTTP source URL",
      (s) => (s.sourceUrl = "http://example.invalid/tournaments/fixture"),
      /sourceUrl is invalid/,
    ],
    [
      "a source URL carrying credentials",
      (s) => (s.sourceUrl = "https://user:pass@example.invalid/tournaments/x"),
      /sourceUrl is invalid \(The source URL must not carry credentials\.\)/,
    ],
    [
      "a date with a time zone offset",
      (s) => (s.startsAt = "2026-06-06T11:00:00+02:00"),
      /startsAt is invalid/,
    ],
    ["a blank name", (s) => (s.name = "  "), /: name is invalid/],
    [
      "a name over the length limit",
      (s) => (s.name = "x".repeat(257)),
      /: name is invalid/,
    ],
    [
      "too many players in an entrant",
      (s) =>
        (get(s.entrants, 0).players = Array.from({ length: 65 }, (_, i) => ({
          externalId: `p${i}`,
          name: `Player ${i}`,
        }))),
      /entrants\[0\]\.players is invalid/,
    ],
    [
      "a statistic key that is not snake_case",
      (s) => (get(game(s, 0).stats, 0).key = "Damage Dealt"),
      /stats\[0\]\.key is invalid/,
    ],
    [
      "a repeated capability",
      (s) => (s.capabilities = ["phases", "phases"]),
      /capabilities is invalid \(Capabilities must be unique\.\)/,
    ],
    [
      "a capability without the capability it requires",
      (s) => (s.capabilities = allBut("games")),
      /capabilities is invalid \(Capability "characters" requires "games"\.\)/,
    ],
  ])("rejects %s", async (_, corrupt, expected) => {
    const snapshot = await fetchFixture();
    corrupt(snapshot);
    expect(malformation(snapshot)).toMatch(expected);
  });

  it.each<
    [
      SourceCapability,
      SourceCapability[],
      (reduced: SourceTournament, full: SourceTournament) => void,
      RegExp,
    ]
  >([
    [
      "phases",
      ["entrants", "seeds"],
      (s, full) => (s.phases = full.phases),
      /: phases is present without the "phases" capability/,
    ],
    [
      "entrants",
      [],
      (s, full) => (s.entrants = full.entrants),
      /: entrants is present without the "entrants" capability/,
    ],
    [
      "seeds",
      allBut("seeds"),
      (s) => (get(s.entrants, 0).seed = 1),
      /entrants\[0\]\.seed is present without the "seeds" capability/,
    ],
    [
      "matches",
      ["phases", "entrants", "seeds", "standings"],
      (s, full) => (s.matches = full.matches),
      /: matches is present without the "matches" capability/,
    ],
    [
      "games",
      allBut("games", "characters", "maps", "statistics"),
      (s, full) => (get(s.matches, 6).games = get(full.matches, 6).games),
      /matches\[6\]\.games is present without the "games" capability/,
    ],
    [
      "characters",
      allBut("characters"),
      (s, full) => (game(s, 0).selections = game(full, 0).selections),
      /games\[0\]\.selections is present without the "characters" capability/,
    ],
    [
      "maps",
      allBut("maps"),
      (s) => (game(s, 0).map = "Map Harbor"),
      /games\[0\]\.map is present without the "maps" capability/,
    ],
    [
      "statistics",
      allBut("statistics"),
      (s, full) => (game(s, 0).stats = game(full, 0).stats),
      /games\[0\]\.stats is present without the "statistics" capability/,
    ],
    [
      "standings",
      allBut("standings"),
      (s, full) => (s.standings = full.standings),
      /: standings is present without the "standings" capability/,
    ],
  ])(
    "rejects %s data smuggled into a snapshot that does not declare it",
    async (_, capabilities, smuggle, expected) => {
      const reduced = await fetchFixture(capabilities);
      smuggle(reduced, await fetchFixture());
      expect(malformation(reduced)).toMatch(expected);
    },
  );

  it("rejects a capability the connector does not supply", async () => {
    const snapshot = await fetchFixture();
    expect(
      malformation(snapshot, {
        id: "fixture",
        capabilities: allBut("statistics"),
      }),
    ).toMatch(
      /capabilities\[8\] declares "statistics", which the connector does not supply/,
    );
  });

  it("keeps upstream values and key names out of the message", async () => {
    const wrongValue = await fetchFixture();
    get(get(wrongValue.matches, 0).slots, 0).entrantId = "upstream-secret";
    const extraKey = { ...(await fetchFixture()), "upstream-secret": true };
    expect(malformation(wrongValue)).not.toContain("upstream-secret");
    expect(malformation(extraKey)).not.toContain("upstream-secret");
  });
});

describe("parseRetryAfter", () => {
  const now = Date.UTC(2026, 0, 1, 12);
  it.each([
    ["delta-seconds", "120", 120_000],
    ["zero seconds", "0", 0],
    ["an HTTP-date in the future", "Thu, 01 Jan 2026 12:01:30 GMT", 90_000],
    ["an HTTP-date in the past", "Thu, 01 Jan 2026 11:58:30 GMT", 0],
    ["no header", null, null],
    ["an empty header", "", null],
    ["words", "soon", null],
    ["negative seconds", "-5", null],
    ["fractional seconds", "1.5", null],
    ["a date with the wrong weekday", "Fri, 01 Jan 2026 12:01:30 GMT", null],
    ["an impossible date", "Tue, 31 Feb 2026 12:01:30 GMT", null],
    ["a date without a time zone", "Thu Jan  1 12:01:30 2026", null],
  ] as const)("reads %s", (_, header, expected) => {
    expect(parseRetryAfter(header, now)).toBe(expected);
  });
});

describe("ConnectorError", () => {
  it.each([
    ["rate_limited", true],
    ["unavailable", true],
    ["not_found", false],
    ["unauthorized", false],
    ["malformed", false],
    ["aborted", false],
  ] as const)("treats %s as transient: %s", (kind, transient) => {
    expect(new ConnectorError(kind, "The source failed.").transient).toBe(
      transient,
    );
  });

  it("keeps retryAfterMs null or a finite number >= 0", () => {
    const wait = (retryAfterMs: number) =>
      new ConnectorError("rate_limited", "Slow down.", { retryAfterMs })
        .retryAfterMs;
    expect(wait(-500)).toBe(0);
    expect(wait(Number.NaN)).toBeNull();
    expect(wait(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("surfaces an injected rate limit with its wait, then recovers", async () => {
    const connector = createFixtureConnector({
      failures: [
        new ConnectorError("rate_limited", "The fixture is rate limited.", {
          retryAfterMs: parseRetryAfter("30", Date.now()),
        }),
      ],
    });
    const failed = await connector
      .fetchTournament("fixture-invitational")
      .catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ConnectorError);
    expect(failed).toMatchObject({
      kind: "rate_limited",
      retryAfterMs: 30_000,
      transient: true,
    });
    await expect(
      connector.fetchTournament("fixture-invitational"),
    ).resolves.toMatchObject({ externalId: "fixture-invitational" });
  });
});

describe("createConnectorRegistry", () => {
  it("rejects a connector id registered twice", () => {
    expect(() =>
      createConnectorRegistry([
        createFixtureConnector(),
        createFixtureConnector(),
      ]),
    ).toThrow(/registered twice/);
  });

  it.each(["", "Fixture", "fix_ture", "-fixture", "fix--ture", "x".repeat(33)])(
    "rejects the badly formed id %j",
    (id) => {
      expect(() =>
        createConnectorRegistry([{ ...createFixtureConnector(), id }]),
      ).toThrow(/must be up to 32 lowercase letters/);
    },
  );

  it("rejects capabilities without the capabilities they require", () => {
    expect(() =>
      createConnectorRegistry([
        { ...createFixtureConnector(), capabilities: ["maps"] },
      ]),
    ).toThrow(/"maps" requires "games"/);
  });

  it("finds a connector by id and rejects an unknown id as not_found", () => {
    const fixture = createFixtureConnector();
    const registry = createConnectorRegistry([fixture]);
    expect(registry.get("fixture")).toBe(fixture);
    expect(thrownBy(() => registry.get("startgg"))).toMatchObject({
      kind: "not_found",
    });
  });

  it("resolves input through the first connector that claims it", () => {
    const fixture = createFixtureConnector();
    const registry = createConnectorRegistry([
      { ...createFixtureConnector(), id: "other", resolve: () => null },
      fixture,
    ]);
    const resolved = registry.resolve(
      "https://example.invalid/tournaments/fixture-invitational",
    );
    expect(resolved?.connector).toBe(fixture);
    expect(resolved?.externalId).toBe("fixture-invitational");
    expect(registry.resolve("https://example.org/tournaments/x")).toBeNull();
  });

  it("never registers the fixture in production", () => {
    expect(connectors.list().map(({ id }) => id)).not.toContain("fixture");
  });
});

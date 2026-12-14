import { describe, expect, it } from "vitest";
import {
  generateBracket,
  resolveBracket,
  type MatchResult as BracketResult,
} from "~/server/domain/engines/elimination";
import { computeFfaStandings } from "~/server/domain/engines/ffa";
import {
  diffQualification,
  expandRule,
  qualify,
  type PlacementRef,
  type QualificationOptions,
  type QualificationPool,
  type QualificationRule,
  type TieResolution,
} from "~/server/domain/engines/qualification";
import {
  assignGroups,
  computeStandings,
  generateFixtures,
  type Fixture,
} from "~/server/domain/engines/round-robin";
import { computeSwissStandings } from "~/server/domain/engines/swiss";

const topN = (count: number): QualificationRule => ({ type: "topN", count });
const placements = (...slots: PlacementRef[]): QualificationRule => ({
  type: "placements",
  slots,
});
const at = (pool: string, rank: number): PlacementRef => ({ pool, rank });

/** Pool ranked in the given order; each entry of `ties` lists entrants left level. */
function pool(
  id: string,
  entrants: string[],
  {
    complete = true,
    ties = [],
  }: { complete?: boolean; ties?: string[][] } = {},
): QualificationPool {
  return {
    id,
    complete,
    standings: entrants.map((entrant, i) => ({
      entrant,
      rank: i + 1,
      unresolvedTieWith: (
        ties.find((tie) => tie.includes(entrant)) ?? []
      ).filter((other) => other !== entrant),
    })),
  };
}

const twoGroups = () => [
  pool("A", ["a1", "a2", "a3"]),
  pool("B", ["b1", "b2", "b3"]),
];

/** First-round pairings of a single-elimination bracket seeded with `seeding`. */
function firstRound(seeding: string[] | null) {
  if (seeding === null) throw new Error("Expected a seeding.");
  return resolveBracket(generateBracket(seeding, { type: "single" }), [])
    .matches.filter((m) => m.round === 1)
    .map((m) => m.entrants);
}

const isPair = (f: Fixture, x: string, y: string) =>
  (f.home === x && f.away === y) || (f.home === y && f.away === x);

/** Plays a whole round-robin group; `winner` returns null for a 1-1 draw. */
function playGroup(
  id: string,
  entrants: string[],
  winner: (f: Fixture) => string | null,
): QualificationPool {
  const { fixtures } = generateFixtures(entrants);
  const results = fixtures.map((f) => {
    const w = winner(f);
    return {
      matchId: f.id,
      homeScore: w === null ? 1 : w === f.home ? 2 : 0,
      awayScore: w === null ? 1 : w === f.away ? 2 : 0,
    };
  });
  return {
    id,
    standings: computeStandings(entrants, fixtures, results),
    complete: true,
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe("expandRule", () => {
  it("lists the placements a rule takes in downstream seed order", () => {
    expect(expandRule(topN(2), ["A", "B", "C"])).toEqual([
      at("A", 1),
      at("B", 1),
      at("C", 1),
      at("A", 2),
      at("B", 2),
      at("C", 2),
    ]);
    expect(expandRule(topN(1), ["C", "A"])).toEqual([at("C", 1), at("A", 1)]);
    expect(expandRule(placements(at("B", 2), at("A", 1)), ["A", "B"])).toEqual([
      at("B", 2),
      at("A", 1),
    ]);
  });

  it("rejects invalid rules and pool ids", () => {
    const ids = ["A", "B"];
    for (const count of [0, -1, 1.5, Number.NaN])
      expect(() => expandRule(topN(count), ids)).toThrow(/positive integer/);
    expect(() => expandRule(placements(), ids)).toThrow(/at least one slot/);
    expect(() => expandRule(placements(at("C", 1)), ids)).toThrow(
      /unknown pool "C"/,
    );
    for (const rank of [0, -2, 1.5])
      expect(() => expandRule(placements(at("A", rank)), ids)).toThrow(
        /rank must be a positive integer/,
      );
    expect(() =>
      expandRule(placements(at("A", 1), at("B", 1), at("A", 1)), ids),
    ).toThrow(/Placement 3 repeats rank 1 of pool "A"/);
    expect(() =>
      expandRule(
        { type: "bottomN", count: 1 } as unknown as QualificationRule,
        ids,
      ),
    ).toThrow(/Unknown qualification rule "bottomN"/);
    expect(() => expandRule(topN(1), [])).toThrow(/At least one pool/);
    expect(() => expandRule(topN(1), ["A", " "])).toThrow(/non-empty/);
    expect(() => expandRule(topN(1), ["A", "A"])).toThrow(
      /Duplicate pool id "A"/,
    );
  });
});

describe("qualify", () => {
  it("seeds two groups' top two so A1 meets B2 and B1 meets A2", () => {
    const result = qualify(twoGroups(), topN(2));
    expect(result.slots).toEqual([
      {
        seed: 1,
        source: at("A", 1),
        entrant: "a1",
        status: "qualified",
        tiedWith: [],
      },
      {
        seed: 2,
        source: at("B", 1),
        entrant: "b1",
        status: "qualified",
        tiedWith: [],
      },
      {
        seed: 3,
        source: at("A", 2),
        entrant: "a2",
        status: "qualified",
        tiedWith: [],
      },
      {
        seed: 4,
        source: at("B", 2),
        entrant: "b2",
        status: "qualified",
        tiedWith: [],
      },
    ]);
    expect(result).toMatchObject({
      seeding: ["a1", "b1", "a2", "b2"],
      complete: true,
    });
    expect(firstRound(result.seeding)).toEqual([
      ["a1", "b2"],
      ["b1", "a2"],
    ]);
  });

  it("seeds explicit cross-group placements in slot order", () => {
    const final = qualify(twoGroups(), placements(at("A", 1), at("B", 2)));
    expect(final.seeding).toEqual(["a1", "b2"]);
    expect(firstRound(final.seeding)).toEqual([["a1", "b2"]]);
    expect(
      qualify(twoGroups(), placements(at("B", 3), at("A", 1), at("B", 1)))
        .seeding,
    ).toEqual(["b3", "a1", "b1"]);
  });

  it("never seeds from a pool that is still playing", () => {
    const pools = [
      pool("A", ["a1", "a2", "a3"], { complete: false }),
      pool("B", ["b1", "b2", "b3"]),
    ];
    const result = qualify(pools, topN(2), { insufficient: "compact" });
    expect(result.slots.map((s) => [s.entrant, s.status])).toEqual([
      [null, "pending"],
      ["b1", "qualified"],
      [null, "pending"],
      ["b2", "qualified"],
    ]);
    expect(result).toMatchObject({ seeding: null, complete: false });
    const beyond = qualify(
      pools,
      placements(at("A", 4), at("B", 1), at("B", 2)),
      {
        insufficient: "compact",
      },
    );
    expect(beyond.slots[0]?.status).toBe("pending");
    expect(beyond.seeding).toBeNull();
  });

  it("blocks only the slots whose rank an unresolved tie spans", () => {
    const b = pool("B", ["b1", "b2"]);
    const tied = qualify(
      [pool("A", ["a1", "a2", "a3", "a4"], { ties: [["a4", "a2", "a3"]] }), b],
      topN(2),
    );
    expect(tied.slots[0]).toMatchObject({ entrant: "a1", status: "qualified" });
    expect(tied.slots[2]).toEqual({
      seed: 3,
      source: at("A", 2),
      entrant: null,
      status: "tied",
      tiedWith: ["a2", "a3", "a4"],
    });
    expect(tied).toMatchObject({ seeding: null, complete: false });
    const below = qualify(
      [pool("A", ["a1", "a2", "a3", "a4"], { ties: [["a3", "a4"]] }), b],
      topN(2),
    );
    expect(below.seeding).toEqual(["a1", "b1", "a2", "b2"]);
  });

  it("seeds tied entrants in the order an administrator decided", () => {
    const pools = [
      pool("A", ["a1", "a2", "a3", "a4"], {
        ties: [
          ["a1", "a2"],
          ["a3", "a4"],
        ],
      }),
      pool("B", ["b1", "b2", "b3"], { ties: [["b2", "b3"]] }),
    ];
    const result = qualify(pools, topN(2), {
      tieResolutions: [
        { pool: "B", order: ["b3", "b2"] },
        { pool: "A", order: ["a2", "a1"] },
      ],
    });
    expect(result.slots.map((s) => [s.entrant, s.status])).toEqual([
      ["a2", "qualified"],
      ["b1", "qualified"],
      ["a1", "qualified"],
      ["b3", "qualified"],
    ]);
    expect(result.seeding).toEqual(["a2", "b1", "a1", "b3"]);
  });

  it("rejects tie resolutions that do not order exactly one current tie", () => {
    const pools = [
      pool("A", ["a1", "a2", "a3", "a4", "a5"], {
        ties: [
          ["a1", "a2"],
          ["a3", "a4"],
        ],
      }),
      pool("B", ["b1", "b2"], { complete: false, ties: [["b1", "b2"]] }),
    ];
    const run =
      (...tieResolutions: TieResolution[]) =>
      () =>
        qualify(pools, topN(2), { tieResolutions });
    expect(run({ pool: "C", order: ["a1", "a2"] })).toThrow(/unknown pool "C"/);
    expect(run({ pool: "B", order: ["b2", "b1"] })).toThrow(
      /before every match/,
    );
    expect(run({ pool: "A", order: [] })).toThrow(/orders no entrant/);
    expect(run({ pool: "A", order: ["a2"] })).toThrow(
      /exactly the tied entrants "a1", "a2"/,
    );
    expect(run({ pool: "A", order: ["a2", "a1", "a1"] })).toThrow(/exactly/);
    expect(run({ pool: "A", order: ["a2", "a1", "a3"] })).toThrow(/exactly/);
    expect(run({ pool: "A", order: ["a2", "a5"] })).toThrow(
      /"a5", who is no longer tied/,
    );
    expect(run({ pool: "A", order: ["a2", "b1"] })).toThrow(
      /"b1", who is not in the pool/,
    );
    expect(
      run(
        { pool: "A", order: ["a2", "a1"] },
        { pool: "A", order: ["a1", "a2"] },
      ),
    ).toThrow(/already settled/);
  });

  it("refuses a stale tie decision once a correction dissolves the tie", () => {
    const entrants = ["a", "b", "c"];
    const decision = {
      tieResolutions: [{ pool: "A", order: ["c", "a", "b"] }],
    };
    const drawn = [playGroup("A", entrants, () => null)];
    expect(qualify(drawn, topN(2)).slots.map((s) => s.tiedWith)).toEqual([
      ["a", "b", "c"],
      ["a", "b", "c"],
    ]);
    expect(qualify(drawn, topN(2), decision).seeding).toEqual(["c", "a"]);
    // a actually beat b: a, c and b are no longer level.
    const corrected = [
      playGroup("A", entrants, (f) => (isPair(f, "a", "b") ? "a" : null)),
    ];
    expect(() => qualify(corrected, topN(2), decision)).toThrow(
      /"c", who is no longer tied/,
    );
    expect(qualify(corrected, topN(2)).seeding).toEqual(["a", "c"]);
  });

  it("leaves slots vacant when a finished pool has too few entrants", () => {
    const pools = [pool("A", ["a1", "a2", "a3"]), pool("B", ["b1"])];
    const refused = qualify(pools, topN(2));
    expect(refused.slots[3]).toEqual({
      seed: 4,
      source: at("B", 2),
      entrant: null,
      status: "vacant",
      tiedWith: [],
    });
    expect(refused).toMatchObject({ seeding: null, complete: false });
    const compacted = qualify(pools, topN(2), { insufficient: "compact" });
    expect(compacted).toMatchObject({
      seeding: ["a1", "b1", "a2"],
      complete: true,
    });
    const bracket = resolveBracket(
      generateBracket(compacted.seeding ?? [], { type: "single" }),
      [],
    );
    expect(bracket.matches[0]).toMatchObject({
      id: "W1-1",
      status: "bye",
      winner: "a1",
    });
  });

  it("moves lower seeds up when compacting and needs two entrants", () => {
    const pools = [pool("A", ["a1", "a2"]), pool("B", ["b1", "b2"])];
    const compact: QualificationOptions = { insufficient: "compact" };
    expect(
      qualify(
        pools,
        placements(at("A", 1), at("B", 3), at("A", 2), at("B", 1)),
        compact,
      ).seeding,
    ).toEqual(["a1", "a2", "b1"]);
    const lone = qualify(pools, placements(at("A", 1), at("B", 3)), compact);
    expect(lone.slots.map((s) => s.status)).toEqual(["qualified", "vacant"]);
    expect(lone).toMatchObject({ seeding: null, complete: false });
  });

  it("rejects malformed pools and options", () => {
    const a = pool("A", ["a1", "a2"]);
    const b = pool("B", ["b1", "b2"]);
    const run =
      (pools: QualificationPool[], options?: QualificationOptions) => () =>
        qualify(pools, topN(1), options);
    const ranked = (...ranks: number[]): QualificationPool => ({
      id: "A",
      complete: true,
      standings: ranks.map((rank, i) => ({
        entrant: `a${i + 1}`,
        rank,
        unresolvedTieWith: [],
      })),
    });
    const level = (...ties: string[][]): QualificationPool => ({
      id: "A",
      complete: true,
      standings: ties.map((unresolvedTieWith, i) => ({
        entrant: `a${i + 1}`,
        rank: i + 1,
        unresolvedTieWith,
      })),
    });
    expect(run([])).toThrow(/At least one pool/);
    expect(run([{ ...a, id: "" }])).toThrow(/non-empty/);
    expect(run([a, { ...b, id: "A" }])).toThrow(/Duplicate pool id "A"/);
    expect(run([a, pool("B", ["b1", "a2"])])).toThrow(
      /"a2" appears in pools "A" and "B"/,
    );
    expect(run([pool("A", ["a1", "a2", "a1"])])).toThrow(
      /"a1" appears twice in pool "A"/,
    );
    expect(run([pool("A", ["a1", " "])])).toThrow(/empty id/);
    for (const ranks of [
      [0, 1],
      [1, 3],
      [2, 1],
      [1, 1],
    ])
      expect(run([ranked(...ranks)])).toThrow(/ranked 1 to 2 in order/);
    expect(run([level(["zz"], [])])).toThrow(/inconsistent tie for "a1"/);
    expect(run([level(["a1"], [])])).toThrow(/inconsistent tie for "a1"/);
    expect(run([level(["a2"], [])])).toThrow(/inconsistent tie for "a1"/);
    expect(run([level(["a3"], [], ["a1"])])).toThrow(/inconsistent tie/);
    expect(run([level(["a2"], ["a1", "a3"], ["a2"])])).toThrow(
      /inconsistent tie/,
    );
    expect(
      run([a, b], { insufficient: "drop" } as unknown as QualificationOptions),
    ).toThrow(/Unknown insufficient qualifier mode "drop"/);
  });

  it("qualifies from Swiss and FFA standings", () => {
    const swiss = computeSwissStandings(
      ["e1", "e2", "e3", "e4"],
      [
        {
          pairings: [
            { id: "R1-1", a: "e1", b: "e3" },
            { id: "R1-2", a: "e2", b: "e4" },
          ],
          results: [
            { pairingId: "R1-1", winner: "e1" },
            { pairingId: "R1-2", winner: "e2" },
          ],
        },
        {
          pairings: [
            { id: "R2-1", a: "e1", b: "e2" },
            { id: "R2-2", a: "e3", b: "e4" },
          ],
          results: [
            { pairingId: "R2-1", winner: "e1" },
            { pairingId: "R2-2", winner: "e3" },
          ],
        },
      ],
    );
    // e2 and e3 end level on score, Buchholz and Sonneborn-Berger.
    expect(swiss.map((s) => s.unresolvedTieWith)).toEqual([
      [],
      ["e3"],
      ["e2"],
      [],
    ]);
    const swissPool = [{ id: "swiss", standings: swiss, complete: true }];
    expect(qualify(swissPool, topN(2)).slots[1]).toMatchObject({
      entrant: null,
      status: "tied",
      tiedWith: ["e2", "e3"],
    });
    expect(
      qualify(swissPool, topN(2), {
        tieResolutions: [{ pool: "swiss", order: ["e3", "e2"] }],
      }).seeding,
    ).toEqual(["e1", "e3"]);

    const ffa = computeFfaStandings(
      ["p1", "p2", "p3", "p4"],
      [
        {
          matchId: "M1",
          entrants: ["p1", "p2", "p3", "p4"],
          placements: [
            { entrant: "p4", place: 1 },
            { entrant: "p2", place: 2 },
            { entrant: "p1", place: 3 },
            { entrant: "p3", place: 3 },
          ],
        },
      ],
      { placementPoints: [10, 7, 5, 3], tieRule: "average" },
    );
    const ffaPool = [{ id: "ffa", standings: ffa, complete: true }];
    expect(qualify(ffaPool, topN(2)).seeding).toEqual(["p4", "p2"]);
    expect(qualify(ffaPool, topN(3)).slots[2]).toMatchObject({
      status: "tied",
      tiedWith: ["p1", "p3"],
    });
  });

  it("never mutates its inputs", () => {
    const build = () => ({
      pools: [
        pool("A", ["a1", "a2", "a3"], { ties: [["a2", "a3"]] }),
        pool("B", ["b1", "b2"]),
      ],
      rule: topN(2),
      options: {
        tieResolutions: [{ pool: "A", order: ["a3", "a2"] }],
      } satisfies QualificationOptions,
    });
    const frozen = deepFreeze(build());
    const fresh = build();
    const result = qualify(frozen.pools, frozen.rule, frozen.options);
    expect(result).toEqual(qualify(fresh.pools, fresh.rule, fresh.options));
    expect(result.seeding).toEqual(["a1", "b1", "a3", "b2"]);
    expect(
      expandRule(
        deepFreeze(placements(at("B", 1), at("A", 2))),
        deepFreeze(["A", "B"]),
      ),
    ).toEqual([at("B", 1), at("A", 2)]);
    const before = deepFreeze(qualify(frozen.pools, frozen.rule));
    expect(diffQualification(before, deepFreeze(result))).toEqual([
      {
        seed: 3,
        source: at("A", 2),
        before: null,
        after: "a3",
        beforeStatus: "tied",
        afterStatus: "qualified",
      },
    ]);
  });
});

describe("diffQualification", () => {
  it("lists every seed whose entrant or status changed, in seed order", () => {
    const c = pool("C", ["c1", "c2"]);
    const before = qualify(
      [
        pool("A", ["a1", "a2", "a3"], { complete: false }),
        pool("B", ["b1", "b2"], { ties: [["b1", "b2"]] }),
        c,
      ],
      topN(2),
    );
    const after = qualify(
      [
        pool("A", ["a1", "a2", "a3"], { ties: [["a2", "a3"]] }),
        pool("B", ["b1", "b2"], { ties: [["b1", "b2"]] }),
        c,
      ],
      topN(2),
      { tieResolutions: [{ pool: "B", order: ["b2", "b1"] }] },
    );
    expect(diffQualification(before, after)).toEqual([
      {
        seed: 1,
        source: at("A", 1),
        before: null,
        after: "a1",
        beforeStatus: "pending",
        afterStatus: "qualified",
      },
      {
        seed: 2,
        source: at("B", 1),
        before: null,
        after: "b2",
        beforeStatus: "tied",
        afterStatus: "qualified",
      },
      {
        seed: 4,
        source: at("A", 2),
        before: null,
        after: null,
        beforeStatus: "pending",
        afterStatus: "tied",
      },
      {
        seed: 5,
        source: at("B", 2),
        before: null,
        after: "b1",
        beforeStatus: "tied",
        afterStatus: "qualified",
      },
    ]);
    expect(diffQualification(after, after)).toEqual([]);
  });

  it("refuses to diff results of different rules", () => {
    const pools = twoGroups();
    expect(() =>
      diffQualification(qualify(pools, topN(2)), qualify(pools, topN(1))),
    ).toThrow(/different rules/);
    expect(() =>
      diffQualification(
        qualify(pools, placements(at("A", 1), at("B", 2))),
        qualify(pools, placements(at("B", 2), at("A", 1))),
      ),
    ).toThrow(/different rules/);
  });

  it("recomputes downstream seeds after a corrected group result", () => {
    const groups = assignGroups(
      Array.from({ length: 8 }, (_, i) => `s${i + 1}`),
      2,
    );
    expect(groups.map((g) => g.entrants)).toEqual([
      ["s1", "s4", "s5", "s8"],
      ["s2", "s3", "s6", "s7"],
    ]);
    const seedOf = (id: string) => Number(id.slice(1));
    const favourite = (f: Fixture) =>
      seedOf(f.home) < seedOf(f.away) ? f.home : f.away;
    const stage = (winner: (f: Fixture) => string) =>
      groups.map((g) => playGroup(g.id, g.entrants, winner));

    const before = qualify(stage(favourite), topN(2));
    expect(before.seeding).toEqual(["s1", "s2", "s4", "s3"]);
    const results: BracketResult[] = [
      { matchId: "W1-1", winner: "s1", entrants: ["s1", "s3"] },
      { matchId: "W1-2", winner: "s2", entrants: ["s2", "s4"] },
      { matchId: "W2-1", winner: "s1", entrants: ["s1", "s2"] },
    ];
    expect(
      resolveBracket(
        generateBracket(before.seeding ?? [], { type: "single" }),
        results,
      ),
    ).toMatchObject({ champion: "s1", invalidated: [] });

    // s3 actually beat s2: they swap first and second place in group B.
    const after = qualify(
      stage((f) => (isPair(f, "s2", "s3") ? "s3" : favourite(f))),
      topN(2),
    );
    expect(diffQualification(before, after)).toEqual([
      {
        seed: 2,
        source: at("B", 1),
        before: "s2",
        after: "s3",
        beforeStatus: "qualified",
        afterStatus: "qualified",
      },
      {
        seed: 4,
        source: at("B", 2),
        before: "s3",
        after: "s2",
        beforeStatus: "qualified",
        afterStatus: "qualified",
      },
    ]);
    const reseeded = resolveBracket(
      generateBracket(after.seeding ?? [], { type: "single" }),
      results,
    );
    expect(reseeded.invalidated).toEqual(["W1-1", "W1-2", "W2-1"]);
    expect(reseeded.matches.map((m) => [m.id, m.entrants, m.status])).toEqual([
      ["W1-1", ["s1", "s2"], "ready"],
      ["W1-2", ["s3", "s4"], "ready"],
      ["W2-1", [null, null], "pending"],
    ]);
  });
});

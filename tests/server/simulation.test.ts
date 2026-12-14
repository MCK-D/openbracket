import { describe, expect, it } from "vitest";
import {
  LIMITS,
  SIMULATION_FORMATS,
  createRng,
  replayDelays,
  simulateTournament,
  type SimulationConfig,
  type SimulationFormat,
} from "~/server/domain/simulation";

const run = (format: SimulationFormat, over: Partial<SimulationConfig> = {}) =>
  simulateTournament({ seed: "unit", format, entrants: 11, ...over });

describe("createRng", () => {
  it("repeats for a seed and differs between seeds", () => {
    const draw = (seed: string) => {
      const rng = createRng(seed);
      return Array.from({ length: 5 }, () => rng.next());
    };
    expect(draw("a")).toEqual(draw("a"));
    expect(draw("a")).not.toEqual(draw("b"));
    expect(draw("a").every((n) => n >= 0 && n < 1)).toBe(true);
  });

  it("shuffles without losing or repeating items and keeps ints in range", () => {
    const rng = createRng("s");
    const items = Array.from({ length: 50 }, (_, i) => i);
    expect([...rng.shuffle(items)].sort((a, b) => a - b)).toEqual(items);
    const ints = Array.from({ length: 500 }, () => rng.int(3, 5));
    expect(new Set(ints)).toEqual(new Set([3, 4, 5]));
  });
});

describe.each(SIMULATION_FORMATS)("%s", (format) => {
  it("replays exactly from the same seed and differs for another", () => {
    const first = run(format);
    expect(run(format)).toEqual(first);
    expect(run(format, { seed: "other" }).digest).not.toBe(first.digest);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("generates unique synthetic entrants with team players when asked", () => {
    const { entrants } = run(format, { teamSize: 3 });
    expect(new Set(entrants.map((e) => e.name)).size).toBe(entrants.length);
    expect(entrants.every((e) => e.players.length === 3)).toBe(true);
    const handles = entrants.flatMap((e) => e.players);
    expect(new Set(handles).size).toBe(handles.length);
    expect(run(format).entrants.every((e) => e.players.length === 0)).toBe(
      true,
    );
  });

  it("gives every step a positive simulated length and consecutive indexes", () => {
    const { steps } = run(format);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.map((s) => s.index)).toEqual(steps.map((_, i) => i));
    expect(steps.every((s) => s.durationMs > 0)).toBe(true);
  });
});

describe("elimination", () => {
  it.each(["SINGLE_ELIMINATION", "DOUBLE_ELIMINATION"] as const)(
    "%s decides a champion who won their last match, whatever the field size",
    (format) => {
      for (const entrants of [2, 3, 5, 8, 13, 33]) {
        const result = run(format, { entrants, seed: `size-${entrants}` });
        expect(result.outcome.kind).toBe("elimination");
        if (result.outcome.kind !== "elimination") continue;
        const last = result.steps.at(-1);
        expect(last?.kind === "match" && last.winner).toBe(
          result.outcome.champion,
        );
        expect(result.outcome.placements[0]).toMatchObject({
          entrant: result.outcome.champion,
          place: 1,
        });
      }
    },
  );

  it("scores every match as a valid best-of", () => {
    for (const bestOf of [1, 3, 5]) {
      const { steps } = run("SINGLE_ELIMINATION", {
        bestOf,
        seed: `b${bestOf}`,
      });
      for (const step of steps) {
        if (step.kind !== "match" || !step.score) throw new Error("no score");
        expect(Math.max(...step.score)).toBe(Math.ceil(bestOf / 2));
        expect(Math.min(...step.score)).toBeLessThan(Math.ceil(bestOf / 2));
      }
    }
  });

  it("favours stronger entrants over many seeds, without making upsets impossible", () => {
    let topSeedWins = 0;
    let upsets = 0;
    for (let i = 0; i < 80; i++) {
      const result = run("SINGLE_ELIMINATION", { entrants: 8, seed: `p${i}` });
      if (result.outcome.kind !== "elimination") continue;
      const champion = result.entrants.find(
        (e) => e.id === (result.outcome as { champion: string }).champion,
      )!;
      if (champion.seed <= 2) topSeedWins += 1;
      if (champion.seed > 4) upsets += 1;
    }
    expect(topSeedWins).toBeGreaterThan(20);
    expect(upsets).toBeGreaterThan(0);
  });
});

describe("Swiss", () => {
  it("plays the requested rounds without anyone meeting twice", () => {
    const result = run("SWISS", { entrants: 12, swissRounds: 5 });
    const meetings = result.steps.flatMap((s) =>
      s.kind === "match" ? [[...s.entrants].sort().join("|")] : [],
    );
    expect(new Set(meetings).size).toBe(meetings.length);
    expect(new Set(result.steps.map((s) => s.stage)).size).toBe(5);
    if (result.outcome.kind !== "swiss") throw new Error("wrong outcome");
    expect(result.outcome.standings).toHaveLength(12);
    expect(result.outcome.standings.map((s) => s.rank)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
  });

  it("handles an odd field with byes", () => {
    const result = run("SWISS", { entrants: 7 });
    if (result.outcome.kind !== "swiss") throw new Error("wrong outcome");
    expect(
      result.outcome.standings.reduce((n, s) => n + s.byes, 0),
    ).toBeGreaterThan(0);
  });
});

describe("FFA", () => {
  it("seats every entrant once per round and ranks everyone at every table", () => {
    const result = run("FFA", { entrants: 10, ffaMatchSize: 4, ffaRounds: 3 });
    const byRound = new Map<string, string[]>();
    for (const step of result.steps) {
      if (step.kind !== "ffa") throw new Error("wrong step");
      expect(step.placements.map((p) => p.place)).toEqual(
        step.entrants.map((_, i) => i + 1),
      );
      expect([...step.placements.map((p) => p.entrant)].sort()).toEqual(
        [...step.entrants].sort(),
      );
      byRound.set(step.stage, [
        ...(byRound.get(step.stage) ?? []),
        ...step.entrants,
      ]);
    }
    expect(byRound.size).toBe(3);
    for (const seated of byRound.values())
      expect(new Set(seated).size).toBe(10);
    // 10 entrants at 4 a table: 4 + 4 + 2, never a table of one.
    expect(
      result.steps
        .filter((s) => s.stage === "Round 1")
        .map((s) => s.entrants.length)
        .sort(),
    ).toEqual([2, 4, 4]);
  });
});

describe("validation", () => {
  it.each<[string, Partial<SimulationConfig>]>([
    ["an empty seed", { seed: "  " }],
    ["too few entrants", { entrants: 1 }],
    ["too many entrants", { entrants: LIMITS.maxEntrants + 1 }],
    ["a fractional field", { entrants: 4.5 }],
    ["an even best of", { bestOf: 2 }],
    ["a huge team", { teamSize: 99 }],
    ["more Swiss rounds than opponents", { swissRounds: 11, format: "SWISS" }],
    ["an unknown format", { format: "LADDER" as SimulationFormat }],
    ["a field smaller than one FFA table", { entrants: 3, format: "FFA" }],
  ])("refuses %s", (_, over) => {
    expect(() => run("SINGLE_ELIMINATION", over)).toThrow();
  });

  it("accepts the largest supported field", () => {
    expect(
      run("SINGLE_ELIMINATION", { entrants: LIMITS.maxEntrants }).steps,
    ).toHaveLength(LIMITS.maxEntrants - 1);
  });
});

describe("replayDelays", () => {
  const { steps } = run("SINGLE_ELIMINATION", { entrants: 4 });
  it("scales the simulated lengths by the speed", () => {
    const real = replayDelays(steps, 1);
    expect(real).toEqual(steps.map((s) => s.durationMs));
    expect(replayDelays(steps, 60)).toEqual(
      steps.map((s) => Math.round(s.durationMs / 60)),
    );
    expect(replayDelays(steps, Infinity).every((ms) => ms === 0)).toBe(true);
  });
  it.each([0, -1, Number.NaN])("refuses speed %s", (speed) => {
    expect(() => replayDelays(steps, speed)).toThrow("Speed");
  });
});

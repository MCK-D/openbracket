import { describe, expect, it } from "vitest";
import {
  buildBracketDashboard,
  buildScheduleDashboard,
  type ScheduledMatch,
} from "~/lib/dashboard";
import {
  generateBracket,
  resolveBracket,
  type MatchResult,
} from "~/server/domain/engines/elimination";

const NAMES = new Map([
  ["a", "Alpha"],
  ["b", "Bravo"],
  ["c", "Charlie"],
  ["d", "Delta"],
]);
const ids = ["a", "b", "c", "d"];

function single(results: MatchResult[] = []) {
  return resolveBracket(generateBracket(ids, { type: "single" }), results);
}
const win = (
  matchId: string,
  entrants: [string, string],
  winner: string,
): MatchResult => ({
  matchId,
  entrants,
  winner,
  score: winner === entrants[0] ? [1, 0] : [0, 1],
});

describe("buildBracketDashboard", () => {
  it("puts the opening matches in play and waits to list a match nobody has reached yet", () => {
    const view = buildBracketDashboard(single(), NAMES, new Map());
    expect(view.now.map((m) => [m.home, m.away])).toEqual([
      ["Alpha", "Delta"],
      ["Bravo", "Charlie"],
    ]);
    expect(view.next).toEqual([]);
    expect(view.results).toEqual([]);
    expect(view.rounds.map((r) => r.title)).toEqual(["Semifinals", "Final"]);
    expect(view.rounds[1]?.matches[0]).toMatchObject({
      home: "To be decided",
      away: "To be decided",
    });
  });

  it("queues the final as soon as one finalist is known and lists results newest first", () => {
    const state = single([
      win("W1-1", ["a", "d"], "a"),
      win("W1-2", ["b", "c"], "c"),
    ]);
    // Charlie's win was recorded last, so it comes first even though round and order tie.
    const view = buildBracketDashboard(
      state,
      NAMES,
      new Map([
        ["W1-1", "2026-01-01T10:00:00.000Z"],
        ["W1-2", "2026-01-01T10:05:00.000Z"],
      ]),
    );
    expect(view.results.map((m) => m.winner)).toEqual(["Charlie", "Alpha"]);
    expect(view.results[0]).toMatchObject({ score: [0, 1], home: "Bravo" });
    expect(view.now.map((m) => m.label)).toEqual(["Final"]);
    expect(view.next).toEqual([]);
  });

  it("shows a pending match once one side is decided", () => {
    const state = single([win("W1-1", ["a", "d"], "a")]);
    const view = buildBracketDashboard(state, NAMES, new Map());
    expect(view.next.map((m) => [m.label, m.home, m.away])).toEqual([
      ["Final", "Alpha", "To be decided"],
    ]);
  });

  it("names the champion once the bracket is decided", () => {
    const state = single([
      win("W1-1", ["a", "d"], "a"),
      win("W1-2", ["b", "c"], "b"),
      win("W2-1", ["a", "b"], "b"),
    ]);
    const view = buildBracketDashboard(state, NAMES, new Map());
    expect(view).toMatchObject({ complete: true, champion: "Bravo", now: [] });
  });

  it("labels double elimination by side and never lists byes", () => {
    const five = ["a", "b", "c", "d", "e"];
    const bracket = generateBracket(five, { type: "double" });
    const state = resolveBracket(bracket, []);
    const view = buildBracketDashboard(
      state,
      new Map(five.map((id) => [id, id.toUpperCase()])),
      new Map(),
    );
    const titles = view.rounds.map((r) => r.title);
    expect(titles).toContain("Winners round 1");
    expect(titles.some((t) => t.startsWith("Losers round"))).toBe(true);
    expect(titles).toContain("Grand final");
    const all = view.rounds.flatMap((r) => r.matches);
    const playable = state.matches.filter((m) =>
      ["ready", "pending", "completed"].includes(m.status),
    );
    expect(all).toHaveLength(playable.length);
  });
});

describe("buildScheduleDashboard", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour));
  const match = (
    id: string,
    round: number,
    hour: number,
    done: { home: number; away: number; hour: number } | null = null,
  ): ScheduledMatch => ({
    id,
    round,
    homeName: `${id}-home`,
    awayName: `${id}-away`,
    homeScore: done?.home ?? 0,
    awayScore: done?.away ?? 0,
    startsAt: at(hour),
    completedAt: done ? at(done.hour) : null,
  });
  const now = at(12).getTime();

  it("plays what has started without a result, queues what has not and lists results newest first", () => {
    const view = buildScheduleDashboard(
      [
        match("m1", 1, 9, { home: 2, away: 1, hour: 10 }),
        match("m2", 1, 9, { home: 0, away: 2, hour: 11 }),
        match("m3", 2, 11),
        match("m4", 2, 15),
        match("m5", 2, 13),
      ],
      now,
    );
    expect(view.now.map((m) => m.id)).toEqual(["m3"]);
    expect(view.next.map((m) => m.id)).toEqual(["m5", "m4"]);
    expect(view.results.map((m) => [m.id, m.winner])).toEqual([
      ["m2", "m2-away"],
      ["m1", "m1-home"],
    ]);
    expect(view.complete).toBe(false);
    expect(view.rounds.map((r) => r.title)).toEqual(["Round 1", "Round 2"]);
  });

  it("is complete only when matches exist and all have results, and a draw names no winner", () => {
    expect(buildScheduleDashboard([], now).complete).toBe(false);
    const view = buildScheduleDashboard(
      [match("m1", 1, 9, { home: 1, away: 1, hour: 10 })],
      now,
    );
    expect(view.complete).toBe(true);
    expect(view.results[0]?.winner).toBeNull();
  });
});

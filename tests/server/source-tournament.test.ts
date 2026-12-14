import { describe, expect, it } from "vitest";
import { mapSourceTournament } from "~/server/domain/source-tournament";
import type { SourceTournament } from "~/server/connectors/types";
import { createFixtureConnector } from "./connectors/fixture-connector";

async function snapshot(): Promise<SourceTournament> {
  return createFixtureConnector().fetchTournament("fixture-invitational");
}

describe("mapSourceTournament", () => {
  it("gives every match a stable id that includes the tournament it belongs to", async () => {
    const source = await snapshot();
    const { matches } = mapSourceTournament("fixture", source);
    expect(matches.length).toBeGreaterThan(0);
    const ids = matches.map((match) => match.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      ids.every((id) => id.startsWith("fixture:fixture-invitational:")),
    ).toBe(true);
    expect(
      mapSourceTournament("fixture", source).matches.map((m) => m.id),
    ).toEqual(ids);
  });

  it("numbers seeds from 1 without gaps, unseeded entrants last and ties in source order", async () => {
    const source = await snapshot();
    const entrants = [
      { externalId: "a", name: "A", seed: null, players: [] },
      { externalId: "b", name: "B", seed: 40, players: [] },
      { externalId: "c", name: "C", seed: 40, players: [] },
      { externalId: "d", name: "D", seed: null, players: [] },
      { externalId: "e", name: "E", seed: 2, players: [] },
    ];
    const { entrants: mapped } = mapSourceTournament("fixture", {
      ...source,
      entrants,
    });
    expect(mapped.map(({ name, seed }) => [seed, name])).toEqual([
      [1, "E"],
      [2, "B"],
      [3, "C"],
      [4, "A"],
      [5, "D"],
    ]);
  });

  it("names entrants that are not known yet and keeps only two-sided matches", async () => {
    const source = await snapshot();
    const [first] = source.matches;
    if (!first) throw new Error("fixture has no match");
    const mapped = mapSourceTournament("fixture", {
      ...source,
      matches: [
        {
          ...first,
          slots: [
            { entrantId: null, score: null, placement: null },
            { entrantId: null, score: null, placement: null },
          ],
        },
        {
          ...first,
          externalId: "free-for-all",
          slots: [
            { entrantId: null, score: null, placement: 1 },
            { entrantId: null, score: null, placement: 2 },
            { entrantId: null, score: null, placement: 3 },
          ],
        },
      ],
    });
    expect(mapped.matches).toHaveLength(1);
    expect(mapped.matches[0]).toMatchObject({
      homeName: "To be decided",
      awayName: "To be decided",
      homeScore: 0,
      awayScore: 0,
    });
  });

  it("derives the status from the matches and takes the first known phase format", async () => {
    const source = await snapshot();
    const withStates = (state: "pending" | "in_progress" | "completed") => ({
      ...source,
      matches: source.matches.map((match) => ({ ...match, state })),
    });
    expect(mapSourceTournament("f", withStates("pending")).status).toBe(
      "REGISTRATION",
    );
    expect(mapSourceTournament("f", withStates("in_progress")).status).toBe(
      "LIVE",
    );
    expect(mapSourceTournament("f", withStates("completed")).status).toBe(
      "COMPLETED",
    );
    expect(mapSourceTournament("f", { ...source, matches: [] }).status).toBe(
      "REGISTRATION",
    );
    expect(
      mapSourceTournament("f", {
        ...source,
        phases: [
          {
            externalId: "p1",
            name: "?",
            format: "UNKNOWN",
            order: 1,
            groups: [],
          },
          {
            externalId: "p2",
            name: "Pools",
            format: "ROUND_ROBIN",
            order: 2,
            groups: [],
          },
        ],
      }).format,
    ).toBe("ROUND_ROBIN");
    expect(mapSourceTournament("f", { ...source, phases: [] }).format).toBe(
      "SINGLE_ELIMINATION",
    );
  });
});

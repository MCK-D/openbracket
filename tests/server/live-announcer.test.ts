import { expect, it } from "vitest";
import { summarizeForAnnouncement } from "~/lib/live-announcer";

it("says nothing for roster edits and unknown events", () => {
  expect(summarizeForAnnouncement([])).toBeNull();
  expect(
    summarizeForAnnouncement([
      { type: "roster.changed" },
      { type: "something.new" },
    ]),
  ).toBeNull();
});

it("collapses a burst of results into one sentence instead of one per event", () => {
  expect(summarizeForAnnouncement([{ type: "match.scored" }])).toBe(
    "A match result was updated.",
  );
  expect(
    summarizeForAnnouncement(
      Array.from({ length: 5 }, () => ({ type: "match.scored" })),
    ),
  ).toBe("5 match results were updated.");
});

it("announces the most important fact of a burst and not the rest", () => {
  expect(
    summarizeForAnnouncement([
      { type: "match.scored" },
      { type: "match.scored", complete: true },
      { type: "match.scored" },
    ]),
  ).toBe("The tournament is complete.");
  expect(
    summarizeForAnnouncement([
      { type: "match.scored" },
      { type: "tournament.started" },
    ]),
  ).toBe("The tournament has started.");
});

it("does not treat a truthy non-boolean as completion", () => {
  expect(
    summarizeForAnnouncement([{ type: "match.scored", complete: "false" }]),
  ).toBe("A match result was updated.");
});

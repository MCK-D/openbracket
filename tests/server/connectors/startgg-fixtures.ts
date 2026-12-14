/**
 * SYNTHETIC start.gg payloads, NOT captured from the live API: they follow the documented field
 * names only, and every name is fictional.
 */

export const EVENT_SLUG = "tournament/example-cup/event/example-singles";

const START = 1780736400; // 2026-06-06T09:00:00Z

export const EVENT = {
  id: 900001,
  name: "Example Singles",
  numEntrants: 5,
  startAt: START,
  tournament: { name: "Example Cup" },
  videogame: { name: "Example Fighter" },
  phases: [
    { id: 1001, name: "Warm-up", bracketType: "EXHIBITION", phaseOrder: 1 },
    {
      id: 1002,
      name: "Main Bracket",
      bracketType: "DOUBLE_ELIMINATION",
      phaseOrder: 2,
    },
  ],
  phaseGroups: [
    { id: 2001, displayIdentifier: "1", phase: { id: 1001 } },
    { id: 2002, displayIdentifier: "A1", phase: { id: 1002 } },
  ],
};

export const ENTRANTS = (
  [
    ["Atlas", 1],
    ["Birch", 2],
    ["Cedar", 3],
    ["Delta", 4],
    ["Ember", null],
  ] as const
).map(([name, seed], index) => ({
  id: 3001 + index,
  name,
  initialSeedNum: seed,
  participants: [{ id: 4001 + index, gamerTag: name }],
}));

const slot = (
  entrant: number | null,
  placement: number | null,
  score: number | null,
) => ({
  entrant: entrant === null ? null : { id: entrant },
  standing:
    placement === null
      ? null
      : { placement, stats: { score: { value: score } } },
});

const selection = (
  entrant: number,
  participant: number | null,
  character: string,
) => ({
  entrant: { id: entrant },
  participant: participant === null ? null : { id: participant },
  character: { name: character },
});

const inMainBracket = { id: 2002, phase: { id: 1002 } };

export const SETS = [
  {
    id: 5001,
    round: 1,
    fullRoundText: "Winners Round 1",
    identifier: "A",
    state: 3,
    winnerId: 3001,
    startedAt: START + 600,
    completedAt: START + 1800,
    updatedAt: START + 1800,
    phaseGroup: inMainBracket,
    slots: [slot(3001, 1, 2), slot(3004, 2, 0)],
    games: [
      {
        orderNum: 1,
        winnerId: 3001,
        stage: { name: "Example Harbor" },
        selections: [
          selection(3001, 4001, "Example Knight"),
          selection(3004, 4004, "Example Ranger"),
        ],
      },
      {
        orderNum: 2,
        winnerId: 3001,
        stage: { name: "Example Quarry" },
        selections: [
          selection(3001, 4001, "Example Knight"),
          selection(3004, null, "Example Mage"),
        ],
      },
    ],
  },
  {
    id: 5002,
    round: 1,
    fullRoundText: "Winners Round 1",
    identifier: "B",
    state: 3,
    winnerId: 3003,
    startedAt: START + 600,
    completedAt: START + 2000,
    updatedAt: START + 2000,
    phaseGroup: inMainBracket,
    slots: [slot(3002, 2, 1), slot(3003, 1, 2)],
    games: null,
  },
  {
    id: 5003,
    round: 2,
    fullRoundText: "Winners Final",
    identifier: "C",
    state: 2,
    winnerId: null,
    startedAt: START + 2400,
    completedAt: null,
    updatedAt: START + 2700,
    phaseGroup: inMainBracket,
    slots: [slot(3001, null, null), slot(3003, null, null)],
    games: [{ orderNum: 1, winnerId: 3001, stage: null, selections: [] }],
  },
  {
    id: 5004,
    round: -1,
    fullRoundText: "Losers Round 1",
    identifier: "D",
    state: 3,
    winnerId: 3002,
    startedAt: START + 2400,
    completedAt: START + 3300,
    updatedAt: START + 3300,
    phaseGroup: inMainBracket,
    slots: [slot(3004, 2, 1), slot(3002, 1, 2)],
    games: [],
  },
  {
    id: 5005,
    round: -2,
    fullRoundText: "Losers Final",
    identifier: "E",
    state: 1,
    winnerId: null,
    startedAt: null,
    completedAt: null,
    updatedAt: START + 3300,
    phaseGroup: inMainBracket,
    slots: [slot(3002, null, null), slot(null, null, null)],
    games: [],
  },
];

export const STANDINGS = [
  { placement: 4, entrant: { id: 3004 } },
  { placement: 5, entrant: { id: 3005 } },
];

export const RATE_LIMITED = {
  success: false,
  message: "Rate limit exceeded - api-token",
};

export const TOO_COMPLEX = {
  success: false,
  fields: null,
  message:
    "Query complexity too high. A maximum of 1000 objects may be returned by each request. (actual: 1235)",
};

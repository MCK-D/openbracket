import { describe, expect, it } from "vitest";
import { ConnectorError } from "~/server/connectors/errors";
import { parseSourceTournament } from "~/server/connectors/schema";
import { createStartggConnector } from "~/server/connectors/startgg";
import { describeConnectorContract } from "./contract";
import {
  ENTRANTS,
  EVENT,
  EVENT_SLUG,
  RATE_LIMITED,
  SETS,
  STANDINGS,
  TOO_COMPLEX,
} from "./startgg-fixtures";

const TOKEN = "sg-test-token-7f3a9c";
const NOW = Date.UTC(2026, 11, 14, 12);

type Call = {
  url: string;
  method: string | undefined;
  headers: Headers;
  operation: string;
  query: string;
  variables: { slug: string; page?: number; perPage?: number };
};

type FakeOptions = {
  sets?: unknown[];
  /** Replaces the upstream answer to a call; undefined lets the fixture answer. */
  respond?: (call: Call) => Response | Promise<Response> | undefined;
};

function page(nodes: readonly unknown[], call: Call, totalPages?: number) {
  const size = call.variables.perPage ?? 1;
  const from = ((call.variables.page ?? 1) - 1) * size;
  return {
    pageInfo: { totalPages: totalPages ?? Math.ceil(nodes.length / size) },
    nodes: nodes.slice(from, from + size),
  };
}

/** Serves the synthetic event for EVENT_SLUG and a null event for any other slug. */
function fakeStartgg(options: FakeOptions = {}) {
  const calls: Call[] = [];
  async function fakeFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const body = JSON.parse(String(init?.body)) as {
      query: string;
      variables: Call["variables"];
    };
    const call: Call = {
      url: String(input),
      method: init?.method,
      headers: new Headers(init?.headers),
      operation: /^query (\w+)/.exec(body.query)?.[1] ?? "",
      query: body.query,
      variables: body.variables,
    };
    calls.push(call);
    const override = await options.respond?.(call);
    if (override) return override;
    if (call.variables.slug !== EVENT_SLUG)
      return Response.json({ data: { event: null } });
    const event = {
      StartggEvent: EVENT,
      StartggEntrants: { id: EVENT.id, entrants: page(ENTRANTS, call) },
      StartggSets: { id: EVENT.id, sets: page(options.sets ?? SETS, call) },
      StartggStandings: { id: EVENT.id, standings: page(STANDINGS, call) },
    }[call.operation];
    return Response.json({
      data: { event },
      extensions: { queryComplexity: 120 },
    });
  }
  return { fetch: fakeFetch, calls };
}

function connect(options: FakeOptions & { perPage?: number } = {}) {
  const fake = fakeStartgg(options);
  const connector = createStartggConnector({
    token: TOKEN,
    fetch: fake.fetch,
    now: () => NOW,
    perPage: options.perPage ?? 2,
  });
  return { connector, calls: fake.calls };
}

async function failureOf(attempt: Promise<unknown>) {
  const error = await attempt.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ConnectorError);
  const failure = error as ConnectorError;
  expect(failure.message).not.toContain(TOKEN);
  expect(JSON.stringify(failure)).not.toContain(TOKEN);
  expect(failure.message).not.toContain("upstream-secret");
  return failure;
}

describeConnectorContract("start.gg", () => ({
  connector: connect().connector,
  knownExternalId: EVENT_SLUG,
  unknownExternalId: "tournament/example-cup/event/missing-event",
  resolvable: `https://www.start.gg/${EVENT_SLUG}/overview`,
  unresolvable: `https://start.gg.evil.example/${EVENT_SLUG}`,
}));

describe("start.gg resolve", () => {
  const { connector } = connect();
  it.each([
    [`https://www.start.gg/${EVENT_SLUG}`, EVENT_SLUG],
    [`https://start.gg/${EVENT_SLUG}`, EVENT_SLUG],
    [
      `  https://www.start.gg/${EVENT_SLUG}/brackets/1/2?tab=x#top `,
      EVENT_SLUG,
    ],
    [`https://www.start.gg/${EVENT_SLUG}/`, EVENT_SLUG],
    [EVENT_SLUG, EVENT_SLUG],
    [`${EVENT_SLUG}/`, EVENT_SLUG],
    [
      "https://www.start.gg/tournament/cup_2026/event/top-8",
      "tournament/cup_2026/event/top-8",
    ],
  ])("accepts %j", (input, expected) => {
    expect(connector.resolve(input)).toBe(expected);
  });

  it.each([
    `http://www.start.gg/${EVENT_SLUG}`,
    `https://start.gg.evil.example/${EVENT_SLUG}`,
    `https://evil.example/${EVENT_SLUG}`,
    `https://api.start.gg/${EVENT_SLUG}`,
    `https://user@www.start.gg/${EVENT_SLUG}`,
    `https://user:pass@start.gg/${EVENT_SLUG}`,
    `https://www.start.gg:8443/${EVENT_SLUG}`,
    `javascript:alert(1)//www.start.gg/${EVENT_SLUG}`,
    "https://www.start.gg/tournament/example-cup",
    "https://www.start.gg/tournament/example-cup/events",
    "https://www.start.gg/tournament/Example-Cup/event/example-singles",
    "https://www.start.gg/tournament/example%2Dcup/event/example-singles",
    "https://www.start.gg/tournament/../event/example-singles",
    "tournament/example-cup/event/example-singles/overview",
    "example-cup",
    "",
  ])("rejects %j", (input) => {
    expect(connector.resolve(input)).toBeNull();
  });
});

describe("start.gg fetchTournament", () => {
  it("reads every page and normalizes the event", async () => {
    const { connector, calls } = connect();
    const snapshot = await connector.fetchTournament(EVENT_SLUG);

    expect(calls.map((call) => call.operation)).toEqual([
      "StartggEvent",
      "StartggEntrants",
      "StartggSets",
      "StartggSets",
      "StartggSets",
      "StartggStandings",
    ]);
    expect(
      calls
        .filter((call) => call.operation === "StartggSets")
        .map((call) => [call.variables.page, call.variables.perPage]),
    ).toEqual([
      [1, 2],
      [2, 2],
      [3, 2],
    ]);
    for (const call of calls) {
      expect(call.url).toBe("https://api.start.gg/gql/alpha");
      expect(call.method).toBe("POST");
      expect(call.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
      expect(call.headers.get("content-type")).toBe("application/json");
      expect(call.variables.slug).toBe(EVENT_SLUG);
      for (const field of [
        /contactInfo/i,
        /email/i,
        /connectedAccounts/i,
        /\buser\b/i,
        /phone/i,
      ])
        expect(call.query).not.toMatch(field);
    }

    expect(parseSourceTournament(connector, snapshot)).toStrictEqual(snapshot);
    expect(snapshot).toMatchObject({
      externalId: EVENT_SLUG,
      name: "Example Cup - Example Singles",
      sourceUrl: `https://www.start.gg/${EVENT_SLUG}`,
      game: "Example Fighter",
      startsAt: "2026-06-06T09:00:00.000Z",
      capabilities: [
        "phases",
        "entrants",
        "seeds",
        "matches",
        "games",
        "characters",
        "maps",
        "standings",
      ],
      phases: [
        {
          externalId: "1001",
          format: "UNKNOWN",
          order: 1,
          groups: [{ externalId: "2001", name: "1" }],
        },
        {
          externalId: "1002",
          format: "DOUBLE_ELIMINATION",
          order: 2,
          groups: [{ externalId: "2002", name: "A1" }],
        },
      ],
      standings: [
        { phaseId: "1002", groupId: null, entrantId: "3004", placement: 4 },
        { phaseId: "1002", groupId: null, entrantId: "3005", placement: 5 },
      ],
    });
    expect(snapshot.entrants[0]).toStrictEqual({
      externalId: "3001",
      name: "Atlas",
      seed: 1,
      players: [{ externalId: "4001", name: "Atlas" }],
    });
    expect(snapshot.entrants[4]?.seed).toBeNull();
    expect(
      snapshot.matches.map((match) => [
        match.externalId,
        match.round,
        match.state,
      ]),
    ).toEqual([
      ["5001", 1, "completed"],
      ["5002", 1, "completed"],
      ["5003", 2, "in_progress"],
      ["5004", -1, "completed"],
      ["5005", -2, "pending"],
    ]);
    expect(snapshot.matches[0]).toMatchObject({
      phaseId: "1002",
      groupId: "2002",
      label: "Winners Round 1",
      winnerId: "3001",
      slots: [
        { entrantId: "3001", score: 2, placement: 1 },
        { entrantId: "3004", score: 0, placement: 2 },
      ],
      startsAt: "2026-06-06T09:10:00.000Z",
      completedAt: "2026-06-06T09:30:00.000Z",
      games: [
        {
          number: 1,
          winnerId: "3001",
          map: "Example Harbor",
          selections: [
            {
              entrantId: "3001",
              playerId: "4001",
              character: "Example Knight",
            },
            {
              entrantId: "3004",
              playerId: "4004",
              character: "Example Ranger",
            },
          ],
          stats: [],
        },
        {
          number: 2,
          map: "Example Quarry",
          selections: [
            {
              entrantId: "3001",
              playerId: "4001",
              character: "Example Knight",
            },
            { entrantId: "3004", playerId: null, character: "Example Mage" },
          ],
        },
      ],
    });
    expect(snapshot.matches[4]?.slots).toEqual([
      { entrantId: "3002", score: null, placement: null },
      { entrantId: null, score: null, placement: null },
    ]);
  });

  it("changes a match version when its score changes, and only that one", async () => {
    const before = await connect().connector.fetchTournament(EVENT_SLUG);
    const sets = structuredClone(SETS);
    const standing = sets[1]?.slots[0]?.standing;
    if (!standing) throw new Error("The fixture set has no standing.");
    standing.stats.score.value = 0;
    const after = await connect({ sets }).connector.fetchTournament(EVENT_SLUG);
    expect(after.matches.map((match) => match.version)).toEqual(
      before.matches.map((match, index) =>
        index === 1 ? expect.not.stringMatching(match.version) : match.version,
      ),
    );
  });

  it.each<[string, () => Response | Promise<Response>, string, number | null]>([
    [
      "a network failure",
      () => Promise.reject(new TypeError("fetch failed")),
      "unavailable",
      null,
    ],
    [
      "HTTP 401",
      () => new Response("upstream-secret", { status: 401 }),
      "unauthorized",
      null,
    ],
    [
      "HTTP 403",
      () => Response.json({ message: "upstream-secret" }, { status: 403 }),
      "unauthorized",
      null,
    ],
    [
      "HTTP 404",
      () => new Response("upstream-secret", { status: 404 }),
      "not_found",
      null,
    ],
    [
      "HTTP 429 with Retry-After",
      () =>
        Response.json(RATE_LIMITED, {
          status: 429,
          headers: { "Retry-After": "30" },
        }),
      "rate_limited",
      30_000,
    ],
    [
      "HTTP 429 without Retry-After",
      () => new Response("upstream-secret", { status: 429 }),
      "rate_limited",
      null,
    ],
    [
      "a rate-limit body with HTTP 200",
      () => Response.json(RATE_LIMITED),
      "rate_limited",
      null,
    ],
    [
      "a rate-limit body with HTTP 400",
      () => Response.json(RATE_LIMITED, { status: 400 }),
      "rate_limited",
      null,
    ],
    [
      "a complexity refusal outside pagination",
      () => Response.json(TOO_COMPLEX),
      "malformed",
      null,
    ],
    [
      "HTTP 500",
      () => new Response("upstream-secret", { status: 500 }),
      "unavailable",
      null,
    ],
    [
      "HTTP 503 with Retry-After",
      () =>
        new Response("upstream-secret", {
          status: 503,
          headers: { "Retry-After": "5" },
        }),
      "unavailable",
      5_000,
    ],
    [
      "a body that is not JSON",
      () => new Response("<html>upstream-secret</html>"),
      "malformed",
      null,
    ],
    [
      "a GraphQL errors array",
      () =>
        Response.json({
          data: { event: null },
          errors: [{ message: "upstream-secret" }],
        }),
      "malformed",
      null,
    ],
    [
      "a null event",
      () => Response.json({ data: { event: null } }),
      "not_found",
      null,
    ],
    [
      "a response without data",
      () => Response.json({ data: null }),
      "malformed",
      null,
    ],
    [
      "an event in an unexpected shape",
      () =>
        Response.json({
          data: { event: { id: 1, name: { x: "upstream-secret" } } },
        }),
      "malformed",
      null,
    ],
  ])("maps %s to %s", async (_, respond, kind, retryAfterMs) => {
    const { connector } = connect({ respond });
    const error = await failureOf(connector.fetchTournament(EVENT_SLUG));
    expect(error).toMatchObject({
      kind,
      retryAfterMs,
      transient: kind === "rate_limited" || kind === "unavailable",
    });
  });

  it("refuses an id that is not a canonical event slug without a request", async () => {
    const { connector, calls } = connect();
    for (const id of [
      "example-cup",
      `${EVENT_SLUG}/overview`,
      "tournament/example-cup/event/x\nquery",
      "https://www.start.gg/tournament/example-cup/event/example-singles",
    ])
      expect((await failureOf(connector.fetchTournament(id))).kind).toBe(
        "not_found",
      );
    expect(calls).toHaveLength(0);
  });

  it("refuses to run without a token", async () => {
    const fake = fakeStartgg();
    const connector = createStartggConnector({ token: " ", fetch: fake.fetch });
    expect((await failureOf(connector.fetchTournament(EVENT_SLUG))).kind).toBe(
      "unauthorized",
    );
    expect(fake.calls).toHaveLength(0);
  });

  it("halves perPage once and retries the page refused as too complex", async () => {
    let refused = false;
    const { connector, calls } = connect({
      perPage: 4,
      respond: (call) => {
        if (call.operation !== "StartggSets" || refused) return undefined;
        refused = true;
        return Response.json(TOO_COMPLEX);
      },
    });
    const snapshot = await connector.fetchTournament(EVENT_SLUG);
    expect(snapshot.matches).toHaveLength(SETS.length);
    expect(
      calls
        .filter((call) => call.operation === "StartggSets")
        .map((call) => [call.variables.page, call.variables.perPage]),
    ).toEqual([
      [1, 4],
      [1, 2],
      [2, 2],
      [3, 2],
    ]);
  });

  it("continues after the pages already read when a later page is too complex", async () => {
    const { connector, calls } = connect({
      perPage: 4,
      respond: (call) =>
        call.operation === "StartggSets" &&
        call.variables.perPage === 4 &&
        call.variables.page === 2
          ? Response.json(TOO_COMPLEX)
          : undefined,
    });
    const snapshot = await connector.fetchTournament(EVENT_SLUG);
    expect(snapshot.matches.map((match) => match.externalId)).toEqual(
      SETS.map((set) => String(set.id)),
    );
    expect(
      calls
        .filter((call) => call.operation === "StartggSets")
        .map((call) => [call.variables.page, call.variables.perPage]),
    ).toEqual([
      [1, 4],
      [2, 4],
      [3, 2],
    ]);
  });

  it("fails as malformed when the page stays too complex after halving", async () => {
    const { connector, calls } = connect({
      perPage: 4,
      respond: (call) =>
        call.operation === "StartggSets"
          ? Response.json(TOO_COMPLEX)
          : undefined,
    });
    const error = await failureOf(connector.fetchTournament(EVENT_SLUG));
    expect(error.kind).toBe("malformed");
    expect(error.message).toMatch(/perPage is too large/);
    expect(
      calls.filter((call) => call.operation === "StartggSets"),
    ).toHaveLength(2);
  });

  it("stops at the page cap instead of reading an oversized event", async () => {
    const { connector, calls } = connect({
      respond: (call) =>
        call.operation === "StartggSets"
          ? Response.json({
              data: { event: { id: EVENT.id, sets: page(SETS, call, 51) } },
            })
          : undefined,
    });
    const error = await failureOf(connector.fetchTournament(EVENT_SLUG));
    expect(error.kind).toBe("malformed");
    expect(
      calls.filter((call) => call.operation === "StartggSets"),
    ).toHaveLength(1);
  });

  it("rejects a request aborted in flight as aborted", async () => {
    const controller = new AbortController();
    const { connector, calls } = connect({
      respond: (call) => {
        if (call.operation !== "StartggSets") return undefined;
        controller.abort();
        return Promise.reject(new DOMException("Aborted", "AbortError"));
      },
    });
    const error = await failureOf(
      connector.fetchTournament(EVENT_SLUG, controller.signal),
    );
    expect(error.kind).toBe("aborted");
    expect(calls.at(-1)?.operation).toBe("StartggSets");
  });

  it.each<[string, (sets: typeof SETS) => void]>([
    [
      "a winner who is not in the set",
      (sets) => {
        const set = sets[0];
        if (set) set.winnerId = 3005;
      },
    ],
    [
      "a timestamp in milliseconds",
      (sets) => {
        const set = sets[0];
        if (set) set.startedAt = 1780737000000;
      },
    ],
    [
      "a timestamp before 2000",
      (sets) => {
        const set = sets[0];
        if (set) set.completedAt = 0;
      },
    ],
  ])("rejects %s as malformed", async (_, corrupt) => {
    const sets = structuredClone(SETS);
    corrupt(sets);
    const error = await failureOf(
      connect({ sets }).connector.fetchTournament(EVENT_SLUG),
    );
    expect(error.kind).toBe("malformed");
  });
});

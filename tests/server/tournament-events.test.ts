import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  findUser: vi.fn(),
  transaction: vi.fn(),
  updateMany: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
  eventCreate: vi.fn(),
  eventDeleteMany: vi.fn(),
}));
vi.mock("~/server/auth", () => ({ auth: mocks.auth }));
vi.mock("~/server/db", () => ({
  db: {
    tournament: {
      findFirst: mocks.findFirst,
      findUnique: mocks.findUnique,
    },
    tournamentEvent: { findMany: mocks.findMany },
  },
}));
vi.mock("~/server/domain/auth-rate-limit", () => ({
  allowAuthenticationAttempt: vi.fn(),
}));
import { GET } from "~/app/api/v1/tournaments/[id]/events/route";
import { appRouter } from "~/server/api/root";
import type { createTRPCContext } from "~/server/api/trpc";
import {
  createEventStream,
  type EventSource,
} from "~/server/domain/event-stream";
import {
  appendTournamentEvent,
  canReplayFrom,
  EVENT_RETENTION,
  type TournamentEventRecord,
} from "~/server/domain/tournament-events";

const record = (seq: number, type = "match.scored"): TournamentEventRecord => ({
  seq,
  type,
  payload: { v: 1, matchId: `W1-${seq}` },
  createdAt: new Date("2027-01-20T18:00:00Z"),
});

async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
}

/** Parsed `id`/`event`/`data` frames; comments and `retry` lines are ignored. */
function frames(text: string) {
  return text
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.includes("event:"))
    .map((block) => {
      const field = (name: string) =>
        block.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1];
      return {
        id: field("id") === undefined ? undefined : Number(field("id")),
        event: field("event")!,
        data: JSON.parse(field("data")!) as Record<string, unknown>,
      };
    });
}

/** A log that grows between polls, driven by a fake clock so the stream never waits for real time. */
function fakeSource(revision: number | null, log: TournamentEventRecord[]) {
  const source: EventSource = {
    revision: () => Promise.resolve(revision),
    after: (after, limit) =>
      Promise.resolve(log.filter((e) => e.seq > after).slice(0, limit)),
  };
  let clock = 0;
  return {
    source,
    now: () => clock,
    sleep: (ms: number) => {
      clock += ms;
      return Promise.resolve();
    },
  };
}

beforeEach(() => vi.resetAllMocks());

describe("canReplayFrom", () => {
  it("replays inside the retention window and refuses outside it or ahead of the tournament", () => {
    expect(canReplayFrom(1000, 1000)).toBe(true);
    expect(canReplayFrom(1000 - EVENT_RETENTION, 1000)).toBe(true);
    expect(canReplayFrom(1000 - EVENT_RETENTION - 1, 1000)).toBe(false);
    expect(canReplayFrom(1001, 1000)).toBe(false);
  });
});

describe("createEventStream", () => {
  it("tells a first visit the current revision without replaying history", async () => {
    const fake = fakeSource(7, [record(5), record(6), record(7)]);
    const text = await drain(
      createEventStream({ ...fake, after: null, maxMs: 4_000 }),
    );
    expect(frames(text)).toEqual([
      { id: 7, event: "ready", data: { revision: 7 } },
    ]);
  });

  it("replays exactly the missed events in order, each with its seq as the SSE id", async () => {
    const fake = fakeSource(8, [record(5), record(6), record(7), record(8)]);
    const text = await drain(
      createEventStream({ ...fake, after: 6, maxMs: 4_000 }),
    );
    expect(frames(text).map(({ id, event }) => [id, event])).toEqual([
      [7, "match.scored"],
      [8, "match.scored"],
    ]);
    expect(frames(text)[0]?.data).toMatchObject({
      seq: 7,
      type: "match.scored",
      matchId: "W1-7",
      v: 1,
    });
  });

  it("never sends an event twice while it keeps polling, and picks up events that arrive later", async () => {
    const log = [record(2)];
    const fake = fakeSource(2, log);
    const polls: number[] = [];
    const source: EventSource = {
      revision: fake.source.revision,
      after: (after, limit) => {
        polls.push(after);
        if (polls.length === 2) log.push(record(3));
        return fake.source.after(after, limit);
      },
    };
    const text = await drain(
      createEventStream({ ...fake, source, after: 1, maxMs: 10_000 }),
    );
    expect(frames(text).map(({ id }) => id)).toEqual([2, 3]);
    // The cursor moves to the last event delivered, so nothing is asked for twice.
    expect(polls.slice(0, 3)).toEqual([1, 2, 3]);
  });

  it("asks a client that is too far behind, or ahead, to reload", async () => {
    const behind = await drain(
      createEventStream({
        ...fakeSource(900, [record(900)]),
        after: 100,
        maxMs: 1_000,
      }),
    );
    expect(frames(behind)).toEqual([
      { id: 900, event: "reset", data: { revision: 900 } },
    ]);
    const ahead = await drain(
      createEventStream({ ...fakeSource(5, []), after: 99, maxMs: 1_000 }),
    );
    expect(frames(ahead)[0]).toMatchObject({ event: "reset" });
  });

  it("ends by itself after its time budget and keeps idle connections alive", async () => {
    const text = await drain(
      createEventStream({
        ...fakeSource(1, []),
        after: 1,
        maxMs: 25_000,
        heartbeatMs: 10_000,
        pollMs: 2_000,
      }),
    );
    expect(text.startsWith("retry: 3000")).toBe(true);
    expect(text.match(/: keep-alive/g)?.length).toBe(2);
  });

  it("drains a full batch before sleeping", async () => {
    const log = Array.from({ length: 150 }, (_, i) => record(i + 1));
    const fake = fakeSource(150, log);
    const sleep = vi.fn(fake.sleep);
    const text = await drain(
      createEventStream({ ...fake, sleep, after: 0, maxMs: 1 }),
    );
    expect(frames(text)).toHaveLength(150);
  });

  it("reports a vanished tournament and a failing database without leaking the error", async () => {
    const gone = await drain(
      createEventStream({ ...fakeSource(null, []), after: null }),
    );
    expect(frames(gone)).toEqual([
      { id: undefined, event: "closed", data: { reason: "not_found" } },
    ]);
    const failing = await drain(
      createEventStream({
        ...fakeSource(1, []),
        source: {
          revision: () => Promise.reject(new Error("postgres://secret")),
          after: () => Promise.resolve([]),
        },
        after: 1,
      }),
    );
    expect(failing).toContain('"reason":"unavailable"');
    expect(failing).not.toContain("secret");
  });

  it("stops promptly when the client disconnects", async () => {
    const controller = new AbortController();
    const fake = fakeSource(1, []);
    const text = await drain(
      createEventStream({
        ...fake,
        after: 1,
        signal: controller.signal,
        sleep: () => {
          controller.abort();
          return Promise.resolve();
        },
      }),
    );
    expect(frames(text)).toEqual([]);
  });
});

describe("appendTournamentEvent", () => {
  it("stores the event at the given revision and prunes only what fell out of the window", async () => {
    await appendTournamentEvent(
      {
        tournamentEvent: {
          create: mocks.eventCreate,
          deleteMany: mocks.eventDeleteMany,
        },
      } as never,
      "t1",
      900,
      "match.scored",
      { matchId: "W1-0" },
    );
    expect(mocks.eventCreate).toHaveBeenCalledWith({
      data: {
        tournamentId: "t1",
        seq: 900,
        type: "match.scored",
        payload: { v: 1, matchId: "W1-0" },
      },
    });
    expect(mocks.eventDeleteMany).toHaveBeenCalledWith({
      where: { tournamentId: "t1", seq: { lte: 900 - EVENT_RETENTION } },
    });
  });
});

describe("GET /api/v1/tournaments/:id/events", () => {
  const call = (url: string, headers: Record<string, string> = {}) =>
    GET(new Request(url, { headers }), {
      params: Promise.resolve({ id: "t1" }),
    });

  it("serves public managed tournaments as an event stream and resumes from the browser's Last-Event-ID over ?after=", async () => {
    mocks.auth.mockResolvedValue(null);
    mocks.findFirst.mockResolvedValue({ id: "t1" });
    mocks.findUnique.mockResolvedValue({ revision: 3 });
    mocks.findMany.mockResolvedValue([record(3)]);
    const response = await call(
      "https://x.test/api/v1/tournaments/t1/events?after=0",
      { "last-event-id": "2" },
    );
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: {
        id: "t1",
        entryMode: { not: null },
        visibility: "PUBLIC",
      },
      select: { id: true },
    });
    const reader = response.body!.getReader();
    await reader.read(); // retry line
    await reader.read(); // first event
    await reader.cancel();
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tournamentId: "t1", seq: { gt: 2 } },
      }),
    );
  });

  it("ignores a malformed cursor instead of trusting it", async () => {
    mocks.auth.mockResolvedValue(null);
    mocks.findFirst.mockResolvedValue({ id: "t1" });
    mocks.findUnique.mockResolvedValue({ revision: 3 });
    mocks.findMany.mockResolvedValue([]);
    const response = await call(
      "https://x.test/api/v1/tournaments/t1/events?after=-1;drop",
    );
    const reader = response.body!.getReader();
    await reader.read();
    const first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(first).toContain("event: ready");
  });

  it("hides invite-only tournaments from everyone but administrators", async () => {
    mocks.auth.mockResolvedValue({ user: { id: "u", role: "SPECTATOR" } });
    mocks.findFirst.mockResolvedValue(null);
    expect((await call("https://x.test/e")).status).toBe(404);
    expect(mocks.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      visibility: "PUBLIC",
    });

    mocks.auth.mockResolvedValue({ user: { id: "a", role: "ADMIN" } });
    mocks.findFirst.mockResolvedValue({ id: "t1" });
    mocks.findUnique.mockResolvedValue({ revision: 1 });
    mocks.findMany.mockResolvedValue([]);
    const response = await call("https://x.test/e");
    expect(response.status).toBe(200);
    expect(mocks.findFirst.mock.calls[1]?.[0].where).not.toHaveProperty(
      "visibility",
    );
    await response.body!.cancel();
  });

  it("returns a safe 503 when the database is down", async () => {
    mocks.auth.mockResolvedValue(null);
    mocks.findFirst.mockRejectedValue(new Error("postgres://secret"));
    const response = await call("https://x.test/e");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  });
});

describe("tournament.manage publishes its event in the same transaction", () => {
  type Context = Awaited<ReturnType<typeof createTRPCContext>>;
  const caller = () =>
    appRouter.createCaller({
      db: {
        user: { findUnique: mocks.findUser },
        $transaction: mocks.transaction,
      } as unknown as Context["db"],
      session: { user: { id: "admin", role: "ADMIN" }, expires: "2099-01-01" },
      headers: new Headers(),
    });
  const live = {
    id: "t1",
    status: "REGISTRATION",
    entryMode: "SOLO",
    capacity: 8,
    rosterMin: 1,
    rosterMax: 8,
    entrants: [
      { id: "a", name: "A", seed: 1, players: [] },
      { id: "b", name: "B", seed: 2, players: [] },
    ],
    matches: [],
  };

  beforeEach(() => {
    mocks.findUser.mockResolvedValue({ role: "ADMIN" });
    mocks.findUniqueOrThrow.mockResolvedValue(live);
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        tournament: {
          updateMany: mocks.updateMany,
          findUniqueOrThrow: mocks.findUniqueOrThrow,
          update: mocks.update,
        },
        auditLog: { create: mocks.audit },
        tournamentEvent: {
          create: mocks.eventCreate,
          deleteMany: mocks.eventDeleteMany,
        },
      }),
    );
  });

  it("numbers the event with the revision the edit took", async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });
    await caller().tournament.manage({
      tournamentId: "t1",
      revision: 41,
      action: { type: "start" },
    });
    expect(mocks.eventCreate).toHaveBeenCalledWith({
      data: {
        tournamentId: "t1",
        seq: 42,
        type: "tournament.started",
        payload: { v: 1 },
      },
    });
  });

  it("publishes nothing when a stale edit is refused", async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      caller().tournament.manage({
        tournamentId: "t1",
        revision: 1,
        action: { type: "start" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(mocks.eventCreate).not.toHaveBeenCalled();
  });

  it("fails the whole edit when its event cannot be stored", async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.eventCreate.mockRejectedValue(new Error("duplicate seq"));
    await expect(
      caller().tournament.manage({
        tournamentId: "t1",
        revision: 41,
        action: { type: "start" },
      }),
    ).rejects.toThrow();
  });
});

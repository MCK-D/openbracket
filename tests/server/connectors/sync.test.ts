import { describe, expect, it } from "vitest";
import { ConnectorError } from "~/server/connectors/errors";
import { parseSourceTournament } from "~/server/connectors/schema";
import {
  DEFAULT_SYNC_OPTIONS,
  contentHash,
  createMemorySyncStore,
  describeFreshness,
  nextDelayMs,
  syncSource,
  type SyncOptions,
} from "~/server/connectors/sync";
import type {
  SourceTournament,
  TournamentConnector,
} from "~/server/connectors/types";
import { createFixtureConnector } from "./fixture-connector";

const ID = "fixture-invitational";
const START = Date.parse("2026-01-01T00:00:00.000Z");

function setup(
  failures: readonly ConnectorError[] = [],
  fetch?: TournamentConnector["fetchTournament"],
) {
  let clock = START;
  let calls = 0;
  const fixture = createFixtureConnector({ failures });
  const connector: TournamentConnector = {
    ...fixture,
    fetchTournament(externalId, signal) {
      calls += 1;
      return (fetch ?? fixture.fetchTournament)(externalId, signal);
    },
  };
  const store = createMemorySyncStore();
  const options: SyncOptions = { now: () => clock, random: () => 0.5 };
  return {
    connector,
    store,
    options,
    calls: () => calls,
    now: () => clock,
    advance(ms: number) {
      clock += ms;
    },
    sync: (signal?: AbortSignal) =>
      syncSource(connector, ID, store, options, signal),
  };
}

const rateLimited = (retryAfterMs: number | null) =>
  new ConnectorError("rate_limited", "The source is rate limiting requests.", {
    retryAfterMs,
  });

describe("nextDelayMs", () => {
  it("doubles from the base and stops at the cap", () => {
    const delays = Array.from({ length: 12 }, (_, index) =>
      nextDelayMs(index + 1, null, DEFAULT_SYNC_OPTIONS, 0.5),
    );
    expect(delays).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000, 3_600_000,
      3_600_000, 3_600_000, 3_600_000, 3_600_000,
    ]);
  });

  it("keeps the jitter within 20% of the exponential delay and under the cap", () => {
    for (const random of [0, 0.1, 0.5, 0.9, 0.999_999]) {
      const delay = nextDelayMs(3, null, DEFAULT_SYNC_OPTIONS, random);
      expect(delay).toBeGreaterThanOrEqual(96_000);
      expect(delay).toBeLessThanOrEqual(144_000);
      const capped = nextDelayMs(12, null, DEFAULT_SYNC_OPTIONS, random);
      expect(capped).toBeGreaterThanOrEqual(2_880_000);
      expect(capped).toBeLessThanOrEqual(3_600_000);
    }
    expect(nextDelayMs(3, null, DEFAULT_SYNC_OPTIONS, 0)).toBe(96_000);
  });

  it("never shortens Retry-After but caps a hostile one", () => {
    expect(nextDelayMs(1, 90_000, DEFAULT_SYNC_OPTIONS, 0)).toBe(90_000);
    expect(nextDelayMs(1, 1_000, DEFAULT_SYNC_OPTIONS, 0.5)).toBe(30_000);
    expect(nextDelayMs(1, 30 * 86_400_000, DEFAULT_SYNC_OPTIONS, 0)).toBe(
      3_600_000,
    );
  });
});

describe("describeFreshness", () => {
  const at = (ms: number) => new Date(START + ms).toISOString();
  it.each([
    [
      { fetchedAt: null, nextAttemptAt: null, lastErrorKind: null },
      "never",
      null,
      null,
    ],
    [
      { fetchedAt: at(-60_000), nextAttemptAt: null, lastErrorKind: null },
      "fresh",
      60_000,
      null,
    ],
    [
      { fetchedAt: at(-16 * 60_000), nextAttemptAt: null, lastErrorKind: null },
      "stale",
      960_000,
      null,
    ],
    [
      {
        fetchedAt: at(-60_000),
        nextAttemptAt: at(90_000),
        lastErrorKind: "rate_limited" as const,
      },
      "stale",
      60_000,
      at(90_000),
    ],
    [
      { fetchedAt: at(-60_000), nextAttemptAt: at(-1), lastErrorKind: null },
      "fresh",
      60_000,
      null,
    ],
    [
      {
        fetchedAt: null,
        nextAttemptAt: at(5_000),
        lastErrorKind: "unavailable" as const,
      },
      "never",
      null,
      at(5_000),
    ],
  ])("%o is %s", (record, state, ageMs, retryAt) => {
    expect(describeFreshness(record, START)).toEqual({
      state,
      fetchedAt: record.fetchedAt,
      ageMs,
      retryAt,
      lastErrorKind: record.lastErrorKind,
    });
  });

  it("honours a custom stale threshold", () => {
    const record = {
      fetchedAt: new Date(START - 120_000).toISOString(),
      nextAttemptAt: null,
      lastErrorKind: null,
    };
    expect(describeFreshness(record, START, 60_000).state).toBe("stale");
  });
});

describe("contentHash", () => {
  it("ignores key order and sees content changes", async () => {
    const snapshot = await createFixtureConnector().fetchTournament(ID);
    const reordered = Object.fromEntries(
      Object.entries(snapshot).reverse(),
    ) as SourceTournament;
    expect(contentHash(reordered)).toBe(contentHash(snapshot));
    expect(contentHash({ ...snapshot, name: "Renamed" })).not.toBe(
      contentHash(snapshot),
    );
  });
});

describe("syncSource", () => {
  it("caches a first fetch, then reports a repeated one as unchanged", async () => {
    const t = setup();
    const first = await t.sync();
    expect(first.status).toBe("updated");
    expect(first.record?.snapshot?.externalId).toBe(ID);
    expect(first.record?.fetchedAt).toBe(new Date(START).toISOString());

    t.advance(30_000);
    const second = await t.sync();
    expect(second.status).toBe("unchanged");
    expect(second.record?.fetchedAt).toBe(
      new Date(START + 30_000).toISOString(),
    );
    expect(second.record?.contentHash).toBe(first.record?.contentHash);
    expect(await t.store.get("fixture", ID)).toEqual(second.record);
  });

  it("defers inside the minimum interval without calling the source", async () => {
    const t = setup();
    await t.sync();
    t.advance(29_999);
    const outcome = await t.sync();
    expect(outcome.status).toBe("deferred");
    expect(t.calls()).toBe(1);
    expect(outcome.record?.leaseUntil).toBeNull();
  });

  it("honours Retry-After on 429 and resumes once it has passed", async () => {
    const t = setup([rateLimited(90_000)]);
    const limited = await t.sync();
    expect(limited).toMatchObject({ status: "failed", error: "rate_limited" });
    expect(
      Date.parse(limited.record?.nextAttemptAt ?? ""),
    ).toBeGreaterThanOrEqual(START + 90_000);
    expect(limited.record?.consecutiveFailures).toBe(1);

    t.advance(89_999);
    const early = await t.sync();
    expect(early.status).toBe("deferred");
    expect(early.record).toEqual(limited.record);
    expect(t.calls()).toBe(1);

    t.advance(1);
    const resumed = await t.sync();
    expect(resumed.status).toBe("updated");
    expect(resumed.record).toMatchObject({
      consecutiveFailures: 0,
      lastErrorKind: null,
      nextAttemptAt: null,
    });
    expect(t.calls()).toBe(2);
  });

  it("grows the backoff across a downtime and keeps serving the last-good snapshot", async () => {
    const fixture = createFixtureConnector();
    let down = 0;
    const t = setup([], async (externalId, signal) => {
      if (down > 0) {
        down -= 1;
        throw new ConnectorError("unavailable", "The source is down.");
      }
      return fixture.fetchTournament(externalId, signal);
    });
    const good = await t.sync();
    down = 3;
    t.advance(30_000);
    const delays: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const outcome = await t.sync();
      expect(outcome).toMatchObject({ status: "failed", error: "unavailable" });
      expect(outcome.record?.snapshot).toEqual(good.record?.snapshot);
      expect(outcome.record?.fetchedAt).toBe(good.record?.fetchedAt);
      const delay = Date.parse(outcome.record?.nextAttemptAt ?? "") - t.now();
      delays.push(delay);
      t.advance(delay);
    }
    expect(delays).toEqual([30_000, 60_000, 120_000]);
    const recovered = await t.sync();
    expect(recovered.status).toBe("unchanged");
    expect(recovered.record?.consecutiveFailures).toBe(0);
    expect(t.calls()).toBe(5);
  });

  it("keeps the last-good snapshot on a malformed payload with missing fields", async () => {
    const fixture = createFixtureConnector();
    let broken = false;
    const t = setup([], async (externalId, signal) => {
      const snapshot = await fixture.fetchTournament(externalId, signal);
      if (!broken) return snapshot;
      const payload: Record<string, unknown> = { ...snapshot };
      delete payload.matches;
      return parseSourceTournament(fixture, payload);
    });
    const good = await t.sync();
    broken = true;
    t.advance(30_000);
    const outcome = await t.sync();
    expect(outcome).toMatchObject({ status: "failed", error: "malformed" });
    expect(outcome.record?.snapshot).toEqual(good.record?.snapshot);
    expect(outcome.record?.fetchedAt).toBe(good.record?.fetchedAt);
    expect(outcome.record?.contentHash).toBe(good.record?.contentHash);
    expect(outcome.record?.nextAttemptAt).toBe(
      new Date(START + 30_000 + 3_600_000).toISOString(),
    );
  });

  it("backs an unauthorized source off for the full maximum delay", async () => {
    const t = setup([
      new ConnectorError("unauthorized", "The source refused the token."),
    ]);
    const outcome = await t.sync();
    expect(outcome).toMatchObject({ status: "failed", error: "unauthorized" });
    expect(outcome.record).toMatchObject({
      snapshot: null,
      fetchedAt: null,
      consecutiveFailures: 1,
      nextAttemptAt: new Date(START + 3_600_000).toISOString(),
    });
  });

  it("caps a hostile Retry-After at the maximum delay", async () => {
    const t = setup([rateLimited(365 * 86_400_000)]);
    const outcome = await t.sync();
    expect(outcome.record?.nextAttemptAt).toBe(
      new Date(START + 3_600_000).toISOString(),
    );
  });

  it("wraps an unexpected exception as unavailable without echoing it", async () => {
    const t = setup([], async () => {
      throw new Error("token=secret-value upstream body");
    });
    const outcome = await t.sync();
    expect(outcome).toMatchObject({ status: "failed", error: "unavailable" });
    expect(JSON.stringify(outcome)).not.toContain("secret-value");
  });

  it("releases the lease on abort without counting a failure", async () => {
    const t = setup();
    const controller = new AbortController();
    controller.abort();
    const outcome = await t.sync(controller.signal);
    expect(outcome).toMatchObject({ status: "failed", error: "aborted" });
    expect(outcome.record).toMatchObject({
      consecutiveFailures: 0,
      lastErrorKind: null,
      nextAttemptAt: null,
      leaseUntil: null,
    });
    expect((await t.sync()).status).toBe("updated");
  });

  it("calls the source once for two concurrent syncs of the same key", async () => {
    const t = setup();
    const outcomes = await Promise.all([t.sync(), t.sync()]);
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      "busy",
      "updated",
    ]);
    expect(t.calls()).toBe(1);
  });

  it("refuses the commit of a worker whose lease was taken over", async () => {
    const fixture = createFixtureConnector();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const t = setup([], async (externalId, signal) => {
      if (first) {
        first = false;
        await gate;
      }
      return fixture.fetchTournament(externalId, signal);
    });
    const slow = t.sync();
    await Promise.resolve();
    t.advance(60_001);
    const takeover = await t.sync();
    expect(takeover.status).toBe("updated");
    release();
    expect(await slow).toEqual({ status: "busy", record: null, error: null });
    expect(await t.store.get("fixture", ID)).toEqual(takeover.record);
  });
});

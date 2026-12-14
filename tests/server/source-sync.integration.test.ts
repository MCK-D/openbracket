// Needs a migrated PostgreSQL: TEST_DATABASE_URL=... npm run test:server -- source-sync.integration
// Skipped otherwise, so CI without a database stays green.
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ConnectorError } from "~/server/connectors/errors";
import { createConnectorRegistry } from "~/server/connectors/registry";
import { syncAndMaterialize } from "~/server/connectors/source-import";
import { createPrismaSyncStore } from "~/server/connectors/prisma-store";
import { loadSourceFreshness } from "~/server/connectors/freshness";
import { syncSource } from "~/server/connectors/sync";
import type {
  SourceTournament,
  TournamentConnector,
} from "~/server/connectors/types";
import { createFixtureConnector } from "./connectors/fixture-connector";

vi.mock("server-only", () => ({}));
vi.mock("~/server/auth", () => ({ auth: vi.fn() }));
vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/server/connectors/production", () => ({
  connectors: { list: () => [] },
}));
vi.mock("~/server/domain/auth-rate-limit", () => ({
  allowAuthenticationAttempt: vi.fn(),
}));

const url = process.env.TEST_DATABASE_URL;
const ID = "fixture-invitational";
const HOUR = 3_600_000;

describe.skipIf(!url)("source sync on PostgreSQL", () => {
  const db = new PrismaClient({ datasourceUrl: url });
  const base = createFixtureConnector();
  let current: () => Promise<SourceTournament>;
  let failure: ConnectorError | null = null;
  let clock = Date.parse("2026-06-01T00:00:00Z");
  const connector: TournamentConnector = {
    ...base,
    async fetchTournament() {
      if (failure) throw failure;
      return current();
    },
  };
  const registry = createConnectorRegistry([connector]);
  const options = () => ({ now: () => clock, random: () => 0.5 });
  const run = () => syncAndMaterialize(db, registry, "fixture", ID, options());

  beforeAll(async () => {
    await db.tournament.deleteMany({ where: { connectorId: "fixture" } });
    await db.sourceSync.deleteMany({ where: { connectorId: "fixture" } });
    current = () => base.fetchTournament(ID);
  });
  afterAll(async () => {
    await db.tournament.deleteMany({ where: { connectorId: "fixture" } });
    await db.sourceSync.deleteMany({ where: { connectorId: "fixture" } });
    await db.$disconnect();
  });

  it("creates a read-only tournament from the first import", async () => {
    const result = await run();
    expect(result).toMatchObject({ status: "updated", error: null });
    const tournament = await db.tournament.findUniqueOrThrow({
      where: { id: result.tournamentId! },
      include: { entrants: true, matches: true },
    });
    expect(tournament).toMatchObject({
      connectorId: "fixture",
      externalId: ID,
      entryMode: null,
      visibility: "PUBLIC",
    });
    expect(tournament.entrants.length).toBeGreaterThan(0);
    expect(tournament.matches.length).toBeGreaterThan(0);
    expect(tournament.sourceUrl).toBeTruthy();
  });

  it("leaves everything alone when the source has not changed", async () => {
    clock += HOUR;
    const before = await db.match.findMany({ orderBy: { id: "asc" } });
    expect(await run()).toMatchObject({ status: "unchanged" });
    expect(await db.match.findMany({ orderBy: { id: "asc" } })).toEqual(before);
  });

  it("keeps match ids when a result changes and drops matches the source removed", async () => {
    const snapshot = await base.fetchTournament(ID);
    const [first, second, ...rest] = snapshot.matches;
    if (!first || !second) throw new Error("fixture too small");
    const changed = {
      ...first,
      version: "changed",
      slots: first.slots.map((slot, index) => ({
        ...slot,
        score: index === 0 ? 9 : 0,
      })),
    };
    current = async () => ({ ...snapshot, matches: [changed, ...rest] });
    clock += HOUR;
    const result = await run();
    expect(result.status).toBe("updated");
    const matches = await db.match.findMany({
      where: { tournamentId: result.tournamentId! },
    });
    expect(
      matches.find((m) => m.id.endsWith(`:${first.externalId}`)),
    ).toMatchObject({ homeScore: 9 });
    expect(matches.some((m) => m.id.endsWith(`:${second.externalId}`))).toBe(
      false,
    );
  });

  it("keeps the last good copy and reports it stale while the source is down", async () => {
    const before = await db.tournament.findFirstOrThrow({
      where: { connectorId: "fixture" },
      include: { matches: { orderBy: { id: "asc" } } },
    });
    failure = new ConnectorError("unavailable", "The source is down.");
    clock += 30 * HOUR;
    const result = await run();
    expect(result).toMatchObject({ status: "failed", error: "unavailable" });
    const after = await db.tournament.findUniqueOrThrow({
      where: { id: before.id },
      include: { matches: { orderBy: { id: "asc" } } },
    });
    expect(after).toEqual(before);
    const sync = await db.sourceSync.findUniqueOrThrow({
      where: {
        connectorId_externalId: { connectorId: "fixture", externalId: ID },
      },
    });
    expect(sync.snapshot).not.toBeNull();
    expect(sync.consecutiveFailures).toBe(1);
    expect(sync.leaseUntil).toBeNull();
    expect(result.freshness.state).toBe("stale");
    expect(await loadSourceFreshness(db, after)).toMatchObject({
      lastErrorKind: "unavailable",
    });
    failure = null;
  });

  it("lets only one of two simultaneous workers fetch", async () => {
    let fetches = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: TournamentConnector = {
      ...base,
      async fetchTournament() {
        fetches += 1;
        await gate;
        return base.fetchTournament(ID);
      },
    };
    const store = createPrismaSyncStore(db);
    await db.sourceSync.deleteMany({ where: { connectorId: "fixture" } });
    clock += 100 * HOUR;
    const first = syncSource(slow, ID, store, options());
    // The second worker starts while the first holds the claim.
    await vi.waitFor(async () =>
      expect(
        (await db.sourceSync.findFirst({ where: { connectorId: "fixture" } }))
          ?.leaseUntil,
      ).not.toBeNull(),
    );
    const second = await syncSource(slow, ID, store, options());
    release();
    expect(second.status).toBe("busy");
    expect((await first).status).toBe("updated");
    expect(fetches).toBe(1);
  });

  it("refuses local operations on an imported tournament", async () => {
    const { appRouter } = await import("~/server/api/root");
    await db.user.upsert({
      where: { id: "sync-admin" },
      update: { role: "ADMIN" },
      create: {
        id: "sync-admin",
        role: "ADMIN",
        email: "sync@example.invalid",
      },
    });
    const tournament = await db.tournament.findFirstOrThrow({
      where: { connectorId: "fixture" },
    });
    const admin = appRouter.createCaller({
      db: db as never,
      session: {
        user: { id: "sync-admin", role: "ADMIN" },
        expires: "2099-01-01",
      },
      headers: new Headers(),
    });
    await expect(
      admin.tournament.manage({
        tournamentId: tournament.id,
        revision: tournament.revision,
        action: { type: "start" },
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      (await db.tournament.findUniqueOrThrow({ where: { id: tournament.id } }))
        .status,
    ).toBe(tournament.status);
    await db.user.delete({ where: { id: "sync-admin" } });
  });
});

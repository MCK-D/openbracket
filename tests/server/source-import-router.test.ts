import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  findTournament: vi.fn(),
  importFromInput: vi.fn(),
  syncAndMaterialize: vi.fn(),
  list: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("~/server/auth", () => ({ auth: vi.fn() }));
vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/server/domain/auth-rate-limit", () => ({
  allowAuthenticationAttempt: vi.fn(),
}));
vi.mock("~/server/connectors/production", () => ({
  connectors: { list: mocks.list },
}));
vi.mock("~/server/connectors/source-import", () => ({
  importFromInput: mocks.importFromInput,
  syncAndMaterialize: mocks.syncAndMaterialize,
}));
import { appRouter } from "~/server/api/root";
import type { createTRPCContext } from "~/server/api/trpc";

type Context = Awaited<ReturnType<typeof createTRPCContext>>;
function caller(role: "ADMIN" | "PLAYER" | "SPECTATOR" = "ADMIN") {
  mocks.findUser.mockResolvedValue({ role });
  return appRouter.createCaller({
    db: {
      user: { findUnique: mocks.findUser },
      tournament: { findUnique: mocks.findTournament },
    } as unknown as Context["db"],
    session: { user: { id: "admin", role }, expires: "2099-01-01" },
    headers: new Headers(),
  });
}

const freshness = {
  state: "fresh" as const,
  fetchedAt: "2026-01-01T00:00:00.000Z",
  ageMs: 0,
  retryAt: null,
  lastErrorKind: null,
};
const imported = (over: object = {}) => ({
  status: "updated" as const,
  tournamentId: "t1",
  error: null,
  freshness,
  ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.list.mockReturnValue([{ id: "startgg", name: "start.gg" }]);
});

it("is for administrators only", async () => {
  const player = caller("PLAYER");
  await expect(player.sourceImport.sources()).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    player.sourceImport.importFromLink({ input: "https://x.test" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    player.sourceImport.refresh({ tournamentId: "t1" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(mocks.importFromInput).not.toHaveBeenCalled();
});

it("lists only the id and name of each configured source", async () => {
  expect(await caller().sourceImport.sources()).toEqual([
    { id: "startgg", name: "start.gg" },
  ]);
});

it("says whether a link is unsupported or no source is configured at all", async () => {
  mocks.importFromInput.mockResolvedValue(null);
  await expect(
    caller().sourceImport.importFromLink({ input: "https://x.test" }),
  ).rejects.toMatchObject({
    message: "That link is not from a supported source.",
  });
  mocks.list.mockReturnValue([]);
  await expect(
    caller().sourceImport.importFromLink({ input: "https://x.test" }),
  ).rejects.toMatchObject({ message: "No import source is configured." });
});

it("returns the tournament and how fresh it is, even when this attempt was deferred or failed over a cached copy", async () => {
  for (const status of [
    "updated",
    "unchanged",
    "deferred",
    "failed",
  ] as const) {
    mocks.importFromInput.mockResolvedValueOnce(
      imported({ status, error: status === "failed" ? "unavailable" : null }),
    );
    expect(
      await caller().sourceImport.importFromLink({ input: "https://x.test" }),
    ).toEqual({ tournamentId: "t1", status, freshness });
  }
});

it.each([
  ["not_found", "NOT_FOUND"],
  ["unauthorized", "INTERNAL_SERVER_ERROR"],
  ["rate_limited", "TOO_MANY_REQUESTS"],
  ["unavailable", "SERVICE_UNAVAILABLE"],
  ["malformed", "BAD_GATEWAY"],
] as const)(
  "reports a first import that failed with %s as %s, without the source's own text",
  async (error, code) => {
    mocks.importFromInput.mockResolvedValue(
      imported({ status: "failed", tournamentId: null, error }),
    );
    const failure = await caller()
      .sourceImport.importFromLink({ input: "https://x.test" })
      .catch((caught: unknown) => caught);
    expect(failure).toMatchObject({ code });
  },
);

it("tells the administrator when another worker holds the sync", async () => {
  mocks.importFromInput.mockResolvedValue(
    imported({ status: "busy", tournamentId: null }),
  );
  await expect(
    caller().sourceImport.importFromLink({ input: "https://x.test" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});

it("refreshes only tournaments that came from a source that is still configured", async () => {
  mocks.findTournament.mockResolvedValueOnce({
    connectorId: null,
    externalId: null,
  });
  await expect(
    caller().sourceImport.refresh({ tournamentId: "local" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });

  mocks.findTournament.mockResolvedValueOnce({
    connectorId: "retired",
    externalId: "x",
  });
  await expect(
    caller().sourceImport.refresh({ tournamentId: "old" }),
  ).rejects.toMatchObject({
    message: expect.stringContaining("no longer configured"),
  });
  expect(mocks.syncAndMaterialize).not.toHaveBeenCalled();

  mocks.findTournament.mockResolvedValueOnce({
    connectorId: "startgg",
    externalId: "tournament/cup/event/singles",
  });
  mocks.syncAndMaterialize.mockResolvedValue(imported({ status: "deferred" }));
  expect(
    await caller().sourceImport.refresh({ tournamentId: "t1" }),
  ).toMatchObject({ status: "deferred", tournamentId: "t1" });
  expect(mocks.syncAndMaterialize).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    "startgg",
    "tournament/cup/event/singles",
  );
});

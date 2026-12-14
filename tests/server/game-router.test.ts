import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  transaction: vi.fn(),
  gameCreate: vi.fn(),
  gameFindUnique: vi.fn(),
  gameUpdate: vi.fn(),
  characterCreate: vi.fn(),
  mapCreate: vi.fn(),
  statCreate: vi.fn(),
  statUpdateMany: vi.fn(),
  characterDeleteMany: vi.fn(),
  tournamentCreate: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("~/server/auth", () => ({ auth: vi.fn() }));
vi.mock("~/server/db", () => ({ db: {} }));
vi.mock("~/server/domain/auth-rate-limit", () => ({
  allowAuthenticationAttempt: vi.fn(),
}));
import { appRouter } from "~/server/api/root";
import type { createTRPCContext } from "~/server/api/trpc";

type Context = Awaited<ReturnType<typeof createTRPCContext>>;
function caller(userId?: string) {
  return appRouter.createCaller({
    db: {
      user: { findUnique: mocks.findUser },
      game: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: mocks.gameFindUnique,
      },
      $transaction: mocks.transaction,
    } as unknown as Context["db"],
    session: userId
      ? { user: { id: userId, role: "SPECTATOR" }, expires: "2027-01-01" }
      : null,
    headers: new Headers(),
  });
}

const counts = { characters: 0, maps: 0, stats: 0 };
const kills = {
  key: "kills",
  label: "Kills",
  type: "INTEGER" as const,
  scope: "PLAYER" as const,
  min: 0,
  max: 99,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findUser.mockResolvedValue({ role: "ADMIN" });
  mocks.gameFindUnique.mockResolvedValue({ id: "game-1", _count: counts });
  mocks.statUpdateMany.mockResolvedValue({ count: 1 });
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      game: {
        create: mocks.gameCreate,
        findUnique: mocks.gameFindUnique,
        update: mocks.gameUpdate,
      },
      gameCharacter: {
        create: mocks.characterCreate,
        deleteMany: mocks.characterDeleteMany,
      },
      gameMap: { create: mocks.mapCreate },
      gameStat: { create: mocks.statCreate, updateMany: mocks.statUpdateMany },
      tournament: { create: mocks.tournamentCreate },
      auditLog: { create: mocks.audit },
    }),
  );
});

it("lets anyone read the catalog but only administrators change it", async () => {
  await expect(caller().game.list()).resolves.toEqual([]);

  const attempt = {
    name: "Chess",
    category: "BOARD_GAME" as const,
  };
  await expect(caller().game.create(attempt)).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
  mocks.findUser.mockResolvedValue({ role: "PLAYER" });
  await expect(caller("player").game.create(attempt)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(
    caller("player").game.manage({
      gameId: "game-1",
      action: { type: "addMap", name: "Arena" },
    }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(mocks.transaction).not.toHaveBeenCalled();
});

it("creates a game with its catalog and audit record in one transaction", async () => {
  mocks.gameCreate.mockResolvedValue({ id: "game-1" });
  await caller("admin").game.create({
    name: "Arena Brawl",
    category: "ESPORT",
    characters: ["Ember Knight"],
    maps: ["Glass Harbor"],
    stats: [kills],
  });
  expect(mocks.transaction).toHaveBeenCalledTimes(1);
  expect(mocks.gameCreate).toHaveBeenCalledWith({
    data: expect.objectContaining({
      nameKey: "arena brawl",
      characters: {
        create: [{ name: "Ember Knight", nameKey: "ember knight" }],
      },
      stats: {
        create: [expect.objectContaining({ key: "kills", required: false })],
      },
    }),
  });
  expect(mocks.audit).toHaveBeenCalledWith({
    data: { actorId: "admin", action: "game.created", entityId: "game-1" },
  });
});

it("refuses invalid catalogs before opening a transaction", async () => {
  const create = (patch: object) =>
    caller("admin").game.create({
      name: "Arena Brawl",
      category: "ESPORT",
      ...patch,
    });
  await expect(create({ characters: ["Ana", "ANA"] })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  await expect(
    create({ stats: [{ ...kills, min: 10, max: 1 }] }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(create({ stats: [kills, kills] })).rejects.toMatchObject({
    code: "BAD_REQUEST",
  });
  await expect(
    create({ stats: [{ ...kills, type: "CHOICE", min: null, max: null }] }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(mocks.transaction).not.toHaveBeenCalled();
});

it("reports a duplicate name as a conflict instead of a server error", async () => {
  mocks.characterCreate.mockRejectedValue({ code: "P2002" });
  await expect(
    caller("admin").game.manage({
      gameId: "game-1",
      action: { type: "addCharacter", name: "Ember Knight" },
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(mocks.audit).not.toHaveBeenCalled();
});

it("audits each change under its own action and scopes entries to the game", async () => {
  await caller("admin").game.manage({
    gameId: "game-1",
    action: { type: "addMap", name: "Old Mill" },
  });
  expect(mocks.mapCreate).toHaveBeenCalledWith({
    data: { gameId: "game-1", name: "Old Mill", nameKey: "old mill" },
  });
  expect(mocks.audit).toHaveBeenLastCalledWith({
    data: { actorId: "admin", action: "game.addMap", entityId: "game-1" },
  });

  await caller("admin").game.manage({
    gameId: "game-1",
    action: { type: "retireStat", statId: "stat-9" },
  });
  expect(mocks.statUpdateMany).toHaveBeenCalledWith({
    where: { id: "stat-9", gameId: "game-1", retiredAt: null },
    data: { retiredAt: expect.any(Date) },
  });
});

it("refuses to touch an entry that belongs to another game or is already retired", async () => {
  mocks.statUpdateMany.mockResolvedValue({ count: 0 });
  await expect(
    caller("admin").game.manage({
      gameId: "game-1",
      action: { type: "retireStat", statId: "stat-of-another-game" },
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  mocks.characterDeleteMany.mockResolvedValue({ count: 0 });
  await expect(
    caller("admin").game.manage({
      gameId: "game-1",
      action: { type: "removeCharacter", characterId: "elsewhere" },
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(mocks.audit).not.toHaveBeenCalled();
});

it("stops at the catalog size limit and on an unknown game", async () => {
  mocks.gameFindUnique.mockResolvedValue({
    id: "game-1",
    _count: { ...counts, maps: 100 },
  });
  await expect(
    caller("admin").game.manage({
      gameId: "game-1",
      action: { type: "addMap", name: "One too many" },
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(mocks.mapCreate).not.toHaveBeenCalled();

  mocks.gameFindUnique.mockResolvedValue(null);
  await expect(
    caller("admin").game.manage({
      gameId: "missing",
      action: { type: "updateDetails", name: "Renamed" },
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

it("links a tournament to a catalog game and takes its name, or refuses an unknown game", async () => {
  const input = {
    name: "Spring Cup",
    game: "typed label",
    format: "SWISS" as const,
    startsAt: new Date("2099-01-01T00:00:00Z"),
  };
  mocks.tournamentCreate.mockResolvedValue({ id: "t-1" });

  mocks.gameFindUnique.mockResolvedValue({ name: "Arena Brawl" });
  await caller("admin").tournament.create({ ...input, gameId: "game-1" });
  expect(mocks.tournamentCreate).toHaveBeenCalledWith({
    data: expect.objectContaining({ game: "Arena Brawl", gameId: "game-1" }),
  });

  mocks.tournamentCreate.mockClear();
  mocks.gameFindUnique.mockResolvedValue(null);
  await expect(
    caller("admin").tournament.create({ ...input, gameId: "ghost" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(mocks.tournamentCreate).not.toHaveBeenCalled();
});

import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  transaction: vi.fn(),
  tournamentFind: vi.fn(),
  tournamentUpdateMany: vi.fn(),
  batchFind: vi.fn(),
  batchCreate: vi.fn(),
  batchUpdate: vi.fn(),
  entrantCreateMany: vi.fn(),
  entrantDeleteMany: vi.fn(),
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
function caller(role: "ADMIN" | "PLAYER" | "SPECTATOR" = "ADMIN") {
  mocks.findUser.mockResolvedValue({ role });
  return appRouter.createCaller({
    db: {
      user: { findUnique: mocks.findUser },
      $transaction: mocks.transaction,
    } as unknown as Context["db"],
    session: { user: { id: "admin", role }, expires: "2099-01-01" },
    headers: new Headers(),
  });
}

const draft = {
  id: "t1",
  status: "DRAFT",
  entryMode: "SOLO",
  capacity: 8,
  rosterMax: 8,
  entrants: [{ id: "e1", name: "Alpha", seed: 1, players: [] }],
  matches: [],
};
const source = {
  tournamentId: "t1",
  kind: "ENTRANTS" as const,
  format: "csv" as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tournamentFind.mockResolvedValue(draft);
  mocks.tournamentUpdateMany.mockResolvedValue({ count: 1 });
  mocks.entrantCreateMany.mockResolvedValue([{ id: "n1" }, { id: "n2" }]);
  mocks.batchCreate.mockResolvedValue({ id: "batch-1" });
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({
      tournament: {
        findUnique: mocks.tournamentFind,
        updateMany: mocks.tournamentUpdateMany,
      },
      tournamentEntrant: {
        createManyAndReturn: mocks.entrantCreateMany,
        deleteMany: mocks.entrantDeleteMany,
      },
      importBatch: {
        findUnique: mocks.batchFind,
        create: mocks.batchCreate,
        update: mocks.batchUpdate,
      },
      auditLog: { create: mocks.audit },
    }),
  );
});

it("lets only administrators preview, confirm, undo or list imports", async () => {
  const spectator = caller("SPECTATOR");
  await expect(
    spectator.fileImport.preview({ ...source, text: "name\nA\n" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    spectator.fileImport.confirm({ ...source, text: "name\nA\n", revision: 0 }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    spectator.fileImport.undo({ batchId: "b" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(
    spectator.fileImport.list({ tournamentId: "t1" }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(mocks.transaction).not.toHaveBeenCalled();
});

it("previews a bad file with every error and never reads or writes the tournament", async () => {
  const preview = await caller().fileImport.preview({
    ...source,
    text: "name,seed\nA,1\nA,1\n,x\n",
  });
  expect(preview.ok).toBe(false);
  expect(preview.errors.map((e) => e.line)).toEqual([3, 3, 4, 4]);
  expect(mocks.tournamentFind).not.toHaveBeenCalled();
  expect(mocks.entrantCreateMany).not.toHaveBeenCalled();
});

it("rolls a preview back even when the file is valid", async () => {
  const preview = await caller().fileImport.preview({
    ...source,
    text: "name\nBravo\nCharlie\n",
  });
  expect(preview).toMatchObject({
    ok: true,
    plan: [
      { name: "Bravo", seed: 2 },
      { name: "Charlie", seed: 3 },
    ],
  });
  // The transaction callback always throws, which is what makes a real database discard the writes.
  await expect(mocks.transaction.mock.results[0]?.value).rejects.toThrow();
  expect(mocks.batchCreate).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
});

it("refuses to import over a stale revision before reading the file's target", async () => {
  mocks.tournamentUpdateMany.mockResolvedValue({ count: 0 });
  await expect(
    caller().fileImport.confirm({
      ...source,
      text: "name\nBravo\n",
      revision: 3,
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(mocks.entrantCreateMany).not.toHaveBeenCalled();
  expect(mocks.batchCreate).not.toHaveBeenCalled();
});

it("names the line of the first problem when confirming an invalid file", async () => {
  await expect(
    caller().fileImport.confirm({
      ...source,
      text: "name\nBravo\nbravo\n",
      revision: 0,
    }),
  ).rejects.toMatchObject({
    code: "BAD_REQUEST",
    message: "Line 3: Already used on line 2.",
  });
  expect(mocks.batchCreate).not.toHaveBeenCalled();
});

it("refuses names that are already on the roster, a full tournament and a started one", async () => {
  const confirm = (text: string) =>
    caller().fileImport.confirm({ ...source, text, revision: 0 });
  await expect(confirm("name\nALPHA\n")).rejects.toMatchObject({
    message: "Line 2: That entrant name is already in use.",
  });
  mocks.tournamentFind.mockResolvedValue({ ...draft, capacity: 2 });
  await expect(confirm("name\nB\nC\n")).rejects.toMatchObject({
    message: expect.stringContaining("room for 1 more"),
  });
  mocks.tournamentFind.mockResolvedValue({ ...draft, status: "LIVE" });
  await expect(confirm("name\nB\n")).rejects.toMatchObject({
    message: expect.stringContaining("locked"),
  });
  mocks.tournamentFind.mockResolvedValue({
    ...draft,
    entrants: [{ id: "e1", name: "Alpha", seed: 1, players: ["Ana"] }],
    entryMode: "TEAM",
  });
  await expect(confirm("name,players\nBravo,ana\n")).rejects.toMatchObject({
    message: expect.stringContaining("nickname is already on a team"),
  });
  expect(mocks.entrantCreateMany).not.toHaveBeenCalled();
});

it("seeds new entrants after the existing ones in file seed order and records an undoable batch", async () => {
  const result = await caller().fileImport.confirm({
    ...source,
    text: "name,seed\nCharlie,9\nBravo,3\n",
    revision: 4,
  });
  expect(mocks.entrantCreateMany).toHaveBeenCalledWith({
    data: [
      { tournamentId: "t1", name: "Bravo", seed: 2, players: [] },
      { tournamentId: "t1", name: "Charlie", seed: 3, players: [] },
    ],
    select: { id: true },
  });
  expect(mocks.batchCreate).toHaveBeenCalledWith({
    data: expect.objectContaining({
      revisionAfter: 5,
      rowCount: 2,
      undo: { kind: "ENTRANTS", entrantIds: ["n1", "n2"] },
    }),
  });
  expect(mocks.audit).toHaveBeenCalledWith({
    data: {
      actorId: "admin",
      action: "tournament.import_entrants",
      entityId: "t1",
    },
  });
  expect(result.batchId).toBe("batch-1");
});

it("undoes only the latest import, only once", async () => {
  const batch = {
    id: "b1",
    tournamentId: "t1",
    revisionAfter: 5,
    undoneAt: null,
    undo: { kind: "ENTRANTS", entrantIds: ["n1", "n2"] },
  };
  mocks.batchFind.mockResolvedValue(batch);
  mocks.tournamentUpdateMany.mockResolvedValue({ count: 0 });
  await expect(
    caller().fileImport.undo({ batchId: "b1" }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(mocks.tournamentUpdateMany).toHaveBeenCalledWith({
    where: { id: "t1", revision: 5 },
    data: { revision: { increment: 1 } },
  });
  expect(mocks.entrantDeleteMany).not.toHaveBeenCalled();

  mocks.tournamentUpdateMany.mockResolvedValue({ count: 1 });
  await caller().fileImport.undo({ batchId: "b1" });
  expect(mocks.entrantDeleteMany).toHaveBeenCalledWith({
    where: { tournamentId: "t1", id: { in: ["n1", "n2"] } },
  });
  expect(mocks.batchUpdate).toHaveBeenCalledWith({
    where: { id: "b1" },
    data: { undoneAt: expect.any(Date) },
  });

  mocks.batchFind.mockResolvedValue({ ...batch, undoneAt: new Date() });
  await expect(
    caller().fileImport.undo({ batchId: "b1" }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
});

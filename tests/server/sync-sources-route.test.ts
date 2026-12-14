import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  secret: undefined as string | undefined,
  findMany: vi.fn(),
  sync: vi.fn(),
}));
vi.mock("~/env", () => ({
  env: {
    get CRON_SECRET() {
      return mocks.secret;
    },
  },
}));
vi.mock("~/server/db", () => ({
  db: { sourceSync: { findMany: mocks.findMany } },
}));
vi.mock("~/server/connectors/production", () => ({
  connectors: { list: () => [{ id: "startgg", name: "start.gg" }] },
}));
vi.mock("~/server/connectors/source-import", () => ({
  syncAndMaterialize: mocks.sync,
}));
import { GET } from "~/app/api/cron/sync-sources/route";

const SECRET = "test-only-cron-secret-0123456789";

const call = (authorization?: string) =>
  GET(
    new Request("https://example.test/api/cron/sync-sources", {
      headers: authorization ? { authorization } : {},
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.secret = SECRET;
});

it("stays closed without a configured secret, a header or the right value", async () => {
  mocks.secret = undefined;
  expect((await call("Bearer anything")).status).toBe(401);
  mocks.secret = SECRET;
  expect((await call()).status).toBe(401);
  expect((await call("Bearer wrong-value")).status).toBe(401);
  expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
  expect(mocks.findMany).not.toHaveBeenCalled();
});

it("syncs the longest-waiting due sources of configured connectors, a few per run", async () => {
  mocks.findMany.mockResolvedValue([
    { connectorId: "startgg", externalId: "tournament/a/event/b" },
    { connectorId: "startgg", externalId: "tournament/c/event/d" },
  ]);
  mocks.sync.mockResolvedValueOnce({ status: "updated" });
  mocks.sync.mockResolvedValueOnce({ status: "failed" });
  const response = await call(`Bearer ${SECRET}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    checked: 2,
    results: [
      { externalId: "tournament/a/event/b", status: "updated" },
      { externalId: "tournament/c/event/d", status: "failed" },
    ],
  });
  expect(mocks.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      take: 3,
      where: expect.objectContaining({ connectorId: { in: ["startgg"] } }),
      orderBy: { fetchedAt: { sort: "asc", nulls: "first" } },
    }),
  );
});

import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
async function registryWith(token: string | undefined) {
  vi.resetModules();
  vi.doMock("~/env", () => ({ env: { START_GG_TOKEN: token } }));
  return (await import("~/server/connectors/production")).connectors;
}

it("offers start.gg only when a token is configured", async () => {
  expect((await registryWith("secret-token")).list().map((c) => c.id)).toEqual([
    "startgg",
  ]);
  expect((await registryWith(undefined)).list()).toEqual([]);
});

it("never registers the test fixture", async () => {
  const ids = (await registryWith("secret-token")).list().map(({ id }) => id);
  expect(ids).not.toContain("fixture");
});

it("resolves a start.gg event link to its connector and nothing else", async () => {
  const registry = await registryWith("secret-token");
  expect(
    registry.resolve("https://www.start.gg/tournament/cup/event/singles")
      ?.externalId,
  ).toBe("tournament/cup/event/singles");
  expect(registry.resolve("https://example.com/tournament/cup")).toBeNull();
});

import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const db = new PrismaClient();
test.afterAll(async () => db.$disconnect());

/** A running four-entrant bracket, written straight to the database. */
async function createLiveTournament() {
  const tournament = await db.tournament.create({
    data: {
      name: `Projector Cup ${randomUUID().slice(0, 8)}`,
      game: "Table football",
      format: "SINGLE_ELIMINATION",
      status: "LIVE",
      visibility: "PUBLIC",
      startsAt: new Date("2099-12-10T18:00:00Z"),
      entryMode: "SOLO",
      entrants: {
        create: ["Alpha", "Bravo", "Charlie", "Delta"].map((name, index) => ({
          name,
          seed: index + 1,
        })),
      },
    },
    include: { entrants: true },
  });
  const byName = new Map(tournament.entrants.map((e) => [e.name, e.id]));
  return { tournament, byName };
}

/** What `tournament.manage` writes for a recorded result: the match, the revision and its event, together. */
async function recordResult(
  tournamentId: string,
  byName: Map<string, string>,
  key: string,
  home: string,
  away: string,
  seq: number,
) {
  await db.$transaction([
    db.match.create({
      data: {
        tournamentId,
        bracketKey: key,
        round: 1,
        homeName: home,
        awayName: away,
        homeEntrantId: byName.get(home),
        awayEntrantId: byName.get(away),
        homeScore: 1,
        awayScore: 0,
        startsAt: new Date(),
        completedAt: new Date(),
      },
    }),
    db.tournament.update({
      where: { id: tournamentId },
      data: { revision: seq },
    }),
    db.tournamentEvent.create({
      data: {
        tournamentId,
        seq,
        type: "match.scored",
        payload: { v: 1, matchId: key, complete: false },
      },
    }),
  ]);
}

const wcag = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const horizontalOverflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("shows what is playing, what is next and the bracket, accessibly", async ({
  page,
}) => {
  const { tournament } = await createLiveTournament();
  await page.goto(`/tournaments/${tournament.id}/live`);
  await expect(
    page.getByRole("heading", { name: tournament.name, level: 1 }),
  ).toBeVisible();
  const now = page.getByRole("region", { name: "Playing now" });
  await expect(now.getByRole("listitem")).toHaveCount(2);
  await expect(now).toContainText("Alpha");
  await expect(now).toContainText("Delta");
  await expect(
    page.getByRole("region", { name: "Latest results" }),
  ).toContainText("No results yet.");
  await expect(
    page.getByRole("region", { name: "Final", exact: true }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations,
  ).toEqual([]);
});

test("is readable from a distance on a projector and reflows on a phone", async ({
  page,
}) => {
  const { tournament } = await createLiveTournament();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(`/tournaments/${tournament.id}/live`);
  const sizes = await page.evaluate(() => {
    const px = (el: Element | null) =>
      el ? parseFloat(getComputedStyle(el).fontSize) : 0;
    const card = document.querySelector("section li p:last-child");
    return {
      title: px(document.querySelector("h1")),
      section: px(document.querySelector("h2")),
      match: px(card),
      label: px(card?.previousElementSibling ?? null),
    };
  });
  // At 1080p a 3 m viewing distance needs text of roughly 24 px and up; the match names are the point of the screen.
  expect(sizes.match).toBeGreaterThanOrEqual(40);
  expect(sizes.title).toBeGreaterThanOrEqual(64);
  expect(sizes.section).toBeGreaterThanOrEqual(40);
  expect(sizes.label).toBeGreaterThanOrEqual(20);

  // 320 CSS px is what WCAG calls reflow (a 1280 px window at 400% zoom).
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await expect(page.getByRole("region", { name: "Playing now" })).toBeVisible();
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
  expect(
    (await new AxeBuilder({ page }).withTags(wcag).analyze()).violations,
  ).toEqual([]);
});

test("can be operated by keyboard, including full screen", async ({ page }) => {
  const { tournament } = await createLiveTournament();
  await page.goto(`/tournaments/${tournament.id}/live`);
  const button = page.getByRole("button", { name: "Full screen" });
  // Tab reaches the controls without a mouse, after the site navigation.
  for (let presses = 0; presses < 20; presses++) {
    await page.keyboard.press("Tab");
    if (await button.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Exit full screen" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(
    true,
  );

  await page.keyboard.press("Alt+Shift+F");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => document.fullscreenElement === null)).toBe(
    true,
  );
  await page.keyboard.press("Alt+Shift+F");
  await expect(
    page.getByRole("button", { name: "Exit full screen" }),
  ).toBeVisible();
});

test("updates by itself when a result is recorded and says so politely", async ({
  page,
}) => {
  const { tournament, byName } = await createLiveTournament();
  await page.goto(`/tournaments/${tournament.id}/live`);
  const now = page.getByRole("region", { name: "Playing now" });
  await expect(now.getByRole("listitem")).toHaveCount(2);

  await recordResult(tournament.id, byName, "W1-1", "Alpha", "Delta", 1);

  const results = page.getByRole("region", { name: "Latest results" });
  await expect(results).toContainText("Alpha", { timeout: 15_000 });
  await expect(results).toContainText("(winner)");
  await expect(now.getByRole("listitem")).toHaveCount(1);
  await expect(
    page.getByRole("status").filter({ hasText: "result" }),
  ).toHaveText("A match result was updated.");
  // No reload happened: the page kept its document.
  expect(
    await page.evaluate(
      () => performance.getEntriesByType("navigation").length,
    ),
  ).toBe(1);
});

test("hides a private tournament from the public and keeps the page closed to guessers", async ({
  page,
}) => {
  const { tournament } = await createLiveTournament();
  await db.tournament.update({
    where: { id: tournament.id },
    data: { visibility: "INVITE_ONLY" },
  });
  await page.goto(`/tournaments/${tournament.id}/live`);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
  await expect(page.getByText(tournament.name)).toHaveCount(0);
});

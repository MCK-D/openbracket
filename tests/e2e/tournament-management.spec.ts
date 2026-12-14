import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { hashPassword } from "../../src/server/domain/passwords";

const db = new PrismaClient();
const adminPassword = "a local test password";
test.afterAll(async () => db.$disconnect());

async function signInAsAdmin(page: Page) {
  const email = `organizer-${randomUUID()}@example.invalid`;
  await db.user.create({
    data: {
      email,
      role: "ADMIN",
      passwordHash: await hashPassword(adminPassword),
    },
  });
  const csrf = await page.request.get("/api/auth/csrf");
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  const signIn = await page.request.post("/api/auth/callback/password", {
    form: { csrfToken, email, password: adminPassword },
    maxRedirects: 0,
  });
  expect(signIn.status()).toBe(302);
  await page.goto("/account");
  await page.getByRole("link", { name: "Manage tournaments" }).click();
  await page.getByRole("link", { name: "Create tournament" }).click();
  await expect(
    page.getByRole("heading", { name: "Create tournament" }),
  ).toBeVisible();
}

async function createTournament(page: Page, name: string, team = false) {
  await signInAsAdmin(page);
  await page.getByLabel("Tournament name").fill(name);
  await page.getByLabel("Game", { exact: true }).fill("Table football");
  await page.getByLabel("Scheduled start").fill("2099-12-10T18:00");
  if (team) {
    await page.getByLabel("Entrant type").selectOption("TEAM");
    await page.getByLabel("Minimum players per team").fill("2");
    await page.getByLabel("Format").selectOption("DOUBLE_ELIMINATION");
    await page.getByLabel("Visibility").selectOption("INVITE_ONLY");
  }
  await page.getByRole("button", { name: "Create tournament" }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
}

async function addEntrant(page: Page, name: string, team = false) {
  await page
    .getByLabel(team ? "Team name" : "Player nickname", { exact: true })
    .fill(name);
  await page
    .getByRole("button", {
      name: team ? "Add team" : "Add player",
      exact: true,
    })
    .click();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: new RegExp(`Seed \\d+${name}`) })
      .first(),
  ).toBeVisible();
}

async function enterScore(
  page: Page,
  match: string,
  names: [string, string],
  values: [number, number],
  update = false,
) {
  const card = page.getByRole("listitem", {
    name: `Match ${match}`,
    exact: true,
  });
  for (const [index, name] of names.entries()) {
    await card.getByLabel(`${name} score`).fill(String(values[index]!));
  }
  await card
    .getByRole("button", { name: update ? "Update score" : "Save score" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Score saved" }),
  ).toBeVisible();
}

test("organizer creates, swaps, starts, scores and corrects a public solo bracket", async ({
  page,
  browser,
}) => {
  const name = `Solo Open ${randomUUID().slice(0, 8)}`;
  await createTournament(page, name);
  for (const player of ["Atlas", "Nova", "Orion", "Luna"])
    await addEntrant(page, player);

  const first = page.getByRole("button", { name: "Swap seed 1, Atlas" });
  const third = page.getByRole("button", { name: "Swap seed 3, Orion" });
  await first.scrollIntoViewIfNeeded();
  await third.scrollIntoViewIfNeeded();
  const from = (await first.boundingBox())!;
  const to = (await third.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
    steps: 12,
  });
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: "Swap seed 1, Orion" }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Swap seed 1, Orion" }).press("Enter");
  await page.getByRole("button", { name: "Swap seed 3, Atlas" }).press("Enter");
  await expect(
    page.getByRole("button", { name: "Swap seed 1, Atlas" }),
  ).toBeVisible();
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);

  const observer = await browser.newPage();
  try {
    await observer.goto(page.url());
    await expect(observer.getByRole("heading", { name })).toBeVisible();
    await expect(
      observer.getByRole("button", { name: "Start tournament" }),
    ).toHaveCount(0);
    const tournamentId = new URL(page.url()).pathname.split("/").at(-1);
    const response = await observer.request.post(
      "/api/trpc/tournament.manage",
      {
        data: {
          json: { tournamentId, revision: 0, action: { type: "start" } },
        },
      },
    );
    expect(response.status()).toBe(401);
    const stale = await page.request.post("/api/trpc/tournament.manage", {
      data: { json: { tournamentId, revision: 0, action: { type: "start" } } },
    });
    expect(stale.status()).toBe(409);

    await page.getByRole("button", { name: "Start tournament" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Tournament started" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Swap seed", exact: false }),
    ).toHaveCount(0);
    await enterScore(page, "W1-1", ["Atlas", "Luna"], [1, 0]);
    await enterScore(page, "W1-2", ["Nova", "Orion"], [1, 0]);
    await enterScore(page, "W2-1", ["Atlas", "Nova"], [1, 0]);
    await expect(page.getByText("Champion · Atlas")).toBeVisible();
    await observer.reload();
    await expect(observer.getByText("Champion · Atlas")).toBeVisible();
    await expect(
      observer.getByRole("button", { name: "Update score" }),
    ).toHaveCount(0);

    await enterScore(page, "W1-1", ["Atlas", "Luna"], [0, 1], true);
    await expect(
      page.getByText("These matches need new scores: W2-1.", { exact: false }),
    ).toBeVisible();
    await expect(page.getByText("Champion · Atlas")).toHaveCount(0);
    await enterScore(page, "W2-1", ["Luna", "Nova"], [1, 0]);
    await expect(page.getByText("Champion · Luna")).toBeVisible();
  } finally {
    await observer.close();
  }
});

test("private team brackets support touch seeding, roster limits and a grand final reset", async ({
  page,
  browser,
}) => {
  const name = `Team Open ${randomUUID().slice(0, 8)}`;
  await createTournament(page, name, true);
  await addEntrant(page, "Cedar", true);
  await addEntrant(page, "Birch", true);
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const cedar = page.getByRole("button", { name: "Swap seed 1, Cedar" });
  const birch = page.getByRole("button", { name: "Swap seed 2, Birch" });
  await cedar.scrollIntoViewIfNeeded();
  await birch.scrollIntoViewIfNeeded();
  const from = (await cedar.boundingBox())!;
  const to = (await birch.boundingBox())!;
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x, y: y + 12 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x, y: to.y + to.height / 2 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(
    page.getByRole("button", { name: "Swap seed 1, Birch" }),
  ).toBeVisible();
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp.detach();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Start tournament" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Each team needs 2" }),
  ).toBeVisible();
  for (const [team, players] of [
    ["Cedar", ["Pine", "Ash"]],
    ["Birch", ["Oak", "Elm"]],
  ] as const) {
    for (const player of players) {
      await page.getByLabel(`Player nickname for ${team}`).fill(player);
      await page.getByRole("button", { name: `Add player to ${team}` }).click();
      await expect(
        page
          .getByRole("list", { name: `Players on ${team}` })
          .getByText(player),
      ).toBeVisible();
    }
  }
  const observer = await browser.newPage();
  try {
    await observer.goto(page.url());
    await expect(
      observer.getByText("This page could not be found."),
    ).toBeVisible();
    await expect(
      observer.getByRole("heading", { name, exact: true }),
    ).toHaveCount(0);
    await observer.goto("/");
    await expect(observer.getByRole("link", { name, exact: true })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "Start tournament" }).click();
    await enterScore(page, "W1-1", ["Birch", "Cedar"], [1, 0]);
    await enterScore(page, "GF-1", ["Birch", "Cedar"], [0, 1]);
    await enterScore(page, "GF-2", ["Birch", "Cedar"], [1, 0]);
    await expect(page.getByText("Champion · Birch")).toBeVisible();
  } finally {
    await observer.close();
  }
});

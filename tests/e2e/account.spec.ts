import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const axe = async (page: Page) =>
  (
    await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
      .analyze()
  ).violations;

test("a visitor registers, reaches the account page and signs out everywhere", async ({
  page,
}) => {
  await page.goto("/register");
  expect(await axe(page)).toEqual([]);
  await page.getByLabel("Display name").fill("E2E Player");
  const email = `e2e-${crypto.randomUUID()}@example.invalid`;
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL((url) => url.pathname === "/account");
  await expect(page.getByText("Player: enter tournaments")).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await page.goto("/account");
  await page.waitForURL((url) => url.pathname === "/sign-in");
  expect(await axe(page)).toEqual([]);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("incorrect password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Could not sign in" }),
  ).toBeVisible();
  await page.getByLabel("Email").fill(email.toUpperCase());
  await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Player: enter tournaments")).toBeVisible();
});

test("cross-site account mutations are refused", async ({ request }) => {
  const response = await request.post("/api/trpc/account.register", {
    headers: {
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    data: {
      json: {
        name: "Forged",
        email: "forged@example.invalid",
        password: "correct horse battery",
        role: "PLAYER",
      },
    },
  });
  expect(response.status()).toBe(403);
});

test("uses a same-origin sign-in page for legacy links and keeps a local destination", async ({
  page,
}) => {
  await page.goto("/api/auth/signin?callbackUrl=%2F%3Freturn%3Ddemo");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page
    .getByRole("button", { name: "Continue as demo spectator" })
    .click();
  await page.waitForURL(
    (url) => url.pathname === "/" && url.searchParams.get("return") === "demo",
  );
  await page.goto("/account");
  await expect(page.getByText("Demo Spectator")).toBeVisible();
});

test("shares signup attempt limits across concurrent requests", async ({
  request,
}) => {
  const email = `limited-${crypto.randomUUID()}@example.invalid`;
  const responses = await Promise.all(
    Array.from({ length: 6 }, () =>
      request.post("/api/trpc/account.register", {
        data: {
          json: {
            name: "Rate Limit Test",
            email,
            password: "correct horse battery",
            role: "PLAYER",
          },
        },
      }),
    ),
  );
  expect(responses.map((response) => response.status()).sort()).toEqual([
    200, 409, 409, 409, 409, 429,
  ]);
});

test("requires CSRF and rejects a correct password after the login limit", async ({
  request,
}) => {
  const email = `sign-in-limit-${crypto.randomUUID()}@example.invalid`;
  const password = "correct horse battery";
  const registration = await request.post("/api/trpc/account.register", {
    data: {
      json: { name: "Rate Limit Test", email, password, role: "PLAYER" },
    },
  });
  expect(registration.status()).toBe(200);

  const callback = (fields: Record<string, string>) =>
    request.post("/api/auth/callback/password", {
      form: { email, ...fields },
      maxRedirects: 0,
    });
  const unprotected = await callback({ password });
  expect(unprotected.headers().location).toContain("MissingCSRF");
  const csrf = await request.get("/api/auth/csrf");
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await callback({
      csrfToken,
      password: "incorrect password",
    });
    expect(response.headers().location).toContain("CredentialsSignin");
  }
  const limited = await callback({ csrfToken, password });
  expect(limited.headers().location).toContain("CredentialsSignin");
  const session = await request.get("/api/auth/session");
  expect(await session.json()).toBeNull();
});

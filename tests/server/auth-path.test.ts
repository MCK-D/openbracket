import { expect, it } from "vitest";
import { accountReturnPath } from "~/lib/auth-path";

it("keeps local destinations and their query strings", () => {
  expect(accountReturnPath("/tournaments?format=solo#bracket")).toBe(
    "/tournaments?format=solo#bracket",
  );
});

it.each([
  "https://example.invalid",
  "//example.invalid",
  "/.//example.invalid",
  "/\\example.invalid",
  "/sign-in",
  "/api/auth/signout",
])("falls back to the account page for an unsafe destination %s", (path) => {
  expect(accountReturnPath(path)).toBe("/account");
});

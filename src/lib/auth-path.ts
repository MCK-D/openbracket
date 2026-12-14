export function accountReturnPath(value: string | string[] | undefined) {
  if (typeof value !== "string" || !value.startsWith("/")) return "/account";
  try {
    const origin = "https://openbracket.invalid";
    const url = new URL(value, origin);
    if (
      url.origin === origin &&
      !url.pathname.startsWith("//") &&
      !["/sign-in", "/register"].includes(url.pathname.replace(/\/$/, "")) &&
      !url.pathname.startsWith("/api/")
    )
      return url.pathname + url.search + url.hash;
  } catch {
    // Invalid redirect targets fall back to the account page.
  }
  return "/account";
}

export function accountEntryLink(
  path: "/sign-in" | "/register",
  callbackUrl: string,
) {
  return `${path}?${new URLSearchParams({ callbackUrl })}`;
}

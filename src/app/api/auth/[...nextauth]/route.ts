import { type NextRequest } from "next/server";
import { handlers } from "~/server/auth";
import { accountEntryLink, accountReturnPath } from "~/lib/auth-path";

export const { POST } = handlers;

export function GET(request: NextRequest) {
  const url = request.nextUrl;
  if (url.pathname === "/api/auth/signin")
    return new Response(null, {
      status: 307,
      headers: {
        Location: accountEntryLink(
          "/sign-in",
          accountReturnPath(url.searchParams.get("callbackUrl") ?? undefined),
        ),
      },
    });
  return handlers.GET(request);
}

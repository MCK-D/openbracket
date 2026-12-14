import { createHmac, randomInt } from "node:crypto";
import { isIP } from "node:net";
import { type PrismaClient } from "@prisma/client";
import { env } from "~/env";

const budgets = {
  signIn: { email: 10, ip: 30 },
  signUp: { email: 5, ip: 10 },
};

async function consume(
  db: PrismaClient,
  scope: string,
  value: string,
  limit: number,
) {
  const key = createHmac("sha256", env.AUTH_SECRET)
    .update(`auth-rate-limit:${scope}:${value}`)
    .digest("hex");
  const rows = await db.$queryRaw<{ key: string }[]>`
    INSERT INTO "AuthRateLimit" ("key", "attempts", "expiresAt")
    VALUES (${key}, 1, now() + interval '15 minutes')
    ON CONFLICT ("key") DO UPDATE SET
      "attempts" = CASE WHEN "AuthRateLimit"."expiresAt" <= now() THEN 1 ELSE "AuthRateLimit"."attempts" + 1 END,
      "expiresAt" = CASE WHEN "AuthRateLimit"."expiresAt" <= now() THEN EXCLUDED."expiresAt" ELSE "AuthRateLimit"."expiresAt" END
    WHERE "AuthRateLimit"."expiresAt" <= now() OR "AuthRateLimit"."attempts" < ${limit}
    RETURNING "key"
  `;
  return rows.length > 0;
}

export async function allowAuthenticationAttempt(
  db: PrismaClient,
  action: keyof typeof budgets,
  normalizedEmail: string,
  headers: Headers,
) {
  // Only trust the deployment platform's client IP. Self-hosted callers
  // still get the email limit without trusting a client-supplied header.
  const ip =
    process.env.VERCEL === "1"
      ? headers.get("x-vercel-forwarded-for")?.trim()
      : undefined;
  const budget = budgets[action];
  if (ip && isIP(ip) && !(await consume(db, `${action}:ip`, ip, budget.ip)))
    return false;
  const allowed = await consume(
    db,
    `${action}:email`,
    normalizedEmail,
    budget.email,
  );
  if (randomInt(100) === 0) {
    // Cleanup is bounded, and concurrent requests can skip rows already in use.
    await db.$executeRaw`
      DELETE FROM "AuthRateLimit" WHERE "key" IN (
        SELECT "key" FROM "AuthRateLimit"
        WHERE "expiresAt" <= now()
        ORDER BY "expiresAt" LIMIT 200 FOR UPDATE SKIP LOCKED
      )
    `;
  }
  return allowed;
}

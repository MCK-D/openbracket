import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "~/env";
import { connectors } from "~/server/connectors/production";
import { syncAndMaterialize } from "~/server/connectors/source-import";
import { db } from "~/server/db";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Sources refreshed per run; each takes up to a few dozen requests. */
const BATCH = 3;
const BUDGET_MS = 45_000;

function authorized(request: Request) {
  const secret = env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${secret}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** Refreshes the imported tournaments that have waited longest, within the function's time limit. */
export async function GET(request: Request) {
  if (!authorized(request))
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const startedAt = Date.now();
  const configured = connectors.list().map(({ id }) => id);
  const due = await db.sourceSync.findMany({
    where: {
      connectorId: { in: configured },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    orderBy: { fetchedAt: { sort: "asc", nulls: "first" } },
    take: BATCH,
    select: { connectorId: true, externalId: true },
  });

  const results: { externalId: string; status: string }[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUDGET_MS);
  try {
    for (const { connectorId, externalId } of due) {
      if (Date.now() - startedAt > BUDGET_MS) break;
      const outcome = await syncAndMaterialize(
        db,
        connectors,
        connectorId,
        externalId,
        {},
        controller.signal,
      );
      results.push({ externalId, status: outcome.status });
    }
  } finally {
    clearTimeout(timer);
  }
  return NextResponse.json({ checked: results.length, results });
}

import type { PrismaClient } from "@prisma/client";
import type { ConnectorErrorKind } from "./errors";
import { describeFreshness, type Freshness } from "./sync";

/** How current an imported tournament is; null for a tournament that did not come from a source. */
export async function loadSourceFreshness(
  db: PrismaClient,
  tournament: { connectorId: string | null; externalId: string | null },
): Promise<Freshness | null> {
  const { connectorId, externalId } = tournament;
  if (!connectorId || !externalId) return null;
  const sync = await db.sourceSync.findUnique({
    where: { connectorId_externalId: { connectorId, externalId } },
    select: { fetchedAt: true, nextAttemptAt: true, lastErrorKind: true },
  });
  if (!sync) return null;
  return describeFreshness(
    {
      fetchedAt: sync.fetchedAt?.toISOString() ?? null,
      nextAttemptAt: sync.nextAttemptAt?.toISOString() ?? null,
      lastErrorKind: sync.lastErrorKind as ConnectorErrorKind | null,
    },
    Date.now(),
  );
}

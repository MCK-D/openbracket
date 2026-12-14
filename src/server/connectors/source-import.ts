import type { PrismaClient } from "@prisma/client";
import { materializeSourceTournament } from "~/server/domain/source-tournament";
import type { ConnectorErrorKind } from "./errors";
import { createPrismaSyncStore } from "./prisma-store";
import type { ConnectorRegistry } from "./registry";
import {
  describeFreshness,
  syncSource,
  type Freshness,
  type SyncOptions,
  type SyncStatus,
} from "./sync";

export type SourceImportResult = {
  status: SyncStatus;
  /** Null when the source has never answered, so there is nothing to show yet. */
  tournamentId: string | null;
  error: ConnectorErrorKind | null;
  freshness: Freshness;
};

/**
 * Syncs one source through the durable store and mirrors a changed snapshot
 * into the local tournament. A failed or deferred sync leaves the tournament,
 * and the snapshot behind it, exactly as they were.
 */
export async function syncAndMaterialize(
  db: PrismaClient,
  registry: ConnectorRegistry,
  connectorId: string,
  externalId: string,
  options: SyncOptions = {},
  signal?: AbortSignal,
): Promise<SourceImportResult> {
  const connector = registry.get(connectorId);
  const store = createPrismaSyncStore(db);
  const outcome = await syncSource(
    connector,
    externalId,
    store,
    options,
    signal,
  );
  const record = outcome.record ?? (await store.get(connectorId, externalId));
  const now = (options.now ?? Date.now)();

  let tournamentId: string | null = null;
  if (record?.snapshot) {
    const existing = await db.tournament.findUnique({
      where: { connectorId_externalId: { connectorId, externalId } },
      select: { id: true },
    });
    tournamentId =
      outcome.status === "updated" || !existing
        ? await db.$transaction(
            (tx) =>
              materializeSourceTournament(tx, connector, record.snapshot!),
            { timeout: 25_000 },
          )
        : existing.id;
  }
  return {
    status: outcome.status,
    tournamentId,
    error: outcome.error ?? record?.lastErrorKind ?? null,
    freshness: describeFreshness(
      record ?? { fetchedAt: null, nextAttemptAt: null, lastErrorKind: null },
      now,
    ),
  };
}

/** Imports the tournament an administrator pointed at, or null when no connector claims the input. */
export async function importFromInput(
  db: PrismaClient,
  registry: ConnectorRegistry,
  input: string,
  signal?: AbortSignal,
): Promise<SourceImportResult | null> {
  const resolved = registry.resolve(input);
  if (!resolved) return null;
  return syncAndMaterialize(
    db,
    registry,
    resolved.connector.id,
    resolved.externalId,
    {},
    signal,
  );
}

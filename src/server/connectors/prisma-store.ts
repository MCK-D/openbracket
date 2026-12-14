import {
  Prisma,
  type PrismaClient,
  type SourceSync as SourceSyncRow,
} from "@prisma/client";
import type { ConnectorErrorKind } from "./errors";
import type { SyncRecord, SyncStore } from "./sync";
import type { SourceTournament } from "./types";

type Db = PrismaClient | Prisma.TransactionClient;

const iso = (date: Date | null) => (date ? date.toISOString() : null);

function toRecord(row: SourceSyncRow): SyncRecord {
  return {
    connectorId: row.connectorId,
    externalId: row.externalId,
    // Only this module writes the column, and only validated snapshots reach it.
    snapshot: row.snapshot as SourceTournament | null,
    fetchedAt: iso(row.fetchedAt),
    nextAttemptAt: iso(row.nextAttemptAt),
    consecutiveFailures: row.consecutiveFailures,
    lastErrorKind: row.lastErrorKind as ConnectorErrorKind | null,
    leaseUntil: iso(row.leaseUntil),
    contentHash: row.contentHash,
  };
}

/**
 * The durable `SyncStore`. A claim is one conditional UPDATE and a commit is
 * conditional on the lease the caller took, so two replicas never both win.
 */
export function createPrismaSyncStore(db: Db): SyncStore {
  return {
    async get(connectorId, externalId) {
      const row = await db.sourceSync.findUnique({
        where: { connectorId_externalId: { connectorId, externalId } },
      });
      return row ? toRecord(row) : null;
    },
    async claim(connectorId, externalId, nowIso, leaseUntilIso) {
      await db.sourceSync.createMany({
        data: [{ connectorId, externalId }],
        skipDuplicates: true,
      });
      const { count } = await db.sourceSync.updateMany({
        where: {
          connectorId,
          externalId,
          OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date(nowIso) } }],
        },
        data: { leaseUntil: new Date(leaseUntilIso) },
      });
      if (count === 0) return null;
      const row = await db.sourceSync.findUniqueOrThrow({
        where: { connectorId_externalId: { connectorId, externalId } },
      });
      return toRecord(row);
    },
    async commit(record, expectedLeaseUntil) {
      const { count } = await db.sourceSync.updateMany({
        where: {
          connectorId: record.connectorId,
          externalId: record.externalId,
          leaseUntil: new Date(expectedLeaseUntil),
        },
        data: {
          snapshot: record.snapshot
            ? (record.snapshot as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
          contentHash: record.contentHash,
          fetchedAt: record.fetchedAt ? new Date(record.fetchedAt) : null,
          nextAttemptAt: record.nextAttemptAt
            ? new Date(record.nextAttemptAt)
            : null,
          consecutiveFailures: record.consecutiveFailures,
          lastErrorKind: record.lastErrorKind,
          leaseUntil: record.leaseUntil ? new Date(record.leaseUntil) : null,
        },
      });
      return count === 1;
    },
  };
}

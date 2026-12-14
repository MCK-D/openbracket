import { createHash } from "node:crypto";
import { ConnectorError, type ConnectorErrorKind } from "./errors";
import type { SourceTournament, TournamentConnector } from "./types";

/** The cached state of one source tournament. Dates are ISO 8601 UTC strings. */
export type SyncRecord = {
  connectorId: string;
  externalId: string;
  /** The last successful snapshot, kept through every failure. */
  snapshot: SourceTournament | null;
  /** ISO of the last successful fetch */
  fetchedAt: string | null;
  /** ISO; do not call the source before this */
  nextAttemptAt: string | null;
  consecutiveFailures: number;
  lastErrorKind: ConnectorErrorKind | null;
  /** ISO; another worker holds the claim until then */
  leaseUntil: string | null;
  /** `contentHash` of the stored snapshot, for idempotency */
  contentHash: string | null;
};

export interface SyncStore {
  get(connectorId: string, externalId: string): Promise<SyncRecord | null>;
  /**
   * Atomically takes the lease if nobody holds an unexpired one, creating an empty record for an
   * unknown key. Returns the record to work on, or null when someone else holds it.
   */
  claim(
    connectorId: string,
    externalId: string,
    nowIso: string,
    leaseUntilIso: string,
  ): Promise<SyncRecord | null>;
  /**
   * Writes the outcome and releases the lease; compare-and-set on leaseUntil so a worker whose
   * lease expired and was taken over cannot overwrite. Returns false when it lost the lease.
   */
  commit(record: SyncRecord, expectedLeaseUntil: string): Promise<boolean>;
}

export type SyncStatus =
  "updated" | "unchanged" | "deferred" | "failed" | "busy";

export type SyncOutcome = {
  status: SyncStatus;
  /** The committed record; null when busy. */
  record: SyncRecord | null;
  error: ConnectorErrorKind | null;
};

export type SyncOptions = {
  now?: () => number;
  random?: () => number;
  leaseMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  minIntervalMs?: number;
};

export type ResolvedSyncOptions = Required<SyncOptions>;

export const DEFAULT_SYNC_OPTIONS: ResolvedSyncOptions = {
  now: () => Date.now(),
  random: () => Math.random(),
  leaseMs: 60_000,
  baseDelayMs: 30_000,
  maxDelayMs: 3_600_000,
  minIntervalMs: 30_000,
};

/** Spread of the jitter applied to the exponential backoff: +/-20%. */
const JITTER = 0.2;

export const DEFAULT_STALE_AFTER_MS = 15 * 60_000;

/**
 * Delay before the next attempt after `failures` consecutive failures. The exponential part
 * `base * 2^(failures - 1)` is capped at `maxDelayMs`, then jittered by +/-20% from `random` in
 * [0, 1) and never exceeds the cap. A source's Retry-After is never shortened by the jitter, but is
 * itself capped at `maxDelayMs` so a hostile value cannot park the source for days.
 */
export function nextDelayMs(
  failures: number,
  retryAfterMs: number | null,
  options: ResolvedSyncOptions,
  random: number,
): number {
  const exponential = Math.min(
    options.baseDelayMs * 2 ** (Math.max(1, failures) - 1),
    options.maxDelayMs,
  );
  const jittered = Math.min(
    exponential * (1 + (random * 2 - 1) * JITTER),
    options.maxDelayMs,
  );
  const retryAfter = Math.min(retryAfterMs ?? 0, options.maxDelayMs);
  return Math.round(Math.max(retryAfter, jittered));
}

export type Freshness = {
  state: "fresh" | "stale" | "never";
  fetchedAt: string | null;
  ageMs: number | null;
  retryAt: string | null;
  lastErrorKind: ConnectorErrorKind | null;
};

export function describeFreshness(
  record: Pick<SyncRecord, "fetchedAt" | "nextAttemptAt" | "lastErrorKind">,
  nowMs: number,
  staleAfterMs: number = DEFAULT_STALE_AFTER_MS,
): Freshness {
  const retryAt =
    record.nextAttemptAt !== null && Date.parse(record.nextAttemptAt) > nowMs
      ? record.nextAttemptAt
      : null;
  const ageMs =
    record.fetchedAt === null ? null : nowMs - Date.parse(record.fetchedAt);
  const state =
    ageMs === null
      ? "never"
      : ageMs > staleAfterMs || record.lastErrorKind !== null
        ? "stale"
        : "fresh";
  return {
    state,
    fetchedAt: record.fetchedAt,
    ageMs,
    retryAt,
    lastErrorKind: record.lastErrorKind,
  };
}

/** Deterministic SHA-256 of a snapshot: object key order is ignored, array order is not. */
export function contentHash(snapshot: SourceTournament): string {
  const canonical = JSON.stringify(snapshot, (_key, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : value,
  );
  return createHash("sha256").update(canonical).digest("hex");
}

/** A store for tests and single-process use: claims are atomic because they never await. */
export function createMemorySyncStore(): SyncStore {
  const records = new Map<string, SyncRecord>();
  const keyOf = (connectorId: string, externalId: string) =>
    JSON.stringify([connectorId, externalId]);

  return {
    async get(connectorId, externalId) {
      const record = records.get(keyOf(connectorId, externalId));
      return record ? structuredClone(record) : null;
    },
    async claim(connectorId, externalId, nowIso, leaseUntilIso) {
      const key = keyOf(connectorId, externalId);
      const current = records.get(key);
      if (
        current?.leaseUntil != null &&
        Date.parse(current.leaseUntil) > Date.parse(nowIso)
      )
        return null;
      const claimed: SyncRecord = {
        ...(current ?? {
          connectorId,
          externalId,
          snapshot: null,
          fetchedAt: null,
          nextAttemptAt: null,
          consecutiveFailures: 0,
          lastErrorKind: null,
          contentHash: null,
        }),
        leaseUntil: leaseUntilIso,
      };
      records.set(key, claimed);
      return structuredClone(claimed);
    },
    async commit(record, expectedLeaseUntil) {
      const key = keyOf(record.connectorId, record.externalId);
      if (records.get(key)?.leaseUntil !== expectedLeaseUntil) return false;
      records.set(key, structuredClone({ ...record, leaseUntil: null }));
      return true;
    },
  };
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * Fetches one source tournament unless its backoff or minimum interval says to wait, and caches
 * the result. Only one worker syncs a key at a time; a failure never erases the cached snapshot.
 */
export async function syncSource(
  connector: TournamentConnector,
  externalId: string,
  store: SyncStore,
  options: SyncOptions = {},
  signal?: AbortSignal,
): Promise<SyncOutcome> {
  const resolved: ResolvedSyncOptions = { ...DEFAULT_SYNC_OPTIONS, ...options };
  const claimedAt = resolved.now();
  const lease = iso(claimedAt + resolved.leaseMs);
  const claimed = await store.claim(
    connector.id,
    externalId,
    iso(claimedAt),
    lease,
  );
  if (!claimed) return { status: "busy", record: null, error: null };

  async function finish(
    status: Exclude<SyncStatus, "busy">,
    record: SyncRecord,
    error: ConnectorErrorKind | null,
  ): Promise<SyncOutcome> {
    const released = { ...record, leaseUntil: null };
    return (await store.commit(released, lease))
      ? { status, record: released, error }
      : { status: "busy", record: null, error: null };
  }

  const waitUntil = Math.max(
    claimed.nextAttemptAt === null ? 0 : Date.parse(claimed.nextAttemptAt),
    claimed.fetchedAt === null
      ? 0
      : Date.parse(claimed.fetchedAt) + resolved.minIntervalMs,
  );
  if (waitUntil > claimedAt) return finish("deferred", claimed, null);

  let snapshot: SourceTournament;
  try {
    snapshot = await connector.fetchTournament(externalId, signal);
  } catch (caught) {
    const error =
      caught instanceof ConnectorError
        ? caught
        : new ConnectorError(
            signal?.aborted ? "aborted" : "unavailable",
            "The source failed unexpectedly.",
          );
    if (error.kind === "aborted") return finish("failed", claimed, "aborted");
    const failures = claimed.consecutiveFailures + 1;
    const delay = error.transient
      ? nextDelayMs(failures, error.retryAfterMs, resolved, resolved.random())
      : resolved.maxDelayMs;
    return finish(
      "failed",
      {
        ...claimed,
        consecutiveFailures: failures,
        lastErrorKind: error.kind,
        nextAttemptAt: iso(resolved.now() + delay),
      },
      error.kind,
    );
  }

  const hash = contentHash(snapshot);
  const unchanged = hash === claimed.contentHash;
  return finish(
    unchanged ? "unchanged" : "updated",
    {
      ...claimed,
      snapshot: unchanged ? claimed.snapshot : snapshot,
      contentHash: hash,
      fetchedAt: iso(resolved.now()),
      nextAttemptAt: null,
      consecutiveFailures: 0,
      lastErrorKind: null,
    },
    null,
  );
}

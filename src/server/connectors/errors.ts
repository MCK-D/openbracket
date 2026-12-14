export type ConnectorErrorKind =
  | "not_found"
  | "unauthorized"
  | "rate_limited"
  | "unavailable"
  | "malformed"
  | "aborted";

/** A source failure. Its message is a safe sentence: never a token or an upstream body. */
export class ConnectorError extends Error {
  readonly kind: ConnectorErrorKind;
  /** How long the source asked to wait before the next request: null or a finite number >= 0. */
  readonly retryAfterMs: number | null;
  /** Retrying later can succeed without any change: true for rate_limited and unavailable only. */
  readonly transient: boolean;

  constructor(
    kind: ConnectorErrorKind,
    message: string,
    options: { retryAfterMs?: number | null; cause?: unknown } = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    const wait = options.retryAfterMs;
    this.name = "ConnectorError";
    this.kind = kind;
    this.retryAfterMs =
      typeof wait === "number" && Number.isFinite(wait)
        ? Math.max(0, wait)
        : null;
    this.transient = kind === "rate_limited" || kind === "unavailable";
  }
}

/**
 * Reads a Retry-After header in milliseconds: delta-seconds, or an HTTP-date in the IMF-fixdate
 * form servers must send (0 once it has passed). Null when absent or unreadable, including the
 * obsolete date forms, so the caller's own backoff applies.
 */
export function parseRetryAfter(
  header: string | null,
  nowMs: number,
): number | null {
  const value = header?.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const ms = Number(value) * 1000;
    return Number.isFinite(ms) ? ms : null;
  }
  // Date.parse also reads local-time and malformed shapes; only the exact form toUTCString writes is an IMF-fixdate.
  const date = Date.parse(value);
  if (Number.isNaN(date) || new Date(date).toUTCString() !== value) return null;
  return Math.max(0, date - nowMs);
}

import { canReplayFrom, type TournamentEventRecord } from "./tournament-events";

/** What the stream needs from storage; the route backs it with Prisma, tests with arrays. */
export type EventSource = {
  /** The tournament's current revision, or null when it no longer exists. */
  revision(): Promise<number | null>;
  /** Events with `seq` greater than `after`, oldest first, at most `limit`. */
  after(after: number, limit: number): Promise<TournamentEventRecord[]>;
};

export type EventStreamOptions = {
  source: EventSource;
  /** Last event the client has: the `Last-Event-ID` header, or `?after=` on the first connection. */
  after: number | null;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pollMs?: number;
  /**
   * A serverless function cannot hold a connection open indefinitely, so the
   * stream ends politely and the browser's EventSource reconnects with its
   * last event id. Nothing is lost across the gap: the log is replayed.
   */
  maxMs?: number;
  heartbeatMs?: number;
};

export const EVENT_STREAM_DEFAULTS = {
  pollMs: 2_000,
  maxMs: 25_000,
  heartbeatMs: 10_000,
  retryMs: 3_000,
  batch: 100,
} as const;

const encoder = new TextEncoder();

/** One Server-Sent Event frame. Newlines in data are impossible: it is always one JSON line. */
export function frame(event: string, data: unknown, id?: number): Uint8Array {
  return encoder.encode(
    `${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
  );
}

function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  // The project's TypeScript lib is ES2022, which has no Promise.withResolvers.
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Streams a tournament's change log as Server-Sent Events.
 *
 * - A first visit (`after` null) hears `ready` with the current revision and no
 *   history: the page it rendered is already current.
 * - A reconnect replays every event after `after`, in order, each with its
 *   `seq` as the SSE id, so the browser resumes from the last one it received.
 * - A client too far behind, or ahead of the tournament, gets `reset` with the
 *   current revision and must reload its state.
 * - Events are sent at most once per connection, so a consumer that remembers
 *   the highest `seq` it applied never applies one twice.
 */
export function createEventStream(options: EventStreamOptions) {
  const {
    source,
    signal,
    now = Date.now,
    sleep = sleepUnlessAborted,
    pollMs = EVENT_STREAM_DEFAULTS.pollMs,
    maxMs = EVENT_STREAM_DEFAULTS.maxMs,
    heartbeatMs = EVENT_STREAM_DEFAULTS.heartbeatMs,
  } = options;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const started = now();
      let lastSend = started;
      const send = (chunk: Uint8Array) => {
        controller.enqueue(chunk);
        lastSend = now();
      };
      try {
        controller.enqueue(
          encoder.encode(`retry: ${EVENT_STREAM_DEFAULTS.retryMs}\n\n`),
        );
        const revision = await source.revision();
        if (revision === null) {
          send(frame("closed", { reason: "not_found" }));
          return;
        }
        let cursor = options.after;
        if (cursor === null) {
          send(frame("ready", { revision }, revision));
          cursor = revision;
        } else if (!canReplayFrom(cursor, revision)) {
          send(frame("reset", { revision }, revision));
          cursor = revision;
        }

        while (!signal?.aborted && now() - started < maxMs) {
          const events = await source.after(
            cursor,
            EVENT_STREAM_DEFAULTS.batch,
          );
          for (const event of events) {
            send(
              frame(
                event.type,
                {
                  ...(event.payload as Record<string, unknown>),
                  seq: event.seq,
                  type: event.type,
                  at: event.createdAt.toISOString(),
                },
                event.seq,
              ),
            );
            cursor = event.seq;
          }
          // A full batch means more is waiting: drain it before sleeping.
          if (events.length === EVENT_STREAM_DEFAULTS.batch) continue;
          if (now() - lastSend >= heartbeatMs)
            send(encoder.encode(": keep-alive\n\n"));
          await sleep(pollMs, signal);
        }
      } catch {
        // The route already answered 200; tell the client to reconnect rather than leak the error.
        try {
          controller.enqueue(frame("closed", { reason: "unavailable" }));
        } catch {
          /* the client is gone */
        }
      } finally {
        try {
          controller.close();
        } catch {
          /* already closed by an abort */
        }
      }
    },
  });
}

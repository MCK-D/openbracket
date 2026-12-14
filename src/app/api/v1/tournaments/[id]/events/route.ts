import { auth } from "~/server/auth";
import { db } from "~/server/db";
import {
  createEventStream,
  type EventSource,
} from "~/server/domain/event-stream";

export const dynamic = "force-dynamic";
// The stream ends before this and the browser reconnects; see createEventStream.
export const maxDuration = 30;

const SEQ = /^\d{1,9}$/;

function parseCursor(request: Request): number | null {
  // The browser sets Last-Event-ID itself on a reconnect; `?after=` serves the first connection.
  const value =
    request.headers.get("last-event-id") ??
    new URL(request.url).searchParams.get("after");
  return value !== null && SEQ.test(value) ? Number(value) : null;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  try {
    const session = await auth();
    // Invite-only tournaments are visible to administrators only, as on the tournament page.
    const tournament = await db.tournament.findFirst({
      where: {
        id,
        entryMode: { not: null },
        ...(session?.user.role === "ADMIN" ? {} : { visibility: "PUBLIC" }),
      },
      select: { id: true },
    });
    if (!tournament)
      return Response.json({ error: "Tournament not found." }, { status: 404 });

    const source: EventSource = {
      revision: async () =>
        (
          await db.tournament.findUnique({
            where: { id },
            select: { revision: true },
          })
        )?.revision ?? null,
      after: (after, limit) =>
        db.tournamentEvent.findMany({
          where: { tournamentId: id, seq: { gt: after } },
          orderBy: { seq: "asc" },
          take: limit,
          select: { seq: true, type: true, payload: true, createdAt: true },
        }),
    };
    return new Response(
      createEventStream({
        source,
        after: parseCursor(request),
        signal: request.signal,
      }),
      {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-transform",
          "X-Accel-Buffering": "no",
        },
      },
    );
  } catch {
    return Response.json(
      { error: "Live updates are temporarily unavailable." },
      { status: 503 },
    );
  }
}

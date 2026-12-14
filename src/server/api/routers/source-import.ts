import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminProcedure, createTRPCRouter } from "~/server/api/trpc";
import type { ConnectorErrorKind } from "~/server/connectors/errors";
import {
  importFromInput,
  syncAndMaterialize,
  type SourceImportResult,
} from "~/server/connectors/source-import";

const FAILURES: Record<
  ConnectorErrorKind,
  { code: TRPCError["code"]; message: string }
> = {
  not_found: {
    code: "NOT_FOUND",
    message: "The source has no public tournament at that link.",
  },
  unauthorized: {
    code: "INTERNAL_SERVER_ERROR",
    message: "The source refused our access token. Check the server setup.",
  },
  rate_limited: {
    code: "TOO_MANY_REQUESTS",
    message: "The source is limiting requests. Try again in a few minutes.",
  },
  unavailable: {
    code: "SERVICE_UNAVAILABLE",
    message: "The source is not answering. Try again later.",
  },
  malformed: {
    code: "BAD_GATEWAY",
    message: "The source sent data we could not understand.",
  },
  aborted: {
    code: "CLIENT_CLOSED_REQUEST",
    message: "The request was cancelled.",
  },
};

/** What the administrator sees: a snapshot to show, or the reason there is none yet. */
function outcomeOrThrow(result: SourceImportResult) {
  if (result.tournamentId === null) {
    if (result.status === "busy")
      throw new TRPCError({
        code: "CONFLICT",
        message: "Another import of this tournament is running. Try again.",
      });
    const failure = FAILURES[result.error ?? "unavailable"];
    throw new TRPCError(failure);
  }
  return {
    tournamentId: result.tournamentId,
    status: result.status,
    freshness: result.freshness,
  };
}

/**
 * The registry reads the environment (the start.gg token) when it is first
 * loaded, so it is loaded on first use rather than with every importer of the
 * app router.
 */
async function loadConnectors() {
  return (await import("~/server/connectors/production")).connectors;
}

export const sourceImportRouter = createTRPCRouter({
  /** The sources this deployment can import from. */
  sources: adminProcedure.query(async () =>
    (await loadConnectors()).list().map(({ id, name }) => ({ id, name })),
  ),
  /** Imports (or refreshes) a tournament from a link. The copy is read-only. */
  importFromLink: adminProcedure
    .input(z.object({ input: z.string().trim().min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      const connectors = await loadConnectors();
      const result = await importFromInput(ctx.db, connectors, input.input);
      if (!result)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            connectors.list().length === 0
              ? "No import source is configured."
              : "That link is not from a supported source.",
        });
      return outcomeOrThrow(result);
    }),
  /** Asks the source again now; it still honours backoff and the minimum interval. */
  refresh: adminProcedure
    .input(z.object({ tournamentId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const connectors = await loadConnectors();
      const tournament = await ctx.db.tournament.findUnique({
        where: { id: input.tournamentId },
        select: { connectorId: true, externalId: true },
      });
      if (!tournament?.connectorId || !tournament.externalId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This tournament was not imported from a source.",
        });
      const { connectorId } = tournament;
      if (!connectors.list().some(({ id }) => id === connectorId))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This tournament's source is no longer configured.",
        });
      return outcomeOrThrow(
        await syncAndMaterialize(
          ctx.db,
          connectors,
          connectorId,
          tournament.externalId,
        ),
      );
    }),
});

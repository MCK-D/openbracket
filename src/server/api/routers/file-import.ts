import { type Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminProcedure, createTRPCRouter } from "~/server/api/trpc";
import {
  IMPORT_FORMATS,
  IMPORT_LIMITS,
  parseEntrantImport,
  parseResultImport,
  type RowError,
} from "~/server/domain/imports";
import { bracketRelations } from "~/server/domain/tournament-bracket";
import {
  importEntrants,
  importResults,
  reverseImport,
  type EntrantPlan,
  type ImportUndo,
  type ResultPlan,
} from "~/server/domain/tournament-import";

const id = z.string().min(1).max(100);
const source = z.object({
  tournamentId: id,
  kind: z.enum(["ENTRANTS", "RESULTS"]),
  format: z.enum(IMPORT_FORMATS),
  // Characters, not bytes: the parser measures the UTF-8 size itself and reports it per file.
  text: z.string().max(IMPORT_LIMITS.maxBytes * 4),
});
type ImportSource = z.infer<typeof source>;

/** What an administrator sees before confirming. Nothing is stored by a preview. */
export type ImportPreviewResult =
  | { kind: "ENTRANTS"; ok: boolean; errors: RowError[]; plan: EntrantPlan[] }
  | { kind: "RESULTS"; ok: boolean; errors: RowError[]; plan: ResultPlan[] };

type Executed = { preview: ImportPreviewResult; undo: ImportUndo | null };

// A results file replays up to 256 scores through the bracket, each with a few queries.
const TRANSACTION = { maxWait: 5_000, timeout: 25_000 } as const;

/** Thrown to roll a preview back while still carrying its result out of the transaction. */
class PreviewRollback extends Error {
  constructor(readonly result: ImportPreviewResult) {
    super("Preview finished.");
  }
}

async function loadImportable(
  tx: Prisma.TransactionClient,
  tournamentId: string,
) {
  const tournament = await tx.tournament.findUnique({
    where: { id: tournamentId },
    include: bracketRelations,
  });
  if (!tournament) throw new TRPCError({ code: "NOT_FOUND" });
  if (!tournament.entryMode)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Bracket management is not enabled for this tournament.",
    });
  return tournament;
}

/**
 * Parses and runs an import inside the caller's transaction. A preview and a
 * real import share this code, so the preview cannot promise what the import
 * would then refuse.
 */
async function execute(
  tx: Prisma.TransactionClient,
  input: ImportSource,
): Promise<Executed> {
  if (input.kind === "ENTRANTS") {
    const parsed = parseEntrantImport(input.format, input.text);
    if (!parsed.ok)
      return {
        preview: {
          kind: "ENTRANTS",
          ok: false,
          errors: parsed.errors,
          plan: [],
        },
        undo: null,
      };
    const outcome = await importEntrants(
      tx,
      await loadImportable(tx, input.tournamentId),
      parsed.rows,
    );
    return outcome.ok
      ? {
          preview: {
            kind: "ENTRANTS",
            ok: true,
            errors: [],
            plan: outcome.plan,
          },
          undo: outcome.undo,
        }
      : {
          preview: {
            kind: "ENTRANTS",
            ok: false,
            errors: outcome.errors,
            plan: [],
          },
          undo: null,
        };
  }
  const parsed = parseResultImport(input.format, input.text);
  if (!parsed.ok)
    return {
      preview: { kind: "RESULTS", ok: false, errors: parsed.errors, plan: [] },
      undo: null,
    };
  const outcome = await importResults(
    tx,
    await loadImportable(tx, input.tournamentId),
    parsed.rows,
  );
  return outcome.ok
    ? {
        preview: { kind: "RESULTS", ok: true, errors: [], plan: outcome.plan },
        undo: outcome.undo,
      }
    : {
        preview: {
          kind: "RESULTS",
          ok: false,
          errors: outcome.errors,
          plan: [],
        },
        undo: null,
      };
}

export const fileImportRouter = createTRPCRouter({
  /** Validates and simulates a file against the live tournament, then rolls everything back. */
  preview: adminProcedure.input(source).mutation(async ({ ctx, input }) => {
    try {
      await ctx.db.$transaction(async (tx) => {
        throw new PreviewRollback((await execute(tx, input)).preview);
      }, TRANSACTION);
    } catch (error) {
      if (error instanceof PreviewRollback) return error.result;
      throw error;
    }
    throw new Error("A preview always ends in a rollback.");
  }),

  confirm: adminProcedure
    .input(source.extend({ revision: z.number().int().nonnegative() }))
    .mutation(({ ctx, input }) =>
      ctx.db.$transaction(async (tx) => {
        // Same revision gate as every other organizer edit: a stale page cannot import over newer changes.
        const locked = await tx.tournament.updateMany({
          where: {
            id: input.tournamentId,
            revision: input.revision,
            entryMode: { not: null },
          },
          data: { revision: { increment: 1 } },
        });
        if (!locked.count)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This tournament changed. Reloaded the latest tournament. Please try again.",
          });

        const { preview, undo } = await execute(tx, input);
        if (!preview.ok || !undo) {
          const first = preview.errors[0];
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: first
              ? `${first.line ? `Line ${first.line}: ` : ""}${first.message}`
              : "The file has no importable rows.",
          });
        }

        const batch = await tx.importBatch.create({
          data: {
            tournamentId: input.tournamentId,
            kind: input.kind,
            format: input.format,
            actorId: ctx.session.user.id,
            rowCount: preview.plan.length,
            revisionAfter: input.revision + 1,
            undo: undo as unknown as Prisma.InputJsonValue,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: ctx.session.user.id,
            action: `tournament.import_${input.kind.toLowerCase()}`,
            entityId: input.tournamentId,
          },
        });
        return { batchId: batch.id, preview };
      }, TRANSACTION),
    ),

  /** Reverses the latest import. Refused once anything else has changed the tournament. */
  undo: adminProcedure
    .input(z.object({ batchId: id }))
    .mutation(({ ctx, input }) =>
      ctx.db.$transaction(async (tx) => {
        const batch = await tx.importBatch.findUnique({
          where: { id: input.batchId },
        });
        if (!batch) throw new TRPCError({ code: "NOT_FOUND" });
        if (batch.undoneAt)
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This import was already undone.",
          });
        // Every organizer edit and import bumps the revision, so a match proves nothing happened since.
        const locked = await tx.tournament.updateMany({
          where: { id: batch.tournamentId, revision: batch.revisionAfter },
          data: { revision: { increment: 1 } },
        });
        if (!locked.count)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "The tournament changed after this import, so it can no longer be undone.",
          });
        await reverseImport(
          tx,
          batch.tournamentId,
          batch.undo as unknown as ImportUndo,
        );
        await tx.importBatch.update({
          where: { id: batch.id },
          data: { undoneAt: new Date() },
        });
        await tx.auditLog.create({
          data: {
            actorId: ctx.session.user.id,
            action: "tournament.import_undone",
            entityId: batch.tournamentId,
          },
        });
      }, TRANSACTION),
    ),

  /** Imports of one tournament, newest first, with whether each can still be undone. */
  list: adminProcedure
    .input(z.object({ tournamentId: id }))
    .query(async ({ ctx, input }) => {
      const [tournament, batches] = await Promise.all([
        ctx.db.tournament.findUnique({
          where: { id: input.tournamentId },
          select: { revision: true },
        }),
        ctx.db.importBatch.findMany({
          where: { tournamentId: input.tournamentId },
          orderBy: { createdAt: "desc" },
          take: 20,
          select: {
            id: true,
            kind: true,
            format: true,
            rowCount: true,
            createdAt: true,
            undoneAt: true,
            revisionAfter: true,
          },
        }),
      ]);
      if (!tournament) throw new TRPCError({ code: "NOT_FOUND" });
      return batches.map(({ revisionAfter, ...batch }) => ({
        ...batch,
        canUndo: !batch.undoneAt && revisionAfter === tournament.revision,
      }));
    }),
});

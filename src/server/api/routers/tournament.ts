import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  adminProcedure,
  createTRPCRouter,
  publicProcedure,
} from "~/server/api/trpc";
import {
  bracketRelations,
  saveBracketScore,
} from "~/server/domain/tournament-bracket";
import {
  appendTournamentEvent,
  type TournamentEventData,
  type TournamentEventType,
} from "~/server/domain/tournament-events";

const id = z.string().min(1).max(100);
const nickname = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "Use visible characters only.");
const score = z.number().int().min(0).max(3);
const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("addEntrant"), name: nickname }),
  z.object({ type: z.literal("removeEntrant"), entrantId: id }),
  z.object({ type: z.literal("addPlayer"), entrantId: id, name: nickname }),
  z.object({ type: z.literal("removePlayer"), entrantId: id, name: nickname }),
  z.object({ type: z.literal("swap"), from: id, to: id }),
  z.object({ type: z.literal("start") }),
  z.object({
    type: z.literal("score"),
    matchId: id,
    score: z.tuple([score, score]),
  }),
]);

const badRequest = (message: string) =>
  new TRPCError({ code: "BAD_REQUEST", message });
const normalized = (name: string) => name.normalize("NFKC").toLowerCase();

export const tournamentRouter = createTRPCRouter({
  list: publicProcedure.query(({ ctx }) =>
    ctx.db.tournament.findMany({
      where: { visibility: "PUBLIC" },
      orderBy: { startsAt: "asc" },
      select: {
        id: true,
        name: true,
        game: true,
        format: true,
        status: true,
        startsAt: true,
        sourceUrl: true,
      },
      take: 100,
    }),
  ),
  create: adminProcedure
    .input(
      z
        .object({
          name: z.string().trim().min(3).max(100),
          game: z.string().trim().min(1).max(80),
          format: z.enum([
            "SINGLE_ELIMINATION",
            "DOUBLE_ELIMINATION",
            "ROUND_ROBIN",
            "SWISS",
            "FFA",
          ]),
          startsAt: z
            .date()
            .refine(
              (date) => date > new Date(),
              "Start time must be in the future.",
            ),
          endsAt: z.date().optional(),
          visibility: z.enum(["PUBLIC", "INVITE_ONLY"]).optional(),
          entryMode: z.enum(["SOLO", "TEAM"]).optional(),
          capacity: z.number().int().min(2).max(64).optional(),
          rosterMin: z.number().int().min(1).max(16).optional(),
          rosterMax: z.number().int().min(1).max(16).optional(),
          bestOf: z
            .union([z.literal(1), z.literal(3), z.literal(5)])
            .optional(),
          timezone: z
            .string()
            .max(80)
            .refine((zone) => {
              try {
                new Intl.DateTimeFormat("en", { timeZone: zone });
                return true;
              } catch {
                return false;
              }
            }, "Choose a valid timezone.")
            .optional(),
          location: z.enum(["ONLINE", "IN_PERSON", "MIXED"]).optional(),
          venue: z.string().trim().max(200).optional(),
          description: z.string().trim().max(2000).optional(),
          rules: z.string().trim().max(4000).optional(),
        })
        .superRefine((input, ctx) => {
          if (input.endsAt && input.endsAt <= input.startsAt)
            ctx.addIssue({
              code: "custom",
              path: ["endsAt"],
              message: "Scheduled end must follow the start.",
            });
          if (
            input.entryMode &&
            input.format !== "SINGLE_ELIMINATION" &&
            input.format !== "DOUBLE_ELIMINATION"
          )
            ctx.addIssue({
              code: "custom",
              path: ["format"],
              message: "Choose an elimination format for bracket management.",
            });
          if (
            input.entryMode === "TEAM" &&
            (input.rosterMin ?? 1) > (input.rosterMax ?? 8)
          )
            ctx.addIssue({
              code: "custom",
              path: ["rosterMax"],
              message: "Maximum roster size must be at least the minimum.",
            });
          if (
            (input.location === "IN_PERSON" || input.location === "MIXED") &&
            !input.venue
          )
            ctx.addIssue({
              code: "custom",
              path: ["venue"],
              message: "Enter the venue for this tournament.",
            });
        }),
    )
    .mutation(async ({ ctx, input }) =>
      ctx.db.$transaction(async (tx) => {
        const tournament = await tx.tournament.create({ data: input });
        await tx.auditLog.create({
          data: {
            actorId: ctx.session.user.id,
            action: "tournament.created",
            entityId: tournament.id,
          },
        });
        return tournament;
      }),
    ),
  manage: adminProcedure
    .input(
      z.object({
        tournamentId: id,
        revision: z.number().int().nonnegative(),
        action,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.db.$transaction(async (tx) => {
        const { tournamentId, revision, action } = input;
        // The conditional update locks this tournament and rejects stale edits before touching its roster or scores.
        const updated = await tx.tournament.updateMany({
          where: { id: tournamentId, revision, entryMode: { not: null } },
          data: { revision: { increment: 1 } },
        });
        if (!updated.count)
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This tournament changed. Reloaded the latest tournament. Please try again.",
          });

        const tournament = await tx.tournament.findUniqueOrThrow({
          where: { id: tournamentId },
          include: bracketRelations,
        });
        const draft =
          tournament.status === "DRAFT" || tournament.status === "REGISTRATION";
        if (action.type === "score" ? draft : !draft)
          throw badRequest(
            draft
              ? "Start the tournament before entering scores."
              : "The bracket and roster are locked after start.",
          );

        const entrant = (entrantId: string) => {
          const result = tournament.entrants.find(({ id }) => id === entrantId);
          if (!result)
            throw badRequest("Choose an entrant in this tournament.");
          return result;
        };
        let auditAction: string = action.type;
        let invalidated: string[] = [];
        let event: { type: TournamentEventType; data: TournamentEventData } = {
          type: "roster.changed",
          data: { change: action.type },
        };
        const entrants = tournament.entrants;

        switch (action.type) {
          case "addEntrant": {
            if (entrants.length >= tournament.capacity)
              throw badRequest("The tournament is full.");
            if (
              entrants.some(
                ({ name }) => normalized(name) === normalized(action.name),
              )
            )
              throw badRequest("That entrant name is already in use.");
            await tx.tournamentEntrant.create({
              data: {
                tournamentId,
                name: action.name,
                seed: (entrants.at(-1)?.seed ?? 0) + 1,
              },
            });
            break;
          }
          case "removeEntrant":
            await tx.tournamentEntrant.delete({
              where: { id: entrant(action.entrantId).id },
            });
            break;
          case "addPlayer":
          case "removePlayer": {
            if (tournament.entryMode !== "TEAM")
              throw badRequest("Only teams have rosters.");
            const team = entrant(action.entrantId);
            const player = normalized(action.name);
            if (action.type === "addPlayer") {
              if (team.players.length >= tournament.rosterMax)
                throw badRequest("This team's roster is full.");
              if (
                entrants.some(({ players }) =>
                  players.some((name) => normalized(name) === player),
                )
              )
                throw badRequest("That nickname is already on a team.");
            }
            await tx.tournamentEntrant.update({
              where: { id: team.id },
              data: {
                players:
                  action.type === "addPlayer"
                    ? [...team.players, action.name]
                    : team.players.filter(
                        (name) => normalized(name) !== player,
                      ),
              },
            });
            break;
          }
          case "swap": {
            const from = entrant(action.from);
            const to = entrant(action.to);
            if (from.id === to.id) break;
            await tx.tournamentEntrant.update({
              where: { id: from.id },
              data: { seed: 0 },
            });
            await tx.tournamentEntrant.update({
              where: { id: to.id },
              data: { seed: from.seed },
            });
            await tx.tournamentEntrant.update({
              where: { id: from.id },
              data: { seed: to.seed },
            });
            break;
          }
          case "start":
            if (entrants.length < 2)
              throw badRequest("Add at least two entrants before starting.");
            if (
              tournament.entryMode === "TEAM" &&
              entrants.some(
                ({ players }) =>
                  players.length < tournament.rosterMin ||
                  players.length > tournament.rosterMax,
              )
            )
              throw badRequest(
                `Each team needs ${tournament.rosterMin}–${tournament.rosterMax} players before starting.`,
              );
            await tx.tournament.update({
              where: { id: tournamentId },
              data: { status: "LIVE" },
            });
            event = { type: "tournament.started", data: {} };
            break;
          case "score": {
            const result = await saveBracketScore(
              tx,
              tournament,
              action.matchId,
              action.score,
            );
            if (!result) return { invalidated };
            auditAction = result.corrected
              ? "score_corrected"
              : "score_recorded";
            invalidated = result.invalidated;
            event = {
              type: "match.scored",
              data: {
                matchId: action.matchId,
                score: action.score,
                corrected: result.corrected,
                invalidated: result.invalidated,
                complete: result.complete,
              },
            };
            break;
          }
        }
        await tx.auditLog.create({
          data: {
            actorId: ctx.session.user.id,
            action: `tournament.${auditAction}`,
            entityId: tournamentId,
          },
        });
        // The revision this edit just took is the event's sequence number.
        await appendTournamentEvent(
          tx,
          tournamentId,
          revision + 1,
          event.type,
          event.data,
        );
        return { invalidated };
      }),
    ),
});

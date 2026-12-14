import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  adminProcedure,
  createTRPCRouter,
  publicProcedure,
} from "~/server/api/trpc";
import {
  GAME_CATEGORIES,
  normalizeName,
  STAT_SCOPES,
  STAT_TYPES,
  validateStatDefinition,
} from "~/server/domain/games";

/** Catalog size limits keep every game page and import preview bounded. */
const LIMITS = { characters: 200, maps: 100, stats: 50 } as const;

const id = z.string().min(1).max(100);
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "Use visible characters only.");
const category = z.enum(GAME_CATEGORIES);
const description = z.string().trim().max(1000);

const statInput = z
  .object({
    key: z.string().max(40),
    label: z.string().trim().min(1).max(60),
    type: z.enum(STAT_TYPES),
    scope: z.enum(STAT_SCOPES),
    min: z.number().nullable().optional(),
    max: z.number().nullable().optional(),
    options: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    required: z.boolean().optional(),
  })
  .superRefine((stat, ctx) => {
    for (const issue of validateStatDefinition(stat))
      ctx.addIssue({
        code: "custom",
        path: [issue.path],
        message: issue.message,
      });
  });
type StatInput = z.infer<typeof statInput>;

const action = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("updateDetails"),
    name: label.optional(),
    category: category.optional(),
    description: description.optional(),
  }),
  z.object({ type: z.literal("addCharacter"), name: label }),
  z.object({ type: z.literal("removeCharacter"), characterId: id }),
  z.object({ type: z.literal("addMap"), name: label }),
  z.object({ type: z.literal("removeMap"), mapId: id }),
  z.object({ type: z.literal("addStat"), stat: statInput }),
  z.object({
    type: z.literal("updateStat"),
    statId: id,
    label: z.string().trim().min(1).max(60).optional(),
    required: z.boolean().optional(),
  }),
  z.object({ type: z.literal("retireStat"), statId: id }),
]);

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}

/** Two administrators adding the same name at once: the database constraint decides, the loser gets a clear conflict. */
async function uniqueOrConflict<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error))
      throw new TRPCError({
        code: "CONFLICT",
        message: "That name or key is already used in this game.",
      });
    throw error;
  }
}

const statData = (stat: StatInput) => ({
  key: stat.key,
  label: stat.label,
  type: stat.type,
  scope: stat.scope,
  min: stat.min ?? null,
  max: stat.max ?? null,
  options: stat.options ?? [],
  required: stat.required ?? false,
});

export const gameRouter = createTRPCRouter({
  list: publicProcedure.query(({ ctx }) =>
    ctx.db.game.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, category: true, description: true },
      take: 200,
    }),
  ),
  get: publicProcedure
    .input(z.object({ gameId: id }))
    .query(async ({ ctx, input }) => {
      const game = await ctx.db.game.findUnique({
        where: { id: input.gameId },
        include: {
          characters: { orderBy: { name: "asc" } },
          maps: { orderBy: { name: "asc" } },
          stats: { orderBy: { key: "asc" } },
        },
      });
      if (!game) throw new TRPCError({ code: "NOT_FOUND" });
      return game;
    }),
  create: adminProcedure
    .input(
      z
        .object({
          name: label,
          category,
          description: description.optional(),
          characters: z.array(label).max(LIMITS.characters).default([]),
          maps: z.array(label).max(LIMITS.maps).default([]),
          stats: z.array(statInput).max(LIMITS.stats).default([]),
        })
        .superRefine((input, ctx) => {
          for (const [path, names] of [
            ["characters", input.characters],
            ["maps", input.maps],
          ] as const)
            if (new Set(names.map(normalizeName)).size !== names.length)
              ctx.addIssue({
                code: "custom",
                path: [path],
                message: "Names must be distinct, ignoring case.",
              });
          if (
            new Set(input.stats.map((s) => s.key)).size !== input.stats.length
          )
            ctx.addIssue({
              code: "custom",
              path: ["stats"],
              message: "Statistic keys must be distinct.",
            });
        }),
    )
    .mutation(({ ctx, input }) =>
      uniqueOrConflict(() =>
        ctx.db.$transaction(async (tx) => {
          const game = await tx.game.create({
            data: {
              name: input.name,
              nameKey: normalizeName(input.name),
              category: input.category,
              description: input.description ?? "",
              characters: {
                create: input.characters.map((name) => ({
                  name,
                  nameKey: normalizeName(name),
                })),
              },
              maps: {
                create: input.maps.map((name) => ({
                  name,
                  nameKey: normalizeName(name),
                })),
              },
              stats: { create: input.stats.map(statData) },
            },
          });
          await tx.auditLog.create({
            data: {
              actorId: ctx.session.user.id,
              action: "game.created",
              entityId: game.id,
            },
          });
          return game;
        }),
      ),
    ),
  manage: adminProcedure
    .input(z.object({ gameId: id, action }))
    .mutation(({ ctx, input }) =>
      uniqueOrConflict(() =>
        ctx.db.$transaction(async (tx) => {
          const { gameId, action } = input;
          const game = await tx.game.findUnique({
            where: { id: gameId },
            select: {
              id: true,
              _count: { select: { characters: true, maps: true, stats: true } },
            },
          });
          if (!game) throw new TRPCError({ code: "NOT_FOUND" });
          const full = (kind: keyof typeof LIMITS) => {
            if (game._count[kind] >= LIMITS[kind])
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: `A game can have at most ${LIMITS[kind]} ${kind}.`,
              });
          };
          // Deleting by game as well as id stops one game's id from touching another game's entries.
          const removed = (count: number) => {
            if (!count)
              throw new TRPCError({
                code: "BAD_REQUEST",
                message: "Choose an entry of this game.",
              });
          };

          switch (action.type) {
            case "updateDetails":
              await tx.game.update({
                where: { id: gameId },
                data: {
                  ...(action.name !== undefined && {
                    name: action.name,
                    nameKey: normalizeName(action.name),
                  }),
                  ...(action.category !== undefined && {
                    category: action.category,
                  }),
                  ...(action.description !== undefined && {
                    description: action.description,
                  }),
                },
              });
              break;
            case "addCharacter":
              full("characters");
              await tx.gameCharacter.create({
                data: {
                  gameId,
                  name: action.name,
                  nameKey: normalizeName(action.name),
                },
              });
              break;
            case "removeCharacter":
              removed(
                (
                  await tx.gameCharacter.deleteMany({
                    where: { id: action.characterId, gameId },
                  })
                ).count,
              );
              break;
            case "addMap":
              full("maps");
              await tx.gameMap.create({
                data: {
                  gameId,
                  name: action.name,
                  nameKey: normalizeName(action.name),
                },
              });
              break;
            case "removeMap":
              removed(
                (
                  await tx.gameMap.deleteMany({
                    where: { id: action.mapId, gameId },
                  })
                ).count,
              );
              break;
            case "addStat":
              full("stats");
              await tx.gameStat.create({
                data: { gameId, ...statData(action.stat) },
              });
              break;
            case "updateStat":
              removed(
                (
                  await tx.gameStat.updateMany({
                    where: { id: action.statId, gameId },
                    data: {
                      ...(action.label !== undefined && {
                        label: action.label,
                      }),
                      ...(action.required !== undefined && {
                        required: action.required,
                      }),
                    },
                  })
                ).count,
              );
              break;
            case "retireStat":
              removed(
                (
                  await tx.gameStat.updateMany({
                    where: { id: action.statId, gameId, retiredAt: null },
                    data: { retiredAt: new Date() },
                  })
                ).count,
              );
              break;
          }
          await tx.auditLog.create({
            data: {
              actorId: ctx.session.user.id,
              action: `game.${action.type}`,
              entityId: gameId,
            },
          });
        }),
      ),
    ),
});

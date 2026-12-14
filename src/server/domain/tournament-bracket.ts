import { type Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import {
  generateBracket,
  resolveBracket,
  type MatchResult,
} from "./engines/elimination";

export const bracketRelations = {
  entrants: { orderBy: { seed: "asc" } },
  matches: { where: { bracketKey: { not: null } } },
} satisfies Prisma.TournamentInclude;

type TournamentBracket = Prisma.TournamentGetPayload<{
  include: typeof bracketRelations;
}>;

export function getTournamentBracket(tournament: TournamentBracket) {
  if (!tournament.entryMode || tournament.entrants.length < 2) return null;
  const bracket = generateBracket(
    tournament.entrants.map(({ id }) => id),
    {
      type: tournament.format === "DOUBLE_ELIMINATION" ? "double" : "single",
      bestOf: tournament.bestOf,
    },
  );
  const results: MatchResult[] = tournament.matches.flatMap((match) =>
    match.bracketKey &&
    match.homeEntrantId &&
    match.awayEntrantId &&
    match.completedAt
      ? [
          {
            matchId: match.bracketKey,
            entrants: [match.homeEntrantId, match.awayEntrantId],
            score: [match.homeScore, match.awayScore],
            winner:
              match.homeScore > match.awayScore
                ? match.homeEntrantId
                : match.awayEntrantId,
          },
        ]
      : [],
  );
  return { bracket, results, state: resolveBracket(bracket, results) };
}

export async function saveBracketScore(
  tx: Prisma.TransactionClient,
  tournament: TournamentBracket,
  matchId: string,
  score: [number, number],
) {
  const competition = getTournamentBracket(tournament);
  const match = competition?.state.matches.find(({ id }) => id === matchId);
  if (
    !competition ||
    !match ||
    (match.status !== "ready" && match.status !== "completed")
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "This match is not ready for a score.",
    });

  const [home, away] = match.entrants;
  const [homeScore, awayScore] = score;
  const winsNeeded = Math.ceil(match.bestOf / 2);
  if (
    !home ||
    !away ||
    Math.max(...score) !== winsNeeded ||
    Math.min(...score) >= winsNeeded
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Enter a final best-of-${match.bestOf} score. The winner needs ${winsNeeded} game wins.`,
    });
  if (match.score?.[0] === homeScore && match.score[1] === awayScore)
    return null;

  const entrantNames = new Map(
    tournament.entrants.map(({ id, name }) => [id, name]),
  );
  const state = resolveBracket(competition.bracket, [
    ...competition.results.filter((result) => result.matchId !== matchId),
    {
      matchId,
      entrants: [home, away],
      score,
      winner: homeScore > awayScore ? home : away,
    },
  ]);
  const data = {
    homeName: entrantNames.get(home)!,
    awayName: entrantNames.get(away)!,
    homeEntrantId: home,
    awayEntrantId: away,
    homeScore,
    awayScore,
    completedAt: new Date(),
  };
  await tx.match.upsert({
    where: {
      tournamentId_bracketKey: {
        tournamentId: tournament.id,
        bracketKey: matchId,
      },
    },
    create: {
      ...data,
      tournamentId: tournament.id,
      bracketKey: matchId,
      round: match.round,
      startsAt: tournament.startsAt,
    },
    update: { ...data, version: { increment: 1 } },
  });
  if (state.invalidated.length)
    await tx.match.deleteMany({
      where: {
        tournamentId: tournament.id,
        bracketKey: { in: state.invalidated },
      },
    });
  await tx.tournament.update({
    where: { id: tournament.id },
    data: { status: state.complete ? "COMPLETED" : "LIVE" },
  });
  return {
    invalidated: state.invalidated,
    corrected: match.status === "completed",
    complete: state.complete,
  };
}

import type { PrismaClient } from "@prisma/client";
import {
  buildBracketDashboard,
  buildScheduleDashboard,
  type DashboardData,
} from "~/lib/dashboard";
import { bracketRelations, getTournamentBracket } from "./tournament-bracket";

export type LiveDashboardView = {
  id: string;
  name: string;
  game: string;
  status: string;
  revision: number;
  data: DashboardData;
};

/** Everything the projected screen needs, or null when the viewer may not see the tournament. */
export async function loadLiveDashboard(
  db: PrismaClient,
  id: string,
  canSeePrivate: boolean,
): Promise<LiveDashboardView | null> {
  const tournament = await db.tournament.findFirst({
    where: { id, ...(canSeePrivate ? {} : { visibility: "PUBLIC" }) },
    include: { ...bracketRelations, matches: true },
  });
  if (!tournament) return null;

  const bracket = getTournamentBracket(tournament);
  const data = bracket
    ? buildBracketDashboard(
        bracket.state,
        new Map(tournament.entrants.map(({ id, name }) => [id, name])),
        new Map(
          tournament.matches.flatMap((match) =>
            match.bracketKey && match.completedAt
              ? [[match.bracketKey, match.completedAt.toISOString()] as const]
              : [],
          ),
        ),
      )
    : buildScheduleDashboard(tournament.matches, Date.now());
  return {
    id: tournament.id,
    name: tournament.name,
    game: tournament.game,
    status: tournament.status,
    revision: tournament.revision,
    data,
  };
}

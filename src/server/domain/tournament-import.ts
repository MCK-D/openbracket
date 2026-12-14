import { type Prisma, type TournamentStatus } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import type { EntrantRow, ResultRow, RowError } from "./imports";
import { bracketRelations, saveBracketScore } from "./tournament-bracket";

export type ImportableTournament = Prisma.TournamentGetPayload<{
  include: typeof bracketRelations;
}>;

export type EntrantPlan = {
  line: number;
  name: string;
  seed: number;
  players: string[];
};
export type ResultPlan = {
  line: number;
  matchId: string;
  score: [number, number];
  outcome: "recorded" | "corrected" | "unchanged";
  /** Later matches whose results this one makes invalid; they need new scores. */
  invalidated: string[];
};

export type MatchSnapshot = {
  id: string;
  round: number;
  homeName: string;
  awayName: string;
  homeScore: number;
  awayScore: number;
  startsAt: string;
  completedAt: string | null;
  version: number;
  bracketKey: string | null;
  homeEntrantId: string | null;
  awayEntrantId: string | null;
};
/** What reverses an import: the entrants it created, or the whole bracket as it was before. */
export type EntrantUndo = { kind: "ENTRANTS"; entrantIds: string[] };
export type ResultUndo = {
  kind: "RESULTS";
  status: TournamentStatus;
  matches: MatchSnapshot[];
};
export type ImportUndo = EntrantUndo | ResultUndo;

export type ImportOutcome<Plan> =
  | { ok: true; plan: Plan[]; undo: ImportUndo }
  | { ok: false; errors: RowError[] };

const normalized = (name: string) => name.normalize("NFKC").toLowerCase();
const fileError = (message: string): RowError => ({
  line: 0,
  field: null,
  message,
});

/** Imports add entrants only while the roster is still editable, so seeding and rosters never move under a started bracket. */
export async function importEntrants(
  tx: Prisma.TransactionClient,
  tournament: ImportableTournament,
  rows: readonly EntrantRow[],
): Promise<ImportOutcome<EntrantPlan>> {
  if (tournament.status !== "DRAFT" && tournament.status !== "REGISTRATION")
    return {
      ok: false,
      errors: [fileError("The roster is locked after the tournament starts.")],
    };
  const existing = tournament.entrants;
  if (existing.length + rows.length > tournament.capacity)
    return {
      ok: false,
      errors: [
        fileError(
          `The tournament has room for ${Math.max(tournament.capacity - existing.length, 0)} more entrants, but the file has ${rows.length}.`,
        ),
      ],
    };

  const names = new Set(existing.map(({ name }) => normalized(name)));
  const nicknames = new Set(
    existing.flatMap(({ players }) => players.map(normalized)),
  );
  const errors: RowError[] = [];
  for (const row of rows) {
    if (names.has(normalized(row.name)))
      errors.push({
        line: row.line,
        field: "name",
        message: "That entrant name is already in use.",
      });
    if (row.players.length && tournament.entryMode !== "TEAM")
      errors.push({
        line: row.line,
        field: "players",
        message: "Only team tournaments have rosters.",
      });
    else if (row.players.length > tournament.rosterMax)
      errors.push({
        line: row.line,
        field: "players",
        message: `A roster holds at most ${tournament.rosterMax} players.`,
      });
    if (row.players.some((player) => nicknames.has(normalized(player))))
      errors.push({
        line: row.line,
        field: "players",
        message: "A nickname is already on a team in this tournament.",
      });
  }
  if (errors.length) return { ok: false, errors };

  // Seeds in the file only order the new entrants; they are renumbered after the existing ones.
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.seed ?? 0) - (b.row.seed ?? 0) || a.index - b.index)
    .map(({ row }) => row);
  const firstSeed = (existing.at(-1)?.seed ?? 0) + 1;
  const plan = ordered.map((row, index) => ({
    line: row.line,
    name: row.name,
    seed: firstSeed + index,
    players: row.players,
  }));
  const created = await tx.tournamentEntrant.createManyAndReturn({
    data: plan.map(({ name, seed, players }) => ({
      tournamentId: tournament.id,
      name,
      seed,
      players,
    })),
    select: { id: true },
  });
  return {
    ok: true,
    plan,
    undo: { kind: "ENTRANTS", entrantIds: created.map(({ id }) => id) },
  };
}

/**
 * Applies results one by one through the same path as a manually entered
 * score, in file order, so a row may rely on an earlier row having advanced
 * the bracket. The first refused row stops the import; the caller rolls the
 * transaction back, so nothing is half applied.
 */
export async function importResults(
  tx: Prisma.TransactionClient,
  tournament: ImportableTournament,
  rows: readonly ResultRow[],
): Promise<ImportOutcome<ResultPlan>> {
  if (tournament.status === "DRAFT" || tournament.status === "REGISTRATION")
    return {
      ok: false,
      errors: [fileError("Start the tournament before importing results.")],
    };
  const undo: ResultUndo = {
    kind: "RESULTS",
    status: tournament.status,
    matches: tournament.matches.map((match) => ({
      id: match.id,
      round: match.round,
      homeName: match.homeName,
      awayName: match.awayName,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      startsAt: match.startsAt.toISOString(),
      completedAt: match.completedAt?.toISOString() ?? null,
      version: match.version,
      bracketKey: match.bracketKey,
      homeEntrantId: match.homeEntrantId,
      awayEntrantId: match.awayEntrantId,
    })),
  };

  const plan: ResultPlan[] = [];
  let current = tournament;
  for (const row of rows) {
    try {
      const saved = await saveBracketScore(tx, current, row.matchId, row.score);
      plan.push({
        line: row.line,
        matchId: row.matchId,
        score: row.score,
        outcome: !saved
          ? "unchanged"
          : saved.corrected
            ? "corrected"
            : "recorded",
        invalidated: saved?.invalidated ?? [],
      });
      if (saved)
        current = await tx.tournament.findUniqueOrThrow({
          where: { id: tournament.id },
          include: bracketRelations,
        });
    } catch (error) {
      if (error instanceof TRPCError && error.code === "BAD_REQUEST")
        return {
          ok: false,
          errors: [{ line: row.line, field: "match", message: error.message }],
        };
      throw error;
    }
  }
  return { ok: true, plan, undo };
}

/** Puts the tournament back exactly as it was before the batch. The caller has checked that nothing changed since. */
export async function reverseImport(
  tx: Prisma.TransactionClient,
  tournamentId: string,
  undo: ImportUndo,
): Promise<void> {
  if (undo.kind === "ENTRANTS") {
    await tx.tournamentEntrant.deleteMany({
      where: { tournamentId, id: { in: undo.entrantIds } },
    });
    return;
  }
  await tx.match.deleteMany({
    where: { tournamentId, bracketKey: { not: null } },
  });
  await tx.match.createMany({
    data: undo.matches.map((match) => ({
      ...match,
      tournamentId,
      startsAt: new Date(match.startsAt),
      completedAt: match.completedAt ? new Date(match.completedAt) : null,
    })),
  });
  await tx.tournament.update({
    where: { id: tournamentId },
    data: { status: undo.status },
  });
}

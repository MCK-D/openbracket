import type { Prisma, TournamentFormat } from "@prisma/client";
import type { SourceTournament } from "~/server/connectors/types";

type Mapped = {
  status: "REGISTRATION" | "LIVE" | "COMPLETED";
  format: TournamentFormat;
  startsAt: Date | null;
  entrants: { seed: number; name: string; players: string[] }[];
  matches: {
    id: string;
    round: number;
    homeName: string;
    awayName: string;
    homeScore: number;
    awayScore: number;
    startsAt: Date | null;
    completedAt: Date | null;
  }[];
};

const TO_BE_DECIDED = "To be decided";

/**
 * Pure mapping from a validated snapshot to what the local tables hold. A
 * source tournament is shown, never run: it has no entry mode, so no local
 * operation can edit it.
 */
export function mapSourceTournament(
  connectorId: string,
  snapshot: SourceTournament,
): Mapped {
  const byEntrant = new Map(snapshot.entrants.map((e) => [e.externalId, e]));
  const phases = [...snapshot.phases].sort((a, b) => a.order - b.order);
  let format: TournamentFormat = "SINGLE_ELIMINATION";
  for (const phase of phases) {
    if (phase.format !== "UNKNOWN") {
      format = phase.format;
      break;
    }
  }

  // Local seeds are unique and gapless: order by the source's seed, unseeded last, source order breaking ties.
  const entrants = snapshot.entrants
    .map((entrant, index) => ({ entrant, index }))
    .sort(
      (a, b) =>
        (a.entrant.seed ?? Infinity) - (b.entrant.seed ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ entrant }, index) => ({
      seed: index + 1,
      name: entrant.name,
      players: entrant.players.map((player) => player.name),
    }));

  // The schedule has two sides per row; matches with another number of sides are not shown.
  const sided = snapshot.matches.filter((match) => match.slots.length === 2);
  const matches = sided.map((match) => {
    const [home, away] = match.slots;
    return {
      id: `${connectorId}:${snapshot.externalId}:${match.externalId}`,
      round: match.round,
      homeName: byEntrant.get(home?.entrantId ?? "")?.name ?? TO_BE_DECIDED,
      awayName: byEntrant.get(away?.entrantId ?? "")?.name ?? TO_BE_DECIDED,
      homeScore: home?.score ?? 0,
      awayScore: away?.score ?? 0,
      startsAt: match.startsAt ? new Date(match.startsAt) : null,
      completedAt:
        match.state === "completed" && match.completedAt
          ? new Date(match.completedAt)
          : null,
    };
  });

  const states = snapshot.matches.map((match) => match.state);
  const status =
    states.length > 0 && states.every((state) => state === "completed")
      ? "COMPLETED"
      : states.some((state) => state !== "pending")
        ? "LIVE"
        : "REGISTRATION";

  return {
    status,
    format,
    startsAt: snapshot.startsAt ? new Date(snapshot.startsAt) : null,
    entrants,
    matches,
  };
}

/**
 * Writes the snapshot into the local tournament for (connector, external id),
 * creating it on first import. Matches keep their ids from one sync to the next.
 * Returns the tournament id.
 */
export async function materializeSourceTournament(
  tx: Prisma.TransactionClient,
  connector: { id: string; name: string },
  snapshot: SourceTournament,
): Promise<string> {
  const mapped = mapSourceTournament(connector.id, snapshot);
  const shared = {
    name: snapshot.name,
    game: snapshot.game ?? connector.name,
    format: mapped.format,
    status: mapped.status,
    sourceUrl: snapshot.sourceUrl,
  };
  const key = {
    connectorId_externalId: {
      connectorId: connector.id,
      externalId: snapshot.externalId,
    },
  };
  const tournament = await tx.tournament.upsert({
    where: key,
    create: {
      ...shared,
      connectorId: connector.id,
      externalId: snapshot.externalId,
      visibility: "PUBLIC",
      startsAt: mapped.startsAt ?? new Date(),
    },
    // A source that stops reporting a start date keeps the one we had.
    update: {
      ...shared,
      ...(mapped.startsAt && { startsAt: mapped.startsAt }),
    },
    select: { id: true, startsAt: true },
  });

  await tx.tournamentEntrant.deleteMany({
    where: { tournamentId: tournament.id },
  });
  await tx.tournamentEntrant.createMany({
    data: mapped.entrants.map((entrant) => ({
      ...entrant,
      tournamentId: tournament.id,
    })),
  });

  await tx.match.deleteMany({
    where: {
      tournamentId: tournament.id,
      id: { notIn: mapped.matches.map((match) => match.id) },
    },
  });
  for (const match of mapped.matches) {
    const data = {
      round: match.round,
      homeName: match.homeName,
      awayName: match.awayName,
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      startsAt: match.startsAt ?? tournament.startsAt,
      completedAt: match.completedAt,
    };
    await tx.match.upsert({
      where: { id: match.id },
      create: { ...data, id: match.id, tournamentId: tournament.id },
      update: data,
    });
  }
  return tournament.id;
}

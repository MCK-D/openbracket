import type {
  BracketState,
  MatchStatus,
  ResolvedMatch,
} from "~/server/domain/engines/elimination";

/** One match as the projected dashboard shows it. */
export type DashboardMatch = {
  id: string;
  label: string;
  home: string;
  away: string;
  /** Null until a result exists. */
  score: [number, number] | null;
  /** Names the winner once decided; null otherwise. */
  winner: string | null;
  startsAt: string | null;
};

export type DashboardRound = { title: string; matches: DashboardMatch[] };

export type DashboardData = {
  /** Ready to play: both sides are known and no result exists. */
  now: DashboardMatch[];
  /** Waiting for at least one result before it can start. */
  next: DashboardMatch[];
  /** Most recent first. */
  results: DashboardMatch[];
  rounds: DashboardRound[];
  champion: string | null;
  complete: boolean;
};

const TO_BE_DECIDED = "To be decided";
export const NEXT_LIMIT = 4;
export const RESULTS_LIMIT = 5;

const PLAYED: readonly MatchStatus[] = ["ready", "pending", "completed"];

function roundTitle(
  match: ResolvedMatch,
  lastRound: number,
  double: boolean,
): string {
  switch (match.side) {
    case "grandFinal":
      return "Grand final";
    case "thirdPlace":
      return "Third place";
    case "losers":
      return `Losers round ${match.round}`;
    case "winners":
      if (double) return `Winners round ${match.round}`;
      if (match.round === lastRound) return "Final";
      if (match.round === lastRound - 1) return "Semifinals";
      return `Round ${match.round}`;
  }
}

function matchLabel(
  match: ResolvedMatch,
  lastRound: number,
  double: boolean,
): string {
  const title = roundTitle(match, lastRound, double);
  return match.side === "grandFinal" ||
    match.side === "thirdPlace" ||
    title === "Final"
    ? title
    : `${title}, match ${match.index}`;
}

/**
 * What the projected screen shows for a bracket-run tournament. Byes and
 * skipped matches are never played, so they never appear. `completedAt` gives
 * the order of the latest results (bracket key to ISO time).
 */
export function buildBracketDashboard(
  state: BracketState,
  entrantNames: ReadonlyMap<string, string>,
  completedAt: ReadonlyMap<string, string>,
): DashboardData {
  const name = (id: string | null) =>
    (id && entrantNames.get(id)) || TO_BE_DECIDED;
  const played = state.matches.filter(({ status }) => PLAYED.includes(status));
  const double = played.some(({ side }) => side === "losers");
  const lastRound = Math.max(
    0,
    ...played.filter((m) => m.side === "winners").map((m) => m.round),
  );
  const view = (match: ResolvedMatch): DashboardMatch => ({
    id: match.id,
    label: matchLabel(match, lastRound, double),
    home: name(match.entrants[0]),
    away: name(match.entrants[1]),
    score: match.score,
    winner: match.winner ? name(match.winner) : null,
    startsAt: null,
  });

  const rounds = new Map<string, DashboardRound>();
  for (const match of played) {
    const title = roundTitle(match, lastRound, double);
    const round = rounds.get(title) ?? { title, matches: [] };
    round.matches.push(view(match));
    rounds.set(title, round);
  }

  return {
    now: played.filter((m) => m.status === "ready").map(view),
    next: played
      .filter(
        (m) => m.status === "pending" && m.entrants.some((entrant) => entrant),
      )
      .slice(0, NEXT_LIMIT)
      .map(view),
    results: played
      .filter((m) => m.status === "completed")
      .sort(
        (a, b) =>
          (completedAt.get(b.id) ?? "").localeCompare(
            completedAt.get(a.id) ?? "",
          ) || b.round - a.round,
      )
      .slice(0, RESULTS_LIMIT)
      .map(view),
    rounds: [...rounds.values()],
    champion: state.champion ? name(state.champion) : null,
    complete: state.complete,
  };
}

export type ScheduledMatch = {
  id: string;
  round: number;
  homeName: string;
  awayName: string;
  homeScore: number;
  awayScore: number;
  startsAt: Date;
  completedAt: Date | null;
};

/**
 * The same screen for a tournament that only has a schedule (an imported
 * one): a match is "now" once its start time has passed without a result.
 */
export function buildScheduleDashboard(
  matches: readonly ScheduledMatch[],
  nowMs: number,
): DashboardData {
  const view = (match: ScheduledMatch): DashboardMatch => {
    const score: [number, number] | null = match.completedAt
      ? [match.homeScore, match.awayScore]
      : null;
    return {
      id: match.id,
      label: `Round ${match.round}`,
      home: match.homeName,
      away: match.awayName,
      score,
      winner:
        score && score[0] !== score[1]
          ? score[0] > score[1]
            ? match.homeName
            : match.awayName
          : null,
      startsAt: match.startsAt.toISOString(),
    };
  };
  const open = matches
    .filter((m) => !m.completedAt)
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const done = matches.filter((m) => m.completedAt);

  const rounds = new Map<number, DashboardRound>();
  for (const match of [...matches].sort((a, b) => a.round - b.round)) {
    const round = rounds.get(match.round) ?? {
      title: `Round ${match.round}`,
      matches: [],
    };
    round.matches.push(view(match));
    rounds.set(match.round, round);
  }
  return {
    now: open.filter((m) => m.startsAt.getTime() <= nowMs).map(view),
    next: open
      .filter((m) => m.startsAt.getTime() > nowMs)
      .slice(0, NEXT_LIMIT)
      .map(view),
    results: done
      .sort((a, b) => b.completedAt!.getTime() - a.completedAt!.getTime())
      .slice(0, RESULTS_LIMIT)
      .map(view),
    rounds: [...rounds.values()],
    champion: null,
    complete: matches.length > 0 && open.length === 0,
  };
}

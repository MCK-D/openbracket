import { createHash } from "node:crypto";
import {
  generateBracket,
  resolveBracket,
  type MatchResult,
  type Placement,
} from "./engines/elimination";
import {
  computeFfaStandings,
  scoreMatch,
  type FfaMatchResult,
  type FfaScoringConfig,
  type FfaStanding,
} from "./engines/ffa";
import {
  computeSwissStandings,
  pairNextRound,
  type SwissRound,
  type SwissStanding,
} from "./engines/swiss";

/**
 * A complete, replayable synthetic event. The same seed and configuration
 * always give the same entrants, the same results in the same order and the
 * same digest; nothing here reads a clock, the network or a database.
 */

export const SIMULATION_FORMATS = [
  "SINGLE_ELIMINATION",
  "DOUBLE_ELIMINATION",
  "SWISS",
  "FFA",
] as const;
export type SimulationFormat = (typeof SIMULATION_FORMATS)[number];

export type SimulationConfig = {
  /** Any non-empty text; the same text replays the same event. */
  seed: string;
  format: SimulationFormat;
  entrants: number;
  /** Players per team; 1 makes every entrant a solo player. */
  teamSize?: number;
  /** Elimination only: games per match (odd), default 3. */
  bestOf?: number;
  /** Swiss only: rounds, default enough for every power of two to be separated. */
  swissRounds?: number;
  /** FFA only: entrants per match, default 4. */
  ffaMatchSize?: number;
  /** FFA only: rounds, default 3. */
  ffaRounds?: number;
};

export type SimulatedEntrant = {
  id: string;
  name: string;
  /** 1-based, the order the engines use. */
  seed: number;
  /** Hidden "true skill" in (0, 1]; results are random but favour the stronger side. */
  strength: number;
  /** Invented handles; empty for solo entrants. */
  players: string[];
};

export type SimulatedStep =
  | {
      index: number;
      kind: "match";
      matchId: string;
      /** The round label the format uses, such as "W2-1" or "Round 3". */
      stage: string;
      entrants: [string, string];
      /** Games won in `entrants` order; null for a Swiss match, which records a winner only. */
      score: [number, number] | null;
      /** Null is a draw (Swiss only). */
      winner: string | null;
      /** Simulated length in milliseconds. */
      durationMs: number;
    }
  | {
      index: number;
      kind: "ffa";
      matchId: string;
      stage: string;
      entrants: string[];
      /** Best first; ties are not simulated. */
      placements: { entrant: string; place: number }[];
      durationMs: number;
    };

export type SimulationOutcome =
  | { kind: "elimination"; champion: string; placements: Placement[] }
  | { kind: "swiss"; standings: SwissStanding[] }
  | { kind: "ffa"; standings: FfaStanding[] };

export type SimulationRun = {
  config: Required<Omit<SimulationConfig, "teamSize">> & { teamSize: number };
  entrants: SimulatedEntrant[];
  steps: SimulatedStep[];
  outcome: SimulationOutcome;
  /** SHA-256 over everything above: equal digests mean equal events. */
  digest: string;
};

export const FFA_SCORING: FfaScoringConfig = {
  placementPoints: [10, 6, 4, 3, 2, 1],
  tieRule: "average",
};

export const LIMITS = {
  minEntrants: 2,
  maxEntrants: 256,
  maxTeamSize: 8,
} as const;

// ---------------------------------------------------------------------------
// Seeded randomness

/** Folds text into a 32-bit state (xmur3). */
function hashSeed(text: string): number {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

export type Rng = {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max]. */
  int(min: number, max: number): number;
  shuffle<T>(items: readonly T[]): T[];
};

/** mulberry32 over a hashed seed: small, fast, and stable across platforms. */
export function createRng(seed: string): Rng {
  let state = hashSeed(seed);
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    shuffle(items) {
      const out = [...items];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Entrants

const ADJECTIVES = [
  "Amber",
  "Brisk",
  "Calm",
  "Daring",
  "Eager",
  "Fierce",
  "Gentle",
  "Hidden",
  "Iron",
  "Jolly",
  "Keen",
  "Lucky",
  "Mellow",
  "Nimble",
  "Odd",
  "Proud",
] as const;
const NOUNS = [
  "Falcons",
  "Wolves",
  "Otters",
  "Ravens",
  "Lynx",
  "Herons",
  "Bears",
  "Foxes",
  "Badgers",
  "Cranes",
  "Stags",
  "Moths",
  "Seals",
  "Hares",
  "Owls",
  "Newts",
] as const;
const HANDLES = [
  "Ash",
  "Birch",
  "Cedar",
  "Dune",
  "Ember",
  "Fern",
  "Glade",
  "Heath",
  "Ivy",
  "Juniper",
  "Kelp",
  "Larch",
  "Moss",
  "Nettle",
  "Oak",
  "Pine",
] as const;

function generateEntrants(
  rng: Rng,
  count: number,
  teamSize: number,
): SimulatedEntrant[] {
  const names = rng.shuffle(
    ADJECTIVES.flatMap((adjective) =>
      NOUNS.map((noun) => `${adjective} ${noun}`),
    ),
  );
  const handles = rng.shuffle(HANDLES);
  return Array.from({ length: count }, (_, index) => {
    // Strength follows the seed loosely so upsets happen without every bracket being a coin flip.
    const trend = 1 - (index / Math.max(1, count - 1)) * 0.6;
    const strength = Math.min(
      1,
      Math.max(0.05, trend * 0.7 + rng.next() * 0.3),
    );
    const base = names[index % names.length]!;
    const name =
      index < names.length
        ? base
        : `${base} ${Math.floor(index / names.length) + 1}`;
    return {
      id: `e${index + 1}`,
      name,
      seed: index + 1,
      strength,
      players:
        teamSize === 1
          ? []
          : Array.from(
              { length: teamSize },
              (_, p) =>
                `${handles[(index + p) % handles.length]}${(
                  index * teamSize +
                  p +
                  1
                )
                  .toString()
                  .padStart(3, "0")}`,
            ),
    };
  });
}

// ---------------------------------------------------------------------------
// Playing

type Strengths = ReadonlyMap<string, number>;

/** Bradley-Terry: the chance that `a` takes one game against `b`. */
function winsGame(rng: Rng, a: number, b: number): boolean {
  return rng.next() < a / (a + b);
}

/** Games until one side has the majority, in `entrants` order. */
function playGames(
  rng: Rng,
  a: number,
  b: number,
  bestOf: number,
): [number, number] {
  const needed = Math.ceil(bestOf / 2);
  const score: [number, number] = [0, 0];
  while (score[0] < needed && score[1] < needed)
    score[winsGame(rng, a, b) ? 0 : 1] += 1;
  return score;
}

/** Plackett-Luce: repeatedly draw the next place with probability proportional to strength. */
function drawPlacements(
  rng: Rng,
  entrants: readonly string[],
  strengths: Strengths,
): { entrant: string; place: number }[] {
  const pool = [...entrants];
  const out: { entrant: string; place: number }[] = [];
  while (pool.length > 0) {
    const total = pool.reduce((sum, id) => sum + strengths.get(id)!, 0);
    let pick = rng.next() * total;
    let index = 0;
    for (; index < pool.length - 1; index++) {
      pick -= strengths.get(pool[index]!)!;
      if (pick < 0) break;
    }
    out.push({ entrant: pool.splice(index, 1)[0]!, place: out.length + 1 });
  }
  return out;
}

const MINUTE = 60_000;
const matchLength = (rng: Rng, games: number) => games * rng.int(4, 9) * MINUTE;

function simulateElimination(
  rng: Rng,
  config: Resolved,
  entrants: SimulatedEntrant[],
  strengths: Strengths,
) {
  const double = config.format === "DOUBLE_ELIMINATION";
  const bracket = generateBracket(
    entrants.map(({ id }) => id),
    double
      ? { type: "double", bestOf: { default: config.bestOf } }
      : { type: "single", bestOf: config.bestOf },
  );
  const results: MatchResult[] = [];
  const steps: SimulatedStep[] = [];
  for (;;) {
    const state = resolveBracket(bracket, results);
    const next = state.matches.find((match) => match.status === "ready");
    if (!next) {
      if (!state.complete || !state.champion || !state.placements)
        throw new Error("The simulated bracket stopped before it was decided.");
      return {
        steps,
        outcome: {
          kind: "elimination" as const,
          champion: state.champion,
          placements: state.placements,
        },
      };
    }
    const [home, away] = next.entrants as [string, string];
    const score = playGames(
      rng,
      strengths.get(home)!,
      strengths.get(away)!,
      next.bestOf,
    );
    const winner = score[0] > score[1] ? home : away;
    results.push({ matchId: next.id, entrants: [home, away], winner, score });
    steps.push({
      index: steps.length,
      kind: "match",
      matchId: next.id,
      stage: next.id,
      entrants: [home, away],
      score,
      winner,
      durationMs: matchLength(rng, score[0] + score[1]),
    });
  }
}

function simulateSwiss(
  rng: Rng,
  config: Resolved,
  entrants: SimulatedEntrant[],
  strengths: Strengths,
) {
  const ids = entrants.map(({ id }) => id);
  const rounds: SwissRound[] = [];
  const steps: SimulatedStep[] = [];
  for (let round = 1; round <= config.swissRounds; round++) {
    const plan = pairNextRound(ids, rounds);
    const results: SwissRound["results"] = [];
    for (const pairing of plan.pairings) {
      if (pairing.b === null) continue;
      const a = strengths.get(pairing.a)!;
      const b = strengths.get(pairing.b)!;
      // Evenly matched players draw more often than a mismatch does.
      const drawn = rng.next() < 0.08 * (1 - Math.abs(a - b));
      const winner = drawn ? null : winsGame(rng, a, b) ? pairing.a : pairing.b;
      results.push({ pairingId: pairing.id, winner });
      steps.push({
        index: steps.length,
        kind: "match",
        matchId: pairing.id,
        stage: `Round ${round}`,
        entrants: [pairing.a, pairing.b],
        score: null,
        winner,
        durationMs: matchLength(rng, 1),
      });
    }
    rounds.push({ pairings: plan.pairings, results });
  }
  return {
    steps,
    outcome: {
      kind: "swiss" as const,
      standings: computeSwissStandings(ids, rounds),
    },
  };
}

function simulateFfa(
  rng: Rng,
  config: Resolved,
  entrants: SimulatedEntrant[],
  strengths: Strengths,
) {
  const ids = entrants.map(({ id }) => id);
  const results: FfaMatchResult[] = [];
  const steps: SimulatedStep[] = [];
  for (let round = 1; round <= config.ffaRounds; round++) {
    const order = rng.shuffle(ids);
    const groups: string[][] = [];
    for (let i = 0; i < order.length; i += config.ffaMatchSize)
      groups.push(order.slice(i, i + config.ffaMatchSize));
    // A lone leftover joins the previous match rather than playing alone.
    if (groups.length > 1 && groups.at(-1)!.length === 1) {
      const [last] = groups.pop()!;
      groups.at(-1)!.push(last!);
    }
    groups.forEach((group, table) => {
      const matchId = `R${round}-T${table + 1}`;
      const placements = drawPlacements(rng, group, strengths);
      results.push({ matchId, entrants: group, placements });
      steps.push({
        index: steps.length,
        kind: "ffa",
        matchId,
        stage: `Round ${round}`,
        entrants: group,
        placements,
        durationMs: matchLength(rng, 1),
      });
    });
  }
  // The engine validates every result it is given; scoring each one here fails early on a bad table.
  for (const result of results) scoreMatch(result, FFA_SCORING);
  return {
    steps,
    outcome: {
      kind: "ffa" as const,
      standings: computeFfaStandings(ids, results, FFA_SCORING),
    },
  };
}

// ---------------------------------------------------------------------------
// Entry points

type Resolved = SimulationRun["config"];

function resolveConfig(config: SimulationConfig): Resolved {
  if (typeof config.seed !== "string" || config.seed.trim() === "")
    throw new Error("A simulation needs a non-empty seed.");
  if (!SIMULATION_FORMATS.includes(config.format))
    throw new Error(`Unknown format "${String(config.format)}".`);
  const intIn = (value: number, min: number, max: number, label: string) => {
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
    return value;
  };
  const resolved: Resolved = {
    seed: config.seed,
    format: config.format,
    entrants: intIn(
      config.entrants,
      LIMITS.minEntrants,
      LIMITS.maxEntrants,
      "Entrants",
    ),
    teamSize: intIn(config.teamSize ?? 1, 1, LIMITS.maxTeamSize, "Team size"),
    bestOf: intIn(config.bestOf ?? 3, 1, 9, "Best of"),
    swissRounds: 0,
    ffaMatchSize: intIn(config.ffaMatchSize ?? 4, 2, 16, "FFA match size"),
    ffaRounds: intIn(config.ffaRounds ?? 3, 1, 20, "FFA rounds"),
  };
  if (resolved.bestOf % 2 === 0) throw new Error("Best of must be odd.");
  // Swiss without rematches needs fewer rounds than entrants; cap by what can be paired.
  resolved.swissRounds = intIn(
    config.swissRounds ?? Math.max(1, Math.ceil(Math.log2(resolved.entrants))),
    1,
    Math.max(1, resolved.entrants - 1),
    "Swiss rounds",
  );
  if (resolved.format === "FFA" && resolved.entrants < resolved.ffaMatchSize)
    throw new Error("FFA needs at least one full table of entrants.");
  return resolved;
}

export function simulateTournament(config: SimulationConfig): SimulationRun {
  const resolved = resolveConfig(config);
  const rng = createRng(resolved.seed);
  const entrants = generateEntrants(rng, resolved.entrants, resolved.teamSize);
  const strengths: Strengths = new Map(entrants.map((e) => [e.id, e.strength]));
  const played =
    resolved.format === "SWISS"
      ? simulateSwiss(rng, resolved, entrants, strengths)
      : resolved.format === "FFA"
        ? simulateFfa(rng, resolved, entrants, strengths)
        : simulateElimination(rng, resolved, entrants, strengths);
  const body = {
    config: resolved,
    entrants,
    steps: played.steps,
    outcome: played.outcome,
  };
  return {
    ...body,
    digest: createHash("sha256").update(JSON.stringify(body)).digest("hex"),
  };
}

/** `Infinity` plays everything at once; otherwise a multiplier on the simulated match lengths. */
export type Speed = number;

/**
 * How long to wait before each step when replaying live. Speed 1 waits the
 * simulated match length, 60 turns a minute into a second, `Infinity` waits
 * for nothing. Waits depend only on the steps and the speed, so a replay is
 * as repeatable as the event.
 */
export function replayDelays(
  steps: readonly SimulatedStep[],
  speed: Speed,
): number[] {
  if (typeof speed !== "number" || Number.isNaN(speed) || speed <= 0)
    throw new Error("Speed must be a positive number or Infinity.");
  return steps.map((step) =>
    speed === Infinity ? 0 : Math.round(step.durationMs / speed),
  );
}

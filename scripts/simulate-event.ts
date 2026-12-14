import {
  SIMULATION_FORMATS,
  replayDelays,
  simulateTournament,
  type SimulatedStep,
  type SimulationFormat,
} from "../src/server/domain/simulation";

const USAGE = `Usage: npx tsx scripts/simulate-event.ts --seed <text> --format <format> --entrants <n> [options]

  --format        ${SIMULATION_FORMATS.join(" | ")}
  --team-size <n> players per team (default 1)
  --best-of <n>   games per elimination match, odd (default 3)
  --speed <x>     replay live: 1 = real time, 60 = a minute per second, instant = no waiting.
                  Without --speed the whole event is printed at once.
  --json          print the complete run (entrants, steps, outcome, digest) as JSON`;

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
}

const options = new Map<string, string>();
const flags = new Set<string>();
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === "--json") flags.add("json");
  else if (arg.startsWith("--") && args[i + 1] !== undefined)
    options.set(arg.slice(2), args[++i]!);
  else fail(`Unknown or incomplete argument "${arg}".`);
}

const need = (name: string) => options.get(name) ?? fail(`Missing --${name}.`);
const number = (name: string, value: string) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fail(`--${name} must be a number.`);
};
const format = need("format") as SimulationFormat;
if (!SIMULATION_FORMATS.includes(format)) fail(`Unknown format "${format}".`);

const speedText = options.get("speed");
const speed =
  speedText === undefined
    ? null
    : speedText === "instant"
      ? Infinity
      : number("speed", speedText);

const run = (() => {
  try {
    return simulateTournament({
      seed: need("seed"),
      format,
      entrants: number("entrants", need("entrants")),
      ...(options.has("team-size") && {
        teamSize: number("team-size", options.get("team-size")!),
      }),
      ...(options.has("best-of") && {
        bestOf: number("best-of", options.get("best-of")!),
      }),
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
})();

const names = new Map(run.entrants.map((e) => [e.id, e.name]));
const label = (id: string) => names.get(id) ?? id;
function describe(step: SimulatedStep): string {
  const where =
    step.stage === step.matchId
      ? step.matchId
      : `${step.stage} ${step.matchId}`;
  if (step.kind === "ffa")
    return `${where}: ${step.placements
      .map((p) => `${p.place}. ${label(p.entrant)}`)
      .join("  ")}`;
  const [a, b] = step.entrants;
  const result = step.score ? `${step.score[0]}-${step.score[1]}` : "";
  return `${where}: ${label(a)} vs ${label(b)} ${result} ${step.winner ? `-> ${label(step.winner)}` : "(draw)"}`.replace(
    /\s+/g,
    " ",
  );
}

if (flags.has("json")) {
  console.log(JSON.stringify(run, null, 2));
} else {
  const delays = replayDelays(run.steps, speed ?? Infinity);
  for (const step of run.steps) {
    await new Promise((resolve) => setTimeout(resolve, delays[step.index]));
    console.log(describe(step));
  }
  const outcome = run.outcome;
  console.log("");
  if (outcome.kind === "elimination")
    console.log(`Champion: ${label(outcome.champion)}`);
  else if (outcome.kind === "swiss")
    console.log(
      `Top of the standings: ${outcome.standings
        .slice(0, 3)
        .map((s) => `${s.rank}. ${label(s.entrant)} (${s.score})`)
        .join("  ")}`,
    );
  else
    console.log(
      `Top of the standings: ${outcome.standings
        .slice(0, 3)
        .map((s) => `${s.rank}. ${label(s.entrant)} (${s.totalPoints})`)
        .join("  ")}`,
    );
  console.log(`Seed "${run.config.seed}" digest ${run.digest}`);
}

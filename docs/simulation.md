# Deterministic simulation

`src/server/domain/simulation.ts` generates a complete synthetic event from a seed: entrants (and team players), every result in playing order, and the final outcome. The same seed and options always produce the same event and the same SHA-256 `digest`, so a demo can be replayed exactly and two runs can be compared by one string. It is pure: no clock, network, database or `Math.random`. All names are invented from word lists; nothing resembles personal data.

## Run it

```sh
npx tsx scripts/simulate-event.ts --seed demo --format SWISS --entrants 16
npx tsx scripts/simulate-event.ts --seed demo --format DOUBLE_ELIMINATION --entrants 13 --speed 60
npx tsx scripts/simulate-event.ts --seed demo --format FFA --entrants 10 --team-size 3 --json
```

| Option          | Meaning                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--seed <text>` | Any non-empty text. Same text, same event.                                                                                                             |
| `--format`      | `SINGLE_ELIMINATION`, `DOUBLE_ELIMINATION`, `SWISS` or `FFA`.                                                                                          |
| `--entrants`    | 2 to 256.                                                                                                                                              |
| `--team-size`   | Players per team, 1 to 8 (default 1, a solo entrant).                                                                                                  |
| `--best-of`     | Games per elimination match, odd (default 3).                                                                                                          |
| `--speed`       | Replay live. `1` waits each match's simulated length, `60` turns a minute into a second, `instant` does not wait. Without it the event prints at once. |
| `--json`        | Print the whole run instead of the readable log.                                                                                                       |

Swiss rounds, FFA table size and FFA rounds are options of `simulateTournament` (`swissRounds`, `ffaMatchSize`, `ffaRounds`).

## How results are produced

- Each entrant has a hidden strength in (0, 1] that loosely follows its seed. A game goes to side A with probability `a / (a + b)`; an elimination match plays games until one side has the majority of its best-of, so upsets happen but are rarer than strength gaps.
- Elimination matches are played in the engine's own order through `resolveBracket`; Swiss rounds are paired by `pairNextRound` (so nobody meets twice, odd fields get one bye each); FFA places are drawn by repeatedly choosing the next place in proportion to strength, with every entrant seated once per round and no table of one.
- Swiss matches can be drawn, slightly more often between evenly matched sides. Everything else has a winner.
- Each step carries a simulated length. Speed only scales the waiting; it never changes what happens, which is what makes a replay repeatable.

## What this does not do yet

The story asks for more than the engines can host today, and none of it is faked here:

- **Predictions and spectators**: the Pick'em features do not exist yet, so there is nothing to simulate against.
- **Per-game statistics**: statistic definitions arrive with the games catalogue; the steps carry results only.
- **Writing into a database**: the run is a value. Feeding it into a tournament means going through the shared result path, which is tracked separately.
- **Genuine public imports with resolved Pick'em**: a start.gg token and the prediction features are both missing, so nothing was imported from the live service.

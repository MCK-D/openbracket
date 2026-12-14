# Load measurement

This page records what was measured, how, and what was not. Nothing on it is a target or a promise: the numbers describe one run on one machine.

## What exists to measure

The tournament event stream (`GET /api/v1/tournaments/{id}/events`, see [architecture](architecture.md#live-events)) is the only spectator-facing live path that exists. **Predictions and rankings do not exist yet, so thousands of concurrent predictions on one match and ranking latency were not measured.** When those features land, extend `scripts/load-events.ts` rather than inventing figures.

## Method

`scripts/load-events.ts` creates a live tournament, opens N event-stream clients on it in waves of 100, then every 3 seconds commits a result event with the same writes `tournament.manage` makes (revision bump plus event row), and records when each client receives it. Latency is the time from the commit returning to the client reading the frame. It also samples `pg_stat_activity` twice a second. It deletes the tournament afterwards.

```sh
npm run build && npm start            # in one terminal, with the same DATABASE_URL
npx tsx scripts/load-events.ts --clients 1000 --events 3 --json
```

Run on 14 December 2026, production build (`next build`, `next start`), 3 events per run, one run per size. Raw reports: `docs/load-results/`.

## Hardware and setup

| Item     | Value                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------ |
| Machine  | Apple M2, 8 cores, 8 GiB, macOS (darwin 27.2.0), Node v24.22.1                                   |
| Topology | Server, PostgreSQL (Docker container) and the load client all on this one machine, over loopback |
| Server   | One `next start` process; Prisma's default connection pool                                       |

## Results

Latency in milliseconds.

| Clients | Connected | Connect phase (ms) | Delivered   | p50 | p95  | p99  | max  | Max DB connections seen |
| ------- | --------- | ------------------ | ----------- | --- | ---- | ---- | ---- | ----------------------- |
| 100     | 100/100   | 156                | 300/300     | 997 | 2003 | 2004 | 2006 | 19                      |
| 500     | 500/500   | 432                | 1500/1500   | 900 | 1953 | 1962 | 1963 | 19                      |
| 1000    | 1000/1000 | 767                | 3000/3000   | 765 | 1912 | 1930 | 1947 | 19                      |
| 2000    | 2000/2000 | 1811               | 6000/6000   | 893 | 1869 | 1927 | 1937 | 19                      |
| 4000    | 4000/4000 | 3431               | 12000/12000 | 952 | 1917 | 1987 | 2011 | 19                      |

No connection failed, no event was missed or delivered twice in any run.

## Reading the numbers

- Latency sits between 0 and about 2 seconds at every size, with a median near 1 second. That is the stream's design: each connection checks the database every 2 seconds, so an event waits for the next check. Latency did not grow from 100 to 4000 clients on this machine; what grew was the work: by design 4000 connections make about 2000 database checks per second (computed from the interval, not measured on the server), while the number of database connections seen stayed at 19 in every run, harness included.
- The load client and the server compete for the same 8 cores, so this run says little about headroom.

## Not measured

- **Predictions and rankings**: the features do not exist.
- **The hosted target**: Vercel functions with their duration and concurrency limits, and a pooled hosted PostgreSQL, were not used. Those, not this machine, decide the supported audience size, and they could not be tested here.
- **Reconnect churn**: streams end after 25 seconds and browsers reconnect, so a steady audience re-opens every connection about every 25 seconds. The runs here were shorter than that and the harness does not reconnect, so this load was not generated.
- **Upstream outage recovery**: covered by the source sync tests (a source outage keeps the last good copy and recovers), not by a load run.
- **Repeat runs**: each size ran once, so there is no measure of run-to-run spread.

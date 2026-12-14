# Architecture and API

```mermaid
flowchart LR
    Web[Next.js App Router web] --> TRPC[tRPC routes]
    Android[Native Android client] --> REST[Versioned public read API]
    TRPC --> Auth[Auth.js and current DB permissions]
    TRPC --> DB[(PostgreSQL via Prisma)]
    REST --> DB
    Simulator[Bounded demo simulator] --> DB
    Future[Future connector workers and result pipeline] -.-> DB
    DB -. Future event delivery .-> Web
```

Web and backend are one deployable Next.js app. Server implementation lives under `src/server`, and transport handlers under `src/app/api`. The separate native client consumes a versioned JSON read API. tRPC supplies end-to-end web types. PostgreSQL owns persistence; Prisma owns schema and migrations. No in-memory fallback hides database outages.

## Data model implemented

| Entity                                | Fields and meaning                                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User                                  | cuid ID, name, unique lower-cased email, role (default SPECTATOR), optional scrypt `passwordHash`, `sessionVersion`                                        |
| Account / Session / VerificationToken | Standard Auth.js adapter schema; credentials sign-in uses 8-hour JWT sessions                                                                              |
| Tournament                            | ID, name, game label, format enum, status, visibility, schedule, optional source and connector IDs, entry settings, timezone, location, rules and revision |
| TournamentEntrant                     | Tournament FK, seed, solo nickname or team name, and a team’s nickname roster                                                                              |
| Match                                 | Tournament FK, round, labels, score, timestamps and version. Managed scores also store a bracket key and the two entrants who played.                      |
| AuditLog                              | Actor FK, action, affected entity ID, timestamp                                                                                                            |

Public lists filter visibility and cap results at 100. Only administrators can load private tournament detail pages. Connector/external ID pairs are unique.

### Managed elimination brackets

The optional entry mode enables bracket management and preserves older schedule-only tournaments. Entrants belong to one tournament and have no account relation. Their order feeds the existing elimination engine. No separate bracket copy is persisted, so the draft preview and public results use the same progression rules.

Every organizer edit atomically checks and increments the tournament revision, serializing changes and rejecting stale clients. Starting locks the roster and seeds. Score writes store the participants in slot order and use the engine to recompute progression. A correction clears results whose matches or participants changed and can reopen a completed tournament. Score writes, invalidation, tournament status and audit records share one transaction.

### Identity and sessions

- **Roles.** `ADMIN` runs tournaments and roles; `PLAYER` enters tournaments and predicts; `SPECTATOR` follows and predicts (`canPredict`). Sign-up offers only PLAYER or SPECTATOR. ADMIN is granted by an administrator (`account.setRole`) or, for the first one, by the operator script `npm run user:grant-admin -- <email>` run with the environment's database URL. Emails are not verified, so the script asks for that account's password before granting: an account squatting the expected email cannot be promoted by mistake. The last administrator cannot be demoted.
- **Passwords.** scrypt (N=2^15, r=8, p=1, 16-byte random salt, NFKC-normalised input), 12 to 128 characters, compared in constant time. Sign-in spends the same hashing work for unknown or password-less accounts. Registration returns 409 CONFLICT for an email already in use. Email ownership verification and password recovery require a separate flow. Hashes never leave the server, and account operations are excluded from the browser tRPC logger in every environment.
- **Sessions.** Each JWT records its sign-in time; on every session read the `jwt` callback rejects tokens older than 8 hours (Auth.js slides the cookie expiry on each read, so the sign-in time is the real limit), tokens of deleted users, tokens whose `sessionVersion` differs from the database, and demo tokens once `DEMO_AUTH_ENABLED` is off. The role always comes from PostgreSQL. Incrementing `sessionVersion` revokes every session of that user; it happens on **Sign out everywhere**, a password change and a role change. Administrator procedures (`adminProcedure`) also reload the role before acting.
- **Sign-in and registration.** The sign-in and registration pages use local return paths and Auth.js handles the credentials callback and CSRF token. Browser errors for invalid or rate-limited credentials use the same message.
- **CSRF.** Auth.js protects its own forms with a double-submit token. Every tRPC mutation refuses a request whose `Origin` differs from the request host (`x-forwarded-host` on Vercel). Requests without `Origin` come from non-browser clients, which carry no ambient cookies of another site.
- **Abuse bounds.** A tRPC request carries at most 10 batched calls, so one request cannot trigger hundreds of password hashes. Unexpected errors return a generic message in production. PostgreSQL atomically limits email sign-in to 10 attempts and sign-up to five attempts per address in 15 minutes. Vercel deployments also cap attempts at 30 sign-ins or ten sign-ups per client IP per 15 minutes using the platform's forwarded IP. Other deployments apply the email limit without trusting a client-supplied forwarding header. Counters use HMAC keys and expired rows are pruned opportunistically.
- **Demo.** With `DEMO_AUTH_ENABLED=true` the `demo` provider additionally signs in the fixed synthetic `demo-spectator`. That shared identity cannot revoke sessions or change a password. No administrator account is seeded.

The schema deliberately leaves full games/stat definitions, stages, games within a series, team accounts, memberships, self-service registrations, predictions, questions, answers, ledger entries, rankings, private groups, source cache and event outbox for their epics. Legacy schedule rows continue to use participant labels.

## API reference

| Interface                 | Input                                                  | Output / authorization                                                                                                   |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`         | None                                                   | 200 `{status:"ok",service:"openbracket",version:"0.1.0",revision:"..."}` if DB responds, otherwise safe 503              |
| `GET /api/v1/tournaments` | None                                                   | 200 `{data:[{id,name,game,format,status,startsAt,sourceUrl}]}`; only public records, 100 maximum; safe 503 on DB failure |
| `tournament.list`         | None                                                   | Same bounded public selection, transported through `/api/trpc/tournament.list`                                           |
| `tournament.create`       | Tournament details, format and optional entry settings | Current ADMIN; validates the schedule, visibility and solo/team settings; writes an audit record                         |
| `tournament.manage`       | `{tournamentId,revision,action}`                       | Current ADMIN; roster edits, seed swaps, start, scores and corrections; stale revisions return CONFLICT                  |
| `/api/auth/*`             | Auth.js protocol                                       | `password` provider (email + password); `demo` spectator only when enabled; CSRF-protected Auth.js forms                 |
| `account.register`        | `{name,email,password,role}`                           | Public; role PLAYER or SPECTATOR only; 409 CONFLICT on a used email; audited                                             |
| `account.me`              | None                                                   | Signed-in user's id, name, email, role                                                                                   |
| `account.revokeSessions`  | None                                                   | Signed in; ends every session of the user; audited                                                                       |
| `account.changePassword`  | `{currentPassword,newPassword}`                        | Signed in; current password required; ends every session; audited                                                        |
| `account.setRole`         | `{userId,role}`                                        | Current ADMIN; refuses removing the last administrator; ends the target's sessions; audited                              |

```sh
curl http://localhost:3000/api/v1/tournaments
curl http://localhost:3000/api/health
```

Web client example: `api.tournament.list.useQuery()` using `src/trpc/react.tsx`. Server components may use the generated RSC caller in `src/trpc/server.ts`. Native clients must not depend on tRPC's transport encoding.

## Live events

Every organizer edit of a managed tournament (roster, start, score, correction) appends one row to `TournamentEvent` in the transaction that made the change, and the row's `seq` is the tournament revision that edit took. Revisions are taken under the tournament row lock, so events commit in `seq` order: a client that has seen `seq` n has seen every earlier change, and a rolled-back edit publishes nothing. The log keeps the latest 500 events per tournament.

`GET /api/v1/tournaments/{id}/events` streams the log as Server-Sent Events. SSE fits one-way result updates, reconnects by itself and needs no extra infrastructure; WebSockets and a pub/sub broker were rejected because the free Vercel and Neon plans offer neither. The handler polls the database every two seconds and ends the stream after 25 seconds, because a serverless function cannot stay open; the browser's `EventSource` reconnects within three seconds and sends `Last-Event-ID`, so nothing is lost across the gap.

| Event                                                                 | Meaning                                                                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `ready` (`id` = revision)                                             | First visit without a cursor: the page is current, no history is replayed                                     |
| `match.scored`, `tournament.started`, `roster.changed` (`id` = `seq`) | A change, versioned by `v`; `match.scored` carries `matchId`, `score`, `corrected`, `invalidated`, `complete` |
| `reset` (`id` = revision)                                             | The client is more than 500 revisions behind or ahead of the tournament: reload its state                     |
| `closed`                                                              | The tournament is gone or storage failed: reconnect later                                                     |

A first connection passes the revision it rendered as `?after=`; every reconnect uses the browser's `Last-Event-ID`, which takes precedence. A malformed cursor is ignored. Only public managed tournaments are served; invite-only ones answer 404 except to administrators. Each event is sent at most once per connection, so a consumer that keeps the highest `seq` it applied never applies a change twice. Awards and other derived values must key on `(tournamentId, seq)` for the same reason. `summarizeForAnnouncement` (`src/lib/live-announcer.ts`) reduces a burst of events to one live-region sentence, so a reconnect that replays several results is not read out as several interruptions.

Load on the database is one indexed query per connection every two seconds; the supported number of simultaneous viewers is a measurement owned by the load-test story and is not claimed here.

## Future result flow

Validated local or connector results must enter one idempotent result service, update brackets and qualifications, resolve predictions/Pick'em, append an auditable points ledger, and publish one versioned event after transaction commit. Corrections must recalculate descendants and affected points without duplicate awards. The transactional event log and SSE stream described above carry the published events; imports, connector results and prediction resolution still have to publish through them. Prediction mutations must enforce server time in the database transaction, not only use the existing pure deadline helper.

See [ADR 0002](adr/0002-vercel-neon.md) for hosting and [ADR 0001](adr/0001-foundation.md), [connectors](connectors.md), and the [requirements map](requirements.md).

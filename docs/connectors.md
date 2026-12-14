# Connector developer guide

## Contract

A connector turns one public event of an external source into a normalized `SourceTournament` snapshot. Core code (result service, cache, Pick'em) reads only that snapshot, never provider fields, so adding a source never changes tournament logic.

| File                                           | Exports                                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ |
| `src/server/connectors/types.ts`               | `TournamentConnector`, `SourceTournament` and its parts, `SOURCE_CAPABILITIES`       |
| `src/server/connectors/errors.ts`              | `ConnectorError`, `parseRetryAfter`                                                  |
| `src/server/connectors/schema.ts`              | `sourceTournamentSchema`, `parseSourceTournament`                                    |
| `src/server/connectors/registry.ts`            | `createConnectorRegistry`                                                            |
| `src/server/connectors/production.ts`          | `connectors`, the production registry built from the environment                     |
| `tests/server/connectors/contract.ts`          | `describeConnectorContract`, the tests every adapter must pass                       |
| `tests/server/connectors/fixture-connector.ts` | `createFixtureConnector`, the tutorial adapter below; never registered in production |

A `TournamentConnector` has:

- `id`: stable, up to 32 lowercase letters, digits and inner hyphens; stored with every imported tournament.
- `name`: shown as attribution.
- `capabilities`: the most the source can ever supply.
- `resolve(input)`: turns an administrator-typed URL or slug into an external id, or returns null when the input is not this source's. It never fetches. Claim only your own hostname or an unambiguous form: the registry asks connectors in order and the first claim wins.
- `fetchTournament(externalId, signal?)`: returns a snapshot or rejects with a `ConnectorError`.

### Snapshot

`SourceTournament` is one event of one game: `phases` (each with its `groups`, or pools), `entrants` (each with its `players`), `matches` (with `slots`, and `games` holding character `selections` and `stats`) and `standings`. Every id is the source's external id as a string, and references (`phaseId`, `groupId`, `entrantId`, `playerId`, `winnerId`) point inside the same snapshot. The snapshot is cached as JSON: dates are ISO 8601 UTC strings ending in `Z`, and no field is `undefined`, a `Date` or a class instance.

- `SourcePhase.format` is a local `TournamentFormat`, or `UNKNOWN` when the source does not say.
- `SourceMatch.round` is negative on the losers side of a double-elimination bracket. A slot's `entrantId` is null until the source decides who plays it; `placement` serves FFA.
- `SourceMatch.version` changes whenever the source changes the match; the sync relies on it for idempotency. Use the source's revision or update time, otherwise hash the normalized match as the fixture does.
- A stat whose `playerId` is null belongs to the whole entrant. Keys are snake_case; values are numbers, strings or booleans.
- Standings belong to a phase and optionally one of its groups; tied entrants share a placement.

### Capabilities

A snapshot declares the capabilities it supplies, a subset of its connector's. Pick'em availability is derived from them, so the data of an undeclared capability must be absent, and a capability comes with the ones it requires.

| Capability   | Data                                    | Requires             | When not declared             |
| ------------ | --------------------------------------- | -------------------- | ----------------------------- |
| `phases`     | `phases` and their `groups`             |                      | `phases` is empty             |
| `entrants`   | `entrants` and their `players`          |                      | `entrants` is empty           |
| `seeds`      | `entrants[].seed`                       | `entrants`           | every seed is null            |
| `matches`    | `matches`: slots, scores, winner, dates | `phases`, `entrants` | `matches` is empty            |
| `games`      | `matches[].games`                       | `matches`            | every match has no games      |
| `characters` | `games[].selections`                    | `games`              | every selection list is empty |
| `maps`       | `games[].map`                           | `games`              | every map is null             |
| `standings`  | `standings`                             | `phases`, `entrants` | `standings` is empty          |
| `statistics` | `games[].stats`                         | `games`              | every stat list is empty      |

### Validation

Core code passes every snapshot through `parseSourceTournament(connector, value)` before caching or using it. It throws `ConnectorError` of kind `malformed` naming the first problem by path, such as `matches[3].winnerId is not an entrant of this match`; upstream values and key names never appear in the message. Besides the capability rules above, it requires:

- strict objects without extra keys, an HTTPS `sourceUrl` on a domain name and without credentials, and non-blank names;
- unique external ids for phases, entrants and matches, for groups within their phase and players within their entrant; unique phase `order` and seeds;
- the `phaseId` and `groupId` of matches and standings to name a phase and one of its own groups; slots and standings to name existing entrants, at most once per match, or per phase and group;
- the `winnerId` of a match or game, and the `entrantId` of selections and stats, to be one of the match's slot entrants, and a `playerId` to be one of that entrant's players;
- no empty slot in a completed match, games numbered 1 to n, and one stat per key for each entrant or player in a game.

| Limit         | Value                                              |
| ------------- | -------------------------------------------------- |
| Ids           | 128 characters                                     |
| Names, labels | 256 characters; game, character and map names: 128 |
| Phases        | 64, with up to 1,024 groups each                   |
| Entrants      | 8,192, with up to 64 players each                  |
| Matches       | 16,384, with up to 128 slots and 64 games each     |
| Games         | Up to 256 selections and 2,048 stats each          |
| Standings     | 16,384                                             |

### Errors

Fail with `new ConnectorError(kind, message, { retryAfterMs, cause })`. The message is a safe sentence you write: never a token, an upstream body or a provider's error text, which belongs in `cause`. `transient` is true for `rate_limited` and `unavailable` only: the scheduler retries those later, the other kinds need a change first.

| Upstream outcome                              | Kind                                                            |
| --------------------------------------------- | --------------------------------------------------------------- |
| Unknown tournament, 404                       | `not_found`                                                     |
| 401, 403, missing or revoked token            | `unauthorized`                                                  |
| 429                                           | `rate_limited`, with `retryAfterMs` read by `parseRetryAfter`   |
| 5xx, timeout, network failure                 | `unavailable`, with `retryAfterMs` when a 503 sends Retry-After |
| Response failing the adapter's own Zod schema | `malformed`                                                     |
| `signal` aborted                              | `aborted`                                                       |

`parseRetryAfter(header, nowMs)` reads delta-seconds and IMF-fixdate HTTP-dates in milliseconds, 0 once the date has passed, and returns null for anything else so that the scheduler's own backoff applies.

## Minimal tutorial

The fixture adapter in `tests/server/connectors/fixture-connector.ts` is the reference implementation. It serves a synthetic event, Fixture Invitational: six entrants, Player Atlas to Player Flint, in a two-group round-robin phase feeding a single-elimination phase, with a completed semifinal of two games carrying maps, character selections and damage statistics, a semifinal in progress, a pending final and group standings. It makes no network call, uses only reserved names and `https://example.invalid/` links, and is never registered in production: it must never be presented as a real import.

### 1. Implement the interface

Create `src/server/connectors/<id>.ts`. A real adapter takes its HTTP `fetch` function as a parameter so tests can mock it, requests only allowlisted public endpoints of its provider, validates every response with its own Zod schema before reading it, and passes `signal` on to every request. `resolve` only extracts an id from administrator input: never fetch an administrator-supplied URL.

```ts
/** A synthetic source for tests and the connector guide: no network, never registered in production. */
export function createFixtureConnector(
  options: FixtureConnectorOptions = {},
): TournamentConnector {
  const capabilities = options.capabilities ?? SOURCE_CAPABILITIES;
  const failures = [...(options.failures ?? [])];
  return {
    id: "fixture",
    name: "Synthetic fixture",
    capabilities,
    resolve(input) {
      const url = URL.parse(input.trim());
      if (url?.protocol !== "https:" || url.hostname !== "example.invalid")
        return null;
      return (
        /^\/tournaments\/([a-z0-9-]+)(?:\/|$)/.exec(url.pathname)?.[1] ?? null
      );
    },
    async fetchTournament(externalId, signal) {
      if (signal?.aborted)
        throw new ConnectorError("aborted", "The fixture request was aborted.");
      const failure = failures.shift();
      if (failure) throw failure;
      if (externalId !== UPSTREAM.slug)
        throw new ConnectorError(
          "not_found",
          "The fixture source has no tournament with that id.",
        );
      return normalize(new Set(capabilities));
    },
  };
}
```

`failures` and `capabilities` exist for tests only: they inject upstream errors and simulate a source that supplies less.

### 2. Map the source to capabilities

`UPSTREAM` plays the provider's response: numeric ids, unix seconds and its own codes. `normalize` maps it to the contract, one capability at a time:

| Capability   | Normalized field                                                                | Fixture upstream field                                                                        |
| ------------ | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Always       | `externalId`, `name`, `game`, `startsAt`, `sourceUrl`                           | `slug`, `title`, `game`, `startAt` in unix seconds; the URL is built from `slug`              |
| `phases`     | `phases[]`: `format`, `order`, `groups`                                         | `phases[]`: `type` through `FORMATS`, `order`, `pools`                                        |
| `entrants`   | `entrants[]` and `players`                                                      | `entrants[]`: `id`, `name`, `playerId`                                                        |
| `seeds`      | `entrants[].seed`                                                               | `entrants[].seed`                                                                             |
| `matches`    | `matches[]`: `state`, `slots`, `winnerId`, `startsAt`, `completedAt`, `version` | `sets[]`: `state` 1 to 3 through `STATES`, `entrants`, `scores`, `winner`, `startAt`, `endAt` |
| `games`      | `games[]`: `number`, `winnerId`                                                 | `sets[].games[]`: `order`, `winner`                                                           |
| `characters` | `games[].selections`                                                            | `games[].picks`                                                                               |
| `maps`       | `games[].map`                                                                   | `games[].stage`                                                                               |
| `statistics` | `games[].stats` with the key `damage`                                           | `games[].damage`                                                                              |
| `standings`  | `standings[]`                                                                   | `standings[]`: `phase`, `pool`, `entrant`, `place`                                            |

Every capability the source cannot supply leaves its data out, exactly as the table in [Capabilities](#capabilities) says:

```ts
/** Maps the upstream payload to the contract and leaves out what the source does not supply. */
function normalize(supplies: ReadonlySet<SourceCapability>): SourceTournament {
  const has = (capability: SourceCapability) => supplies.has(capability);
  const playerOf = new Map(
    UPSTREAM.entrants.map((entrant) => [entrant.id, String(entrant.playerId)]),
  );
  return {
    externalId: UPSTREAM.slug,
    name: UPSTREAM.title,
    sourceUrl: `https://example.invalid/tournaments/${UPSTREAM.slug}`,
    game: UPSTREAM.game,
    startsAt: isoTime(UPSTREAM.startAt),
    capabilities: SOURCE_CAPABILITIES.filter(has),
    phases: has("phases")
      ? UPSTREAM.phases.map((phase) => ({
          externalId: String(phase.id),
          name: phase.name,
          format: FORMATS[phase.type] ?? "UNKNOWN",
          order: phase.order,
          groups: phase.pools.map((pool) => ({
            externalId: String(pool.id),
            name: pool.name,
          })),
        }))
      : [],
    entrants: has("entrants")
      ? UPSTREAM.entrants.map((entrant) => ({
          externalId: String(entrant.id),
          name: entrant.name,
          seed: has("seeds") ? entrant.seed : null,
          players: [
            { externalId: String(entrant.playerId), name: entrant.name },
          ],
        }))
      : [],
```

The upstream has no revision numbers, so each match's `version` hashes everything the match reports:

```ts
// The upstream has no revision numbers, so the version hashes everything the match reports.
const version = createHash("sha256")
  .update(JSON.stringify(match))
  .digest("base64url");
return { ...match, version };
```

### 3. Test against the contract

Run the contract kit with your adapter and mocked HTTP. It checks that a snapshot passes `parseSourceTournament` unchanged, survives a JSON round trip, comes back equal with the same match versions when nothing changed, declares only the connector's capabilities, that `resolve` maps `resolvable` to `knownExternalId` and ignores `unresolvable`, and that an unknown id and an aborted signal reject with `not_found` and `aborted`:

```ts
describeConnectorContract("fixture", () => ({
  connector: createFixtureConnector(),
  knownExternalId: "fixture-invitational",
  unknownExternalId: "fixture-missing",
  resolvable:
    "https://example.invalid/tournaments/fixture-invitational/standings",
  unresolvable: "https://example.org/tournaments/fixture-invitational",
}));
```

Then test what is specific to the provider with mocked responses: malformed and partial payloads, missing capabilities, 401, 429 with Retry-After, 5xx and recovery. No test may need internet access or credentials. The fixture's own tests inject a rate limit this way:

```ts
const connector = createFixtureConnector({
  failures: [
    new ConnectorError("rate_limited", "The fixture is rate limited.", {
      retryAfterMs: parseRetryAfter("30", Date.now()),
    }),
  ],
});
```

### 4. Register the adapter

Add the adapter to the production registry in `src/server/connectors/production.ts`. start.gg is registered only when `START_GG_TOKEN` is set:

```ts
export const connectors = createConnectorRegistry(
  env.START_GG_TOKEN
    ? [createStartggConnector({ token: env.START_GG_TOKEN })]
    : [],
);
```

`createConnectorRegistry` refuses, at startup, a badly formed or repeated id and a capability list missing what its capabilities require. `connectors.get(id)` throws a `not_found` `ConnectorError` for an unknown id, and `connectors.resolve(input)` returns the first connector that claims the input with its external id, or null.

## Cache and scheduler registration

`src/server/connectors/sync.ts` keeps the last good snapshot of every imported source tournament and decides when the source may be called again. `syncSource(connector, externalId, store, options?, signal?)` runs one attempt for one key and returns a `SyncOutcome`:

| Status      | Meaning                                                                                                                                                       |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `updated`   | The source answered with different content; the new snapshot is stored.                                                                                       |
| `unchanged` | The source answered with the same content hash; the stored snapshot is kept and `fetchedAt` advances.                                                         |
| `deferred`  | The source was not called: `nextAttemptAt` is in the future, or `minIntervalMs` has not elapsed since `fetchedAt`. Only the lease changes.                    |
| `failed`    | The source failed. `error` holds the `ConnectorErrorKind`. An `aborted` attempt only releases the lease and counts nothing.                                   |
| `busy`      | Another worker holds the lease (the source was not called), or this worker's lease expired and was taken over before it could commit (its result is dropped). |

A success resets `consecutiveFailures` to 0 and clears `lastErrorKind` and `nextAttemptAt`. A failure never touches `snapshot`, `fetchedAt` or `contentHash`: a cached result is served through any outage. An exception that is not a `ConnectorError` is recorded as `unavailable`, without its message.

### Backoff

After the `n`th consecutive failure, the next attempt waits:

- transient (`rate_limited`, `unavailable`): `max(min(retryAfterMs, maxDelayMs), min(min(baseDelayMs * 2^(n-1), maxDelayMs) * (1 ± 20%), maxDelayMs))`. The jitter applies to the exponential part only, so a source's Retry-After is never shortened; Retry-After itself is capped at `maxDelayMs` so a hostile value cannot park the source for days;
- permanent (`malformed`, `not_found`, `unauthorized`): `maxDelayMs`, since retrying soon cannot help.

`nextDelayMs` computes it. Defaults (`DEFAULT_SYNC_OPTIONS`): `leaseMs` 60 s, `baseDelayMs` 30 s, `maxDelayMs` 1 h, `minIntervalMs` 30 s. Resuming is automatic: the scheduler calls `syncSource` again and it is `deferred` until `nextAttemptAt` has passed.

### Freshness

`describeFreshness(record, nowMs, staleAfterMs = 15 min)` tells the interface what it shows: `never` without a successful fetch, `stale` when the snapshot is older than `staleAfterMs` or the last attempt failed, `fresh` otherwise, with `fetchedAt`, `ageMs`, `lastErrorKind`, and `retryAt` (the next attempt, only while it is in the future).

### Idempotency

`contentHash(snapshot)` is the SHA-256 of the snapshot serialized with sorted object keys: key order never changes it, array order and any value (including each match's `version`) do. The same content fetched twice is `unchanged` and writes no new snapshot, so the import that consumes it can skip the cascade.

### Registering a connector for sync

Register the adapter in `connectors` (see above). The service syncs a source tournament by its `(connector.id, externalId)` pair through `syncAndMaterialize` (below). Nothing else is needed per connector, but its `fetchTournament` must throw a `ConnectorError` with `retryAfterMs` taken from the source's Retry-After (`parseRetryAfter`) and must honour the `AbortSignal`.

### Store requirements

A `SyncStore` persists one `SyncRecord` per `(connectorId, externalId)` and must guarantee:

- `claim` is atomic: it takes the lease only when no unexpired `leaseUntil` exists, creating an empty record for an unknown key, and returns null otherwise. Two workers can never both hold a lease, so a source is never fetched twice at once.
- `commit` is a compare-and-set on `leaseUntil`: it writes the record and releases the lease only when the stored `leaseUntil` still equals the one the worker claimed, and returns false otherwise.

`createMemorySyncStore()` implements both for tests and a single process. `createPrismaSyncStore(db)` implements them in PostgreSQL (table `SourceSync`): the claim is one conditional `UPDATE`, the commit is conditional on the claimed lease, and a lease expires after a minute so a crashed worker cannot block a source.

## Import, schedule and display

`syncAndMaterialize(db, registry, connectorId, externalId)` syncs through the database store and, when the snapshot changed (or no local tournament exists yet), mirrors it into a local tournament inside one transaction:

- The tournament is keyed by `(connectorId, externalId)`, `PUBLIC`, with `sourceUrl` set. Its name, game, status and format come from the snapshot: the status is `COMPLETED` when every match is completed, `LIVE` once any has started and `REGISTRATION` otherwise, and the format is the first phase whose format is known.
- It has no entry mode, so every local operation (`tournament.manage`, file imports) refuses it. Imported tournaments are read-only.
- Entrants are replaced and renumbered from 1 in source seed order. Matches are upserted under the id `<connector>:<externalId>:<match externalId>`, so ids survive every sync and matches the source dropped are deleted. Only matches with exactly two sides appear in the schedule; free-for-all matches are not shown yet.
- A deferred, busy or failed sync writes nothing: the tournament and its stored snapshot keep showing the last good copy.

Administrators use `sourceImport.importFromLink` (paste a link; the first connector that recognises it claims it), `sourceImport.refresh` (ask again now; backoff and the minimum interval still apply) and `sourceImport.sources` (what this deployment can import). Failures are reported by kind (not found, rate limited, unavailable, ...) in a fixed sentence, never with the source's own text.

`GET /api/cron/sync-sources` refreshes the three imported tournaments that have waited longest and whose retry time has passed. It answers only to `Authorization: Bearer $CRON_SECRET` and is closed while `CRON_SECRET` is unset. `vercel.json` calls it once a day because that is the most the free Vercel plan allows; call it more often from any external scheduler that can send the header, or use `sourceImport.refresh`.

The tournament page shows where an imported tournament comes from (a link to the source), when its data was last fetched, a notice while the source is not answering, and the time of the next attempt.

To exercise the store and the import against a real database: `TEST_DATABASE_URL=postgresql://... npm run test:server -- source-sync.integration` (the database must be migrated; the test is skipped without the variable).

## Synchronization design requirements

start.gg is the only required delivered adapter. Use the official public GraphQL API with a server-side token stored in the runtime secret manager. Imported tournaments must be read-only locally. Upsert by connector ID and external ID, use source version/result identifiers for idempotency, and route results through the same audited cascade service as manual results.

Persist the last successful normalized snapshot with a freshness timestamp. Serve it while the source is unavailable. Respect upstream rate limits and Retry-After, use capped exponential backoff with jitter, prevent duplicate concurrent syncs, and automatically resume. Never erase a cached result on a transient failure. Derive Pick'em availability from capabilities and cancel a question if required data later becomes unavailable.

The capability-aware Pick'em builder and two real public imports are tracked separately in the roadmap. Nothing here has run against the live start.gg API: no token was available when it was written, so every start.gg test uses synthetic payloads (see the unconfirmed behaviours above).

## start.gg adapter

`createStartggConnector({ token, fetch?, now?, perPage? })` in `src/server/connectors/startgg.ts` imports one public start.gg event through the official GraphQL API. Its id is `startgg` and it is attributed as `start.gg`.

### Input and ids

`resolve` accepts `https://www.start.gg/tournament/<tournament>/event/<event>`, with or without `www.` and with any deeper path, query or fragment, and the bare slug `tournament/<tournament>/event/<event>`. Slugs are lowercase letters, digits, `-` and `_`. Every other input returns null: plain HTTP, other hosts and lookalikes such as `start.gg.evil.example`, a port, credentials, encoded or uppercase slugs. The external id is the canonical event slug `tournament/<tournament>/event/<event>`, and `fetchTournament` sends no request for an id of any other shape (`not_found`).

### Requests

Every request is a `POST` to the fixed endpoint `https://api.start.gg/gql/alpha` with `Authorization: Bearer <token>`, one at a time, in this order:

| Query              | Reads                                                                                                                                           | Pages                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `StartggEvent`     | event `name`, `startAt`, `tournament { name }`, `videogame { name }`, `phases`, `phaseGroups`                                                   | one request                |
| `StartggEntrants`  | `entrants`: `id`, `name`, `initialSeedNum`, `participants { id gamerTag }`                                                                      | 100 per page, 10 at most   |
| `StartggSets`      | `sets(sortType: ROUND, filters: { hideEmpty: true })`: round, labels, state, winner, times, `slots`, `games` with `stage` and `character` names | `perPage` (10), 50 at most |
| `StartggStandings` | `standings`: `placement`, `entrant { id }`                                                                                                      | 100 per page, 10 at most   |

Players are read as `gamerTag` only. The queries never request `contactInfo`, `email`, `user`, `connectedAccounts`, phone numbers or any other admin-only or personal field, as the API Terms ask for the minimum data (§2.2.5). Character and stage names come from the sets query, so no videogame query is made. Every response is validated with Zod (tolerant of extra fields) before normalization, and the snapshot leaves the adapter through `parseSourceTournament`.

### Capability mapping

| Capability   | start.gg field                                                                                                                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Always       | `externalId` = event slug, `name` = `<tournament> - <event>`, `game` = `videogame.name`, `startsAt` = `event.startAt`, `sourceUrl` = `https://www.start.gg/<event slug>`                                                                                  |
| `phases`     | `phases`: `bracketType` gives `SINGLE_ELIMINATION`, `DOUBLE_ELIMINATION`, `ROUND_ROBIN`, `SWISS`; every other type (`EXHIBITION`, `CUSTOM_SCHEDULE`, `MATCHMAKING`...) is `UNKNOWN`; `phaseOrder`; groups from `phaseGroups` named by `displayIdentifier` |
| `entrants`   | `entrants`: `name`, players from `participants { id gamerTag }`                                                                                                                                                                                           |
| `seeds`      | `entrants.initialSeedNum`, the seed in the first phase; null when absent                                                                                                                                                                                  |
| `matches`    | `sets`: `phaseGroup` gives phase and group, `round` keeps its sign (negative = losers side), `fullRoundText` then `identifier` as label, scores and placements from `slots[].standing`, `startedAt`, `completedAt`                                        |
| `games`      | `sets.games`: `orderNum`, `winnerId`                                                                                                                                                                                                                      |
| `characters` | `games.selections`: `character.name`, the participant as player when it belongs to the entrant                                                                                                                                                            |
| `maps`       | `games.stage.name`                                                                                                                                                                                                                                        |
| `standings`  | `event.standings`: final placements, attached to the last phase (highest `phaseOrder`) without a group                                                                                                                                                    |

`statistics` is not declared: start.gg documents set scores only. `Set.state` 2 is `in_progress`, 3 is `completed`, every other code is `pending`. A match `version` hashes `updatedAt`, the raw state, the winner and the normalized match, so any change of score, slot, game or time gives a new version. A winner, game winner or selection outside the set's slots fails as `malformed`.

### Token, rate limits and errors

The token comes from the server runtime (`START_GG_TOKEN`, see `.env.example`); it is only ever written to the `Authorization` header, never logged, and never part of an error message or cause. A blank token fails as `unauthorized` without a request.

start.gg allows an average of 80 requests per 60 seconds and 1,000 objects per response, nested objects included. A sync reads at most 71 pages, so one sync alone stays under the limit; an event with more pages than the caps above fails as `malformed` instead of importing part of it. `extensions.queryComplexity` is accepted in responses but only informative: pages are sized by the adapter's constants. When start.gg refuses a query as too complex, the adapter halves the page size once and retries that page (continuing after the pages already read when the sizes line up, otherwise from page 1); a second refusal fails as `malformed`.

| Upstream outcome                                                                     | Kind                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Network failure                                                                      | `unavailable`                                                 |
| `signal` aborted                                                                     | `aborted`                                                     |
| HTTP 429, or a body whose `message` starts with `Rate limit exceeded`, at any status | `rate_limited`, `retryAfterMs` from `Retry-After` or null     |
| HTTP 401, 403                                                                        | `unauthorized`                                                |
| HTTP 404, or `data.event` null without `errors`                                      | `not_found`                                                   |
| HTTP 5xx                                                                             | `unavailable`, with `retryAfterMs` when `Retry-After` is sent |
| `Query complexity too high` body (after the one retry when paginating)               | `malformed`                                                   |
| Non-JSON body, GraphQL `errors`, missing data, unexpected shape                      | `malformed`                                                   |

Messages are the adapter's own sentences: no upstream error text or body is echoed.

### Unconfirmed behaviours

These are not documented by start.gg; the adapter tolerates both outcomes where it can, and tests mock them:

- The HTTP status of a rate-limited or over-complex response, and whether `Retry-After` is ever sent.
- What an unauthenticated request, or an Admins Only or link-only event, returns.
- `Set.state` codes other than 2 and 3.
- The unit of the `Timestamp` scalar: read as Unix seconds; a value before 2000 or from 2100 on fails as `malformed`.
- Whether `page` is accepted in the standings `StandingPaginationQuery` (its `perPage` is documented).
- Third-party reports: string ids on preview sets (accepted), `-1` as a DQ score (kept as is).
- Public URL paths below `/event/<slug>`: `sourceUrl` is the event page only.

### Attribution

The API Terms (§2.3) require attributing start.gg on any content displayed from the API, without altering its marks or links; they give no wording. Show the connector name `start.gg` with a link to `sourceUrl` wherever imported data appears.

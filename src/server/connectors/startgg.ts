import { createHash } from "node:crypto";
import { z } from "zod";
import { ConnectorError, parseRetryAfter } from "./errors";
import { parseSourceTournament } from "./schema";
import type {
  SourceCapability,
  SourceEntrant,
  SourceFormat,
  SourceMatch,
  SourceMatchState,
  SourcePhase,
  SourceStanding,
  SourceTournament,
  TournamentConnector,
} from "./types";

export type StartggConnectorOptions = {
  /** A start.gg developer token; it only ever travels in the Authorization header. */
  token: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Sets per page; start.gg caps every response at 1,000 objects, nested ones included. */
  perPage?: number;
};

const ENDPOINT = "https://api.start.gg/gql/alpha";
const SLUG = "[a-z0-9_-]{1,48}";
const CANONICAL = new RegExp(`^tournament/(${SLUG})/event/(${SLUG})$`);
const URL_PATH = new RegExp(`^/tournament/(${SLUG})/event/(${SLUG})(?:/.*)?$`);

const CAPABILITIES = [
  "phases",
  "entrants",
  "seeds",
  "matches",
  "games",
  "characters",
  "maps",
  "standings",
] as const satisfies readonly SourceCapability[];

const DEFAULT_PER_PAGE = 10;
const MAX_PER_PAGE = 64;
/** Entrants and standings nest few objects, so they use larger pages than sets. */
const LIST_PER_PAGE = 100;
/** Pages read per collection: one sync stays under the documented 80 requests per 60 seconds. */
const MAX_SET_PAGES = 50;
const MAX_LIST_PAGES = 10;
const EARLIEST_MS = Date.UTC(2000, 0, 1);
const LATEST_MS = Date.UTC(2100, 0, 1);

const FORMATS: Partial<Record<string, SourceFormat>> = {
  SINGLE_ELIMINATION: "SINGLE_ELIMINATION",
  DOUBLE_ELIMINATION: "DOUBLE_ELIMINATION",
  ROUND_ROBIN: "ROUND_ROBIN",
  SWISS: "SWISS",
};

/** Only 2 and 3 appear in start.gg's own samples; every other code stays pending. */
const STATES: Partial<Record<number, SourceMatchState>> = {
  2: "in_progress",
  3: "completed",
};

const EVENT_QUERY = `query StartggEvent($slug: String!) {
  event(slug: $slug) {
    id
    name
    startAt
    tournament { name }
    videogame { name }
    phases { id name bracketType phaseOrder }
    phaseGroups { id displayIdentifier phase { id } }
  }
}`;

const ENTRANTS_QUERY = `query StartggEntrants($slug: String!, $page: Int!, $perPage: Int!) {
  event(slug: $slug) {
    id
    entrants(query: { page: $page, perPage: $perPage }) {
      pageInfo { totalPages }
      nodes { id name initialSeedNum participants { id gamerTag } }
    }
  }
}`;

const SETS_QUERY = `query StartggSets($slug: String!, $page: Int!, $perPage: Int!) {
  event(slug: $slug) {
    id
    sets(page: $page, perPage: $perPage, sortType: ROUND, filters: { hideEmpty: true }) {
      pageInfo { totalPages }
      nodes {
        id
        round
        fullRoundText
        identifier
        state
        winnerId
        startedAt
        completedAt
        updatedAt
        phaseGroup { id phase { id } }
        slots {
          entrant { id }
          standing { placement stats { score { value } } }
        }
        games {
          orderNum
          winnerId
          stage { name }
          selections { entrant { id } participant { id } character { name } }
        }
      }
    }
  }
}`;

const STANDINGS_QUERY = `query StartggStandings($slug: String!, $page: Int!, $perPage: Int!) {
  event(slug: $slug) {
    id
    standings(query: { page: $page, perPage: $perPage }) {
      pageInfo { totalPages }
      nodes { placement entrant { id } }
    }
  }
}`;

// Upstream ids are numbers; third parties report string ids for preview sets.
const upstreamId = z
  .union([z.int().min(0), z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)])
  .transform(String);
const nullableId = upstreamId.nullish().transform((value) => value ?? null);
const timestamp = z
  .int()
  .nullish()
  .transform((value) => value ?? null);
const ref = z.object({ id: upstreamId });
const named = z.object({ name: z.string() });

const eventSchema = z.object({
  id: upstreamId,
  name: z.string(),
  startAt: timestamp,
  tournament: named.nullish(),
  videogame: z.object({ name: z.string().nullish() }).nullish(),
  phases: z
    .array(
      z.object({
        id: upstreamId,
        name: z.string(),
        bracketType: z.string().nullish(),
        phaseOrder: z.int(),
      }),
    )
    .nullish(),
  phaseGroups: z
    .array(
      z.object({
        id: upstreamId,
        displayIdentifier: z.string().nullish(),
        phase: ref,
      }),
    )
    .nullish(),
});

function connection<T extends z.ZodType>(node: T) {
  return z.object({
    pageInfo: z.object({ totalPages: z.int().min(0) }),
    nodes: z.array(node).nullish(),
  });
}

const entrantSchema = z.object({
  id: upstreamId,
  name: z.string(),
  initialSeedNum: z.int().nullish(),
  participants: z
    .array(z.object({ id: upstreamId, gamerTag: z.string() }))
    .nullish(),
});

const setSchema = z.object({
  id: upstreamId,
  round: z.int(),
  fullRoundText: z.string().nullish(),
  identifier: z.string().nullish(),
  state: z.int().nullish(),
  winnerId: nullableId,
  startedAt: timestamp,
  completedAt: timestamp,
  updatedAt: timestamp,
  phaseGroup: z.object({ id: upstreamId, phase: ref }),
  slots: z
    .array(
      z.object({
        entrant: ref.nullish(),
        standing: z
          .object({
            placement: z.int().nullish(),
            stats: z
              .object({
                score: z.object({ value: z.number().nullish() }).nullish(),
              })
              .nullish(),
          })
          .nullish(),
      }),
    )
    .nullish(),
  games: z
    .array(
      z.object({
        orderNum: z.int(),
        winnerId: nullableId,
        stage: named.nullish(),
        selections: z
          .array(
            z.object({
              entrant: ref.nullish(),
              participant: ref.nullish(),
              character: named.nullish(),
            }),
          )
          .nullish(),
      }),
    )
    .nullish(),
});

const standingSchema = z.object({
  placement: z.int().nullish(),
  entrant: ref.nullish(),
});

const entrantsPage = z.object({ entrants: connection(entrantSchema) });
const setsPage = z.object({ sets: connection(setSchema) });
const standingsPage = z.object({ standings: connection(standingSchema) });

type UpstreamEvent = z.output<typeof eventSchema>;
type UpstreamEntrant = z.output<typeof entrantSchema>;
type UpstreamSet = z.output<typeof setSchema>;
type UpstreamStanding = z.output<typeof standingSchema>;
type Page<T> = { pageInfo: { totalPages: number }; nodes?: T[] | null };

const envelopeSchema = z.object({
  data: z.object({ event: z.unknown() }).nullish(),
  errors: z.array(z.unknown()).nullish(),
  // Read for its shape only: the adapter sizes pages with its own constants.
  extensions: z.object({ queryComplexity: z.number().optional() }).nullish(),
});

const failureSchema = z.object({
  success: z.boolean().optional(),
  message: z.string(),
});

/** Marks the complexity refusal so pagination can retry the page with a smaller perPage. */
const TOO_COMPLEX = Symbol("start.gg query complexity");

function malformed(message: string, cause?: unknown): ConnectorError {
  return new ConnectorError("malformed", message, { cause });
}

function isoTime(seconds: number | null): string | null {
  if (seconds === null) return null;
  // The Timestamp scalar is documented as a Unix timestamp; the unit (seconds) is not.
  const ms = seconds * 1000;
  if (ms < EARLIEST_MS || ms >= LATEST_MS)
    throw malformed("start.gg returned a timestamp outside 2000 to 2100.");
  return new Date(ms).toISOString();
}

export function createStartggConnector(
  options: StartggConnectorOptions,
): TournamentConnector {
  const { token } = options;
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const perPage = options.perPage ?? DEFAULT_PER_PAGE;
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > MAX_PER_PAGE)
    throw new Error(
      `start.gg perPage must be an integer from 1 to ${MAX_PER_PAGE}.`,
    );

  async function post<T extends z.ZodType>(
    query: string,
    variables: Record<string, string | number>,
    schema: T,
    signal: AbortSignal | undefined,
  ): Promise<z.output<T>> {
    const aborted = () =>
      new ConnectorError("aborted", "The start.gg request was aborted.");
    if (signal?.aborted) throw aborted();

    let status: number;
    let retryAfter: string | null;
    let body: string;
    try {
      const response = await send(ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal,
      });
      status = response.status;
      retryAfter = response.headers.get("retry-after");
      body = await response.text();
    } catch (error) {
      if (
        signal?.aborted ||
        (error instanceof Error && error.name === "AbortError")
      )
        throw aborted();
      throw new ConnectorError("unavailable", "start.gg could not be reached.");
    }

    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      json = undefined;
    }
    const failure = failureSchema.safeParse(json);
    const message = failure.success ? failure.data.message : "";

    // start.gg documents the rate-limit body but not its status, so either one is enough.
    if (status === 429 || message.startsWith("Rate limit exceeded"))
      throw new ConnectorError(
        "rate_limited",
        "start.gg rate limited the request.",
        {
          retryAfterMs: parseRetryAfter(retryAfter, now()),
        },
      );
    if (status === 401 || status === 403)
      throw new ConnectorError(
        "unauthorized",
        "start.gg refused the API token.",
      );
    if (status === 404)
      throw new ConnectorError("not_found", "start.gg has no such event.");
    if (status >= 500)
      throw new ConnectorError("unavailable", "start.gg is unavailable.", {
        retryAfterMs: parseRetryAfter(retryAfter, now()),
      });
    if (json === undefined)
      throw malformed("start.gg returned a response that is not JSON.");
    if (
      failure.success &&
      failure.data.success === false &&
      message.startsWith("Query complexity too high")
    )
      throw new ConnectorError(
        "malformed",
        "start.gg refused the query as too complex: the adapter's perPage is too large.",
        { cause: TOO_COMPLEX },
      );
    if (status < 200 || status >= 300)
      throw malformed("start.gg rejected the request.");

    const envelope = envelopeSchema.safeParse(json);
    if (!envelope.success)
      throw malformed(
        "start.gg returned an unexpected response.",
        envelope.error,
      );
    const { data, errors } = envelope.data;
    if (errors && errors.length > 0)
      throw malformed("start.gg reported errors for the query.");
    if (!data) throw malformed("start.gg returned a response without data.");
    if (data.event === null)
      throw new ConnectorError("not_found", "start.gg has no such event.");
    const event = schema.safeParse(data.event);
    if (!event.success)
      throw malformed(
        "start.gg returned an event in an unexpected shape.",
        event.error,
      );
    return event.data;
  }

  /** Reads every page; a complexity refusal halves the page size once and retries the page. */
  async function paginate<T>(
    what: string,
    request: (page: number, size: number) => Promise<Page<T>>,
    firstSize: number,
    maxPages: number,
  ): Promise<T[]> {
    let size = firstSize;
    let halved = false;
    let items: T[] = [];
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages) {
      let result: Page<T>;
      try {
        result = await request(page, size);
      } catch (error) {
        if (
          halved ||
          size === 1 ||
          !(error instanceof ConnectorError) ||
          error.cause !== TOO_COMPLEX
        )
          throw error;
        halved = true;
        const read = (page - 1) * size;
        size = Math.floor(size / 2);
        // Continue where the larger pages stopped when the new size lines up, else start over.
        if (read % size === 0) page = read / size + 1;
        else {
          items = [];
          page = 1;
        }
        // The page count read at the old size no longer applies; the retried page reports the new one.
        totalPages = page;
        continue;
      }
      totalPages = result.pageInfo.totalPages;
      if (totalPages > maxPages)
        throw malformed(
          `The start.gg event has more ${what} than one sync imports.`,
        );
      items.push(...(result.nodes ?? []));
      page += 1;
    }
    return items;
  }

  async function fetchTournament(
    externalId: string,
    signal?: AbortSignal,
  ): Promise<SourceTournament> {
    if (!CANONICAL.test(externalId))
      throw new ConnectorError("not_found", "That is not a start.gg event id.");
    if (signal?.aborted)
      throw new ConnectorError("aborted", "The start.gg request was aborted.");
    if (!token.trim())
      throw new ConnectorError(
        "unauthorized",
        "No start.gg API token is configured.",
      );
    const slug = externalId;

    const event = await post(EVENT_QUERY, { slug }, eventSchema, signal);
    const entrants = await paginate(
      "entrants",
      async (page, size) =>
        (
          await post(
            ENTRANTS_QUERY,
            { slug, page, perPage: size },
            entrantsPage,
            signal,
          )
        ).entrants,
      LIST_PER_PAGE,
      MAX_LIST_PAGES,
    );
    const sets = await paginate(
      "sets",
      async (page, size) =>
        (
          await post(
            SETS_QUERY,
            { slug, page, perPage: size },
            setsPage,
            signal,
          )
        ).sets,
      perPage,
      MAX_SET_PAGES,
    );
    const standings = await paginate(
      "standings",
      async (page, size) =>
        (
          await post(
            STANDINGS_QUERY,
            { slug, page, perPage: size },
            standingsPage,
            signal,
          )
        ).standings,
      LIST_PER_PAGE,
      MAX_LIST_PAGES,
    );

    return parseSourceTournament(
      connector,
      normalize(externalId, event, entrants, sets, standings),
    );
  }

  const connector: TournamentConnector = {
    id: "startgg",
    name: "start.gg",
    capabilities: CAPABILITIES,
    resolve(input) {
      const value = input.trim();
      const bare = /^tournament\/[^/]+\/event\/[^/]+\/?$/.test(value)
        ? value.replace(/\/$/, "")
        : null;
      if (bare !== null) return CANONICAL.test(bare) ? bare : null;
      const url = URL.parse(value);
      if (
        url?.protocol !== "https:" ||
        (url.hostname !== "www.start.gg" && url.hostname !== "start.gg") ||
        url.port !== "" ||
        url.username !== "" ||
        url.password !== ""
      )
        return null;
      const match = URL_PATH.exec(url.pathname);
      return match ? `tournament/${match[1]}/event/${match[2]}` : null;
    },
    fetchTournament,
  };
  return connector;
}

function normalize(
  externalId: string,
  event: UpstreamEvent,
  upstreamEntrants: UpstreamEntrant[],
  upstreamSets: UpstreamSet[],
  upstreamStandings: UpstreamStanding[],
): SourceTournament {
  const phases: SourcePhase[] = (event.phases ?? []).map((phase) => ({
    externalId: phase.id,
    name: phase.name,
    format: FORMATS[phase.bracketType ?? ""] ?? "UNKNOWN",
    order: phase.phaseOrder,
    groups: (event.phaseGroups ?? [])
      .filter((group) => group.phase.id === phase.id)
      .map((group) => ({
        externalId: group.id,
        name: group.displayIdentifier ?? `Group ${group.id}`,
      })),
  }));

  const entrants: SourceEntrant[] = dedupe(upstreamEntrants).map((entrant) => ({
    externalId: entrant.id,
    name: entrant.name,
    seed: entrant.initialSeedNum ?? null,
    players: (entrant.participants ?? []).map((participant) => ({
      externalId: participant.id,
      name: participant.gamerTag,
    })),
  }));
  const playersOf = new Map(
    entrants.map((entrant) => [
      entrant.externalId,
      new Set(entrant.players.map((player) => player.externalId)),
    ]),
  );

  const matches = dedupe(upstreamSets).map((set): SourceMatch => {
    const match: Omit<SourceMatch, "version"> = {
      externalId: set.id,
      phaseId: set.phaseGroup.phase.id,
      groupId: set.phaseGroup.id,
      // start.gg numbers losers-side rounds negatively, as the contract does.
      round: set.round,
      label: set.fullRoundText ?? set.identifier ?? `Round ${set.round}`,
      state: STATES[set.state ?? 0] ?? "pending",
      slots: (set.slots ?? []).map((slot) => {
        const placement = slot.standing?.placement ?? null;
        return {
          entrantId: slot.entrant?.id ?? null,
          score: slot.standing?.stats?.score?.value ?? null,
          placement: placement !== null && placement >= 1 ? placement : null,
        };
      }),
      winnerId: set.winnerId,
      games: [...(set.games ?? [])]
        .sort((a, b) => a.orderNum - b.orderNum)
        .map((game) => ({
          number: game.orderNum,
          winnerId: game.winnerId,
          map: game.stage?.name ?? null,
          selections: (game.selections ?? []).flatMap((selection) => {
            const entrantId = selection.entrant?.id;
            const character = selection.character?.name;
            if (!entrantId || !character) return [];
            const playerId = selection.participant?.id ?? null;
            return [
              {
                entrantId,
                playerId:
                  playerId !== null && playersOf.get(entrantId)?.has(playerId)
                    ? playerId
                    : null,
                character,
              },
            ];
          }),
          stats: [],
        })),
      startsAt: isoTime(set.startedAt),
      completedAt: isoTime(set.completedAt),
    };
    // start.gg has no revision number: hash its update time and raw state with everything the match reports.
    const version = createHash("sha256")
      .update(JSON.stringify([set.updatedAt, set.state, set.winnerId, match]))
      .digest("base64url");
    return { ...match, version };
  });

  // Event standings are final placements; they belong to the last phase of the event.
  const lastPhase = phases.reduce<SourcePhase | null>(
    (last, phase) => (last === null || phase.order > last.order ? phase : last),
    null,
  );
  const standings: SourceStanding[] = lastPhase
    ? upstreamStandings.flatMap((standing) =>
        standing.entrant && standing.placement != null
          ? [
              {
                phaseId: lastPhase.externalId,
                groupId: null,
                entrantId: standing.entrant.id,
                placement: standing.placement,
              },
            ]
          : [],
      )
    : [];

  return {
    externalId,
    name: event.tournament
      ? `${event.tournament.name} - ${event.name}`
      : event.name,
    sourceUrl: `https://www.start.gg/${externalId}`,
    game: event.videogame?.name ?? null,
    startsAt: isoTime(event.startAt),
    capabilities: [...CAPABILITIES],
    phases,
    entrants,
    matches,
    standings,
  };
}

/** Rows can move between pages while start.gg updates the event; the last read wins. */
function dedupe<T extends { id: string }>(rows: T[]): T[] {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

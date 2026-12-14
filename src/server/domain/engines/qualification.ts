/** Structural subset shared by StandingRow, SwissStanding and FfaStanding. */
export type QualifierStanding = {
  entrant: string;
  rank: number;
  unresolvedTieWith: readonly string[];
};

/** One source of qualifiers: a round-robin group ("A", "B") or a whole Swiss/FFA stage. */
export type QualificationPool = {
  id: string;
  standings: readonly QualifierStanding[];
  /** Every match of the pool has a result. */
  complete: boolean;
};

export type PlacementRef = { pool: string; rank: number };

/**
 * `topN`: the top `count` of every pool, rank first then pool order (A1, B1,
 * C1, A2, B2, C2). `placements`: explicit slots, slot i becoming downstream
 * seed i + 1.
 */
export type QualificationRule =
  | { type: "topN"; count: number }
  | { type: "placements"; slots: readonly PlacementRef[] };

/** Administrator decision ordering entrants the tie-breaks left level, best first. */
export type TieResolution = { pool: string; order: readonly string[] };

export type QualificationOptions = {
  tieResolutions?: readonly TieResolution[];
  /** Vacant slots block the seeding (`refuse`, default) or are dropped (`compact`). */
  insufficient?: "refuse" | "compact";
};

export type SlotStatus = "qualified" | "pending" | "tied" | "vacant";

export type QualificationSlot = {
  seed: number;
  source: PlacementRef;
  entrant: string | null;
  status: SlotStatus;
  /** The whole tied set holding this rank, by rank; empty unless status is "tied". */
  tiedWith: string[];
};

export type QualificationResult = {
  slots: QualificationSlot[];
  /** Seed-ordered entrant ids ready for an engine, or null while any slot blocks it. */
  seeding: string[] | null;
  complete: boolean;
};

export type QualificationChange = {
  seed: number;
  source: PlacementRef;
  before: string | null;
  after: string | null;
  beforeStatus: SlotStatus;
  afterStatus: SlotStatus;
};

/** Entrants left level by every tie-break, holding the ranks from index `start`. */
type Tie = { start: number; members: string[]; settled: boolean };

type PoolState = {
  id: string;
  complete: boolean;
  /** Entrant holding each rank (index 0 = rank 1) once tie resolutions apply. */
  occupants: string[];
  /** Tie of every entrant still level with others. */
  ties: Map<string, Tie>;
};

function checkPoolIds(ids: readonly string[]): void {
  if (ids.length === 0) throw new Error("At least one pool is required.");
  const seen = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "")
      throw new Error("Pool ids must be non-empty strings.");
    if (seen.has(id)) throw new Error(`Duplicate pool id "${id}".`);
    seen.add(id);
  }
}

function expand<P extends { id: string }>(
  rule: QualificationRule,
  pools: readonly P[],
): { source: PlacementRef; pool: P }[] {
  const type: string = rule.type;
  if (type !== "topN" && type !== "placements")
    throw new Error(`Unknown qualification rule "${type}".`);
  if (rule.type === "topN") {
    if (!Number.isInteger(rule.count) || rule.count < 1)
      throw new Error("A topN count must be a positive integer.");
    return Array.from({ length: rule.count }, (_, i) => i + 1).flatMap((rank) =>
      pools.map((pool) => ({ source: { pool: pool.id, rank }, pool })),
    );
  }
  if (rule.slots.length === 0)
    throw new Error("A placements rule needs at least one slot.");
  const byId = new Map(pools.map((pool) => [pool.id, pool]));
  const taken = new Set<string>();
  return rule.slots.map(({ pool: id, rank }, i) => {
    const pool = byId.get(id);
    if (pool === undefined)
      throw new Error(`Placement ${i + 1} references unknown pool "${id}".`);
    if (!Number.isInteger(rank) || rank < 1)
      throw new Error(`Placement ${i + 1} rank must be a positive integer.`);
    const key = `${rank}:${id}`;
    if (taken.has(key))
      throw new Error(
        `Placement ${i + 1} repeats rank ${rank} of pool "${id}".`,
      );
    taken.add(key);
    return { source: { pool: id, rank }, pool };
  });
}

/** Placements a rule takes, in downstream seed order (slot i = seed i + 1). */
export function expandRule(
  rule: QualificationRule,
  poolIds: readonly string[],
): PlacementRef[] {
  checkPoolIds(poolIds);
  return expand(
    rule,
    poolIds.map((id) => ({ id })),
  ).map(({ source }) => source);
}

const inconsistentTie = (pool: string, entrant: string): Error =>
  new Error(
    `Pool "${pool}" has an inconsistent tie for "${entrant}": level entrants must hold adjacent ranks and list each other.`,
  );

function readTies(pool: QualificationPool): Map<string, Tie> {
  const index = new Map(pool.standings.map((row, i) => [row.entrant, i]));
  const spans = pool.standings.map(({ entrant, unresolvedTieWith }, i) => {
    const members = new Set([i]);
    for (const other of unresolvedTieWith) {
      const at = index.get(other);
      if (at === undefined || members.has(at))
        throw inconsistentTie(pool.id, entrant);
      members.add(at);
    }
    const start = Math.min(...members);
    if (Math.max(...members) - start + 1 !== members.size)
      throw inconsistentTie(pool.id, entrant);
    return { entrant, start, size: members.size };
  });
  const ties = new Map<string, Tie>();
  spans.forEach(({ entrant, start, size }, i) => {
    const run = spans.slice(start, start + size);
    if (run.some((other) => other.start !== start || other.size !== size))
      throw inconsistentTie(pool.id, entrant);
    if (size === 1 || i !== start) return;
    const tie: Tie = {
      start,
      members: run.map((other) => other.entrant),
      settled: false,
    };
    for (const member of tie.members) ties.set(member, tie);
  });
  return ties;
}

function readPools(pools: readonly QualificationPool[]): PoolState[] {
  checkPoolIds(pools.map((pool) => pool.id));
  const poolOf = new Map<string, string>();
  return pools.map((pool) => {
    pool.standings.forEach(({ entrant, rank }, i) => {
      if (typeof entrant !== "string" || entrant.trim() === "")
        throw new Error(`Pool "${pool.id}" has an entrant with an empty id.`);
      const seen = poolOf.get(entrant);
      if (seen === pool.id)
        throw new Error(
          `Entrant "${entrant}" appears twice in pool "${pool.id}".`,
        );
      if (seen !== undefined)
        throw new Error(
          `Entrant "${entrant}" appears in pools "${seen}" and "${pool.id}".`,
        );
      poolOf.set(entrant, pool.id);
      if (rank !== i + 1)
        throw new Error(
          `Pool "${pool.id}" standings must be ranked 1 to ${pool.standings.length} in order.`,
        );
    });
    return {
      id: pool.id,
      complete: pool.complete,
      occupants: pool.standings.map((row) => row.entrant),
      ties: readTies(pool),
    };
  });
}

/**
 * A resolution must order exactly one current tie of a complete pool: a
 * correction can dissolve or reshape a tie, and a stale decision must fail
 * loudly rather than reorder entrants who are no longer level.
 */
function settle(
  pools: ReadonlyMap<string, PoolState>,
  resolution: TieResolution,
): void {
  const pool = pools.get(resolution.pool);
  if (pool === undefined)
    throw new Error(
      `Tie resolution references unknown pool "${resolution.pool}".`,
    );
  const label = `Tie resolution for pool "${pool.id}"`;
  if (!pool.complete)
    throw new Error(
      `${label} cannot apply before every match of the pool has a result.`,
    );
  const ties = resolution.order.map((entrant) => {
    const tie = pool.ties.get(entrant);
    if (tie !== undefined) return tie;
    throw new Error(
      pool.occupants.includes(entrant)
        ? `${label} names "${entrant}", who is no longer tied.`
        : `${label} names "${entrant}", who is not in the pool.`,
    );
  });
  const [tie] = ties;
  if (tie === undefined) throw new Error(`${label} orders no entrant.`);
  if (
    resolution.order.length !== tie.members.length ||
    new Set(resolution.order).size !== resolution.order.length ||
    ties.some((other) => other !== tie)
  )
    throw new Error(
      `${label} must order exactly the tied entrants ${tie.members.map((m) => `"${m}"`).join(", ")}.`,
    );
  if (tie.settled)
    throw new Error(
      `${label} orders a tie another resolution already settled.`,
    );
  tie.settled = true;
  resolution.order.forEach((entrant, i) => {
    pool.occupants[tie.start + i] = entrant;
  });
}

function slotOf(
  pool: PoolState,
  source: PlacementRef,
  seed: number,
): QualificationSlot {
  const slot = (
    status: SlotStatus,
    entrant: string | null = null,
    tiedWith: string[] = [],
  ): QualificationSlot => ({ seed, source, entrant, status, tiedWith });
  if (!pool.complete) return slot("pending");
  const entrant = pool.occupants[source.rank - 1];
  if (entrant === undefined) return slot("vacant");
  const tie = pool.ties.get(entrant);
  if (tie === undefined || tie.settled) return slot("qualified", entrant);
  return slot("tied", null, [...tie.members]);
}

function seedingOf(
  slots: readonly QualificationSlot[],
  insufficient: "refuse" | "compact",
): string[] | null {
  const seeding: string[] = [];
  for (const slot of slots) {
    if (slot.status === "pending" || slot.status === "tied") return null;
    if (slot.status === "vacant" && insufficient === "refuse") return null;
    if (slot.entrant !== null) seeding.push(slot.entrant);
  }
  return seeding.length >= 2 ? seeding : null;
}

/**
 * Fills every downstream seed of `rule` from the pools' standings. A slot is
 * `pending` until its pool is complete, `tied` while the entrant at its rank
 * is level with others and no resolution orders them, `vacant` when its
 * complete pool has fewer entrants than the rank, else `qualified`. Vacant
 * slots either block the seeding or, with `insufficient: "compact"`, are
 * dropped so lower seeds move up. A seeding needs at least two entrants.
 */
export function qualify(
  pools: readonly QualificationPool[],
  rule: QualificationRule,
  options: QualificationOptions = {},
): QualificationResult {
  const insufficient = options.insufficient ?? "refuse";
  if (insufficient !== "refuse" && insufficient !== "compact")
    throw new Error(
      `Unknown insufficient qualifier mode "${String(insufficient)}".`,
    );
  const states = readPools(pools);
  const placements = expand(rule, states);
  const byId = new Map(states.map((state) => [state.id, state]));
  for (const resolution of options.tieResolutions ?? [])
    settle(byId, resolution);
  const slots = placements.map(({ source, pool }, i) =>
    slotOf(pool, source, i + 1),
  );
  const seeding = seedingOf(slots, insufficient);
  return { slots, seeding, complete: seeding !== null };
}

/**
 * Seeds whose entrant or status differs between two results of the same
 * rule, in seed order: the audit trail of a recalculation.
 */
export function diffQualification(
  previous: QualificationResult,
  next: QualificationResult,
): QualificationChange[] {
  const changes: QualificationChange[] = [];
  const length = Math.max(previous.slots.length, next.slots.length);
  for (let i = 0; i < length; i++) {
    const before = previous.slots[i];
    const after = next.slots[i];
    if (
      before === undefined ||
      after === undefined ||
      after.source.pool !== before.source.pool ||
      after.source.rank !== before.source.rank
    )
      throw new Error(
        "Qualification results of different rules cannot be diffed.",
      );
    if (after.entrant !== before.entrant || after.status !== before.status)
      changes.push({
        seed: after.seed,
        source: { ...after.source },
        before: before.entrant,
        after: after.entrant,
        beforeStatus: before.status,
        afterStatus: after.status,
      });
  }
  return changes;
}

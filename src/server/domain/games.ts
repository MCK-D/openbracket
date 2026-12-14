export const GAME_CATEGORIES = [
  "ESPORT",
  "BOARD_GAME",
  "CARD_GAME",
  "PHYSICAL_SPORT",
  "OTHER",
] as const;
export type GameCategory = (typeof GAME_CATEGORIES)[number];

export const STAT_TYPES = ["INTEGER", "DECIMAL", "BOOLEAN", "CHOICE"] as const;
export type StatType = (typeof STAT_TYPES)[number];

/** `ENTRANT` stats describe a whole solo player or team; `PLAYER` stats describe one roster member. */
export const STAT_SCOPES = ["ENTRANT", "PLAYER"] as const;
export type StatScope = (typeof STAT_SCOPES)[number];

export const STAT_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
export const MAX_CHOICE_OPTIONS = 20;

export type StatDefinition = {
  key: string;
  label: string;
  type: StatType;
  scope: StatScope;
  min: number | null;
  max: number | null;
  options: readonly string[];
  required: boolean;
  /** A retired statistic keeps its history but is refused in new rounds. */
  retired: boolean;
};

export type GameCatalog = {
  characters: readonly string[];
  maps: readonly string[];
  stats: readonly StatDefinition[];
};

/** Who played the round. Solo entrants have no roster; a team lists its players' nicknames. */
export type RoundParticipant = {
  entrantId: string;
  players: readonly string[];
};

export type StatValue = number | boolean | string;
export type RoundStatInput = {
  key: string;
  entrantId: string;
  playerId?: string | null;
  value: unknown;
};
export type RoundSelectionInput = {
  entrantId: string;
  playerId?: string | null;
  character: string;
};
export type RoundInput = {
  map?: string | null;
  selections?: readonly RoundSelectionInput[];
  stats?: readonly RoundStatInput[];
};

export type ValidatedRound = {
  map: string | null;
  selections: {
    entrantId: string;
    playerId: string | null;
    character: string;
  }[];
  stats: {
    key: string;
    entrantId: string;
    playerId: string | null;
    value: StatValue;
  }[];
};

export type ValidationIssue = { path: string; message: string };
export type RoundValidation =
  | { ok: true; round: ValidatedRound }
  | { ok: false; issues: ValidationIssue[] };

/** Case- and width-insensitive key used to keep names unique within a catalog. */
export function normalizeName(name: string): string {
  return name.normalize("NFKC").trim().toLowerCase();
}

export type StatDefinitionInput = {
  key: string;
  label: string;
  type: StatType;
  scope: StatScope;
  min?: number | null;
  max?: number | null;
  options?: readonly string[];
};

/** Checks a definition before it is stored. Each issue's `path` is the offending field. */
export function validateStatDefinition(
  stat: StatDefinitionInput,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const min = stat.min ?? null;
  const max = stat.max ?? null;
  const options = stat.options ?? [];
  const numeric = stat.type === "INTEGER" || stat.type === "DECIMAL";

  if (!STAT_KEY_PATTERN.test(stat.key))
    issues.push({
      path: "key",
      message:
        "Use a key of lowercase letters, digits and underscores, starting with a letter (40 characters at most).",
    });
  if (!numeric && (min !== null || max !== null))
    issues.push({
      path: "min",
      message: "Only numeric statistics can have a minimum or maximum.",
    });
  if (numeric) {
    if (stat.type === "INTEGER") {
      for (const [path, bound] of [
        ["min", min],
        ["max", max],
      ] as const)
        if (bound !== null && !Number.isSafeInteger(bound))
          issues.push({
            path,
            message: "Integer bounds must be whole numbers.",
          });
    }
    if (min !== null && max !== null && min > max)
      issues.push({
        path: "max",
        message: "The maximum must not be below the minimum.",
      });
  }
  if (stat.type === "CHOICE") {
    const keys = options.map(normalizeName);
    if (options.length < 2 || options.length > MAX_CHOICE_OPTIONS)
      issues.push({
        path: "options",
        message: `A choice statistic needs 2 to ${MAX_CHOICE_OPTIONS} options.`,
      });
    else if (new Set(keys).size !== keys.length)
      issues.push({ path: "options", message: "Options must be distinct." });
  } else if (options.length)
    issues.push({
      path: "options",
      message: "Only choice statistics have options.",
    });
  return issues;
}

function checkValue(
  stat: StatDefinition,
  value: unknown,
): { value: StatValue } | { message: string } {
  switch (stat.type) {
    case "BOOLEAN":
      return typeof value === "boolean"
        ? { value }
        : { message: `${stat.label} must be true or false.` };
    case "CHOICE": {
      const wanted = typeof value === "string" ? normalizeName(value) : null;
      const option = stat.options.find((o) => normalizeName(o) === wanted);
      return option === undefined
        ? {
            message: `${stat.label} must be one of: ${stat.options.join(", ")}.`,
          }
        : { value: option };
    }
    case "INTEGER":
    case "DECIMAL": {
      if (typeof value !== "number" || !Number.isFinite(value))
        return { message: `${stat.label} must be a number.` };
      if (stat.type === "INTEGER" && !Number.isSafeInteger(value))
        return { message: `${stat.label} must be a whole number.` };
      if (stat.min !== null && value < stat.min)
        return { message: `${stat.label} must be at least ${stat.min}.` };
      if (stat.max !== null && value > stat.max)
        return { message: `${stat.label} must be at most ${stat.max}.` };
      return { value };
    }
  }
}

/**
 * Validates one round (a game within a series) against the game's catalog. It
 * collects every problem instead of stopping at the first, so an import can show
 * all of them per row. Map and character names are matched ignoring case and
 * returned in the catalog's spelling. Pure: nothing is stored or mutated.
 */
export function validateRound(
  catalog: GameCatalog,
  participants: readonly RoundParticipant[],
  input: RoundInput,
): RoundValidation {
  const issues: ValidationIssue[] = [];
  const entrants = new Map(participants.map((p) => [p.entrantId, p]));
  const definitions = new Map(catalog.stats.map((s) => [s.key, s]));

  /** Resolves the roster member a row refers to; `undefined` means an issue was reported. */
  const resolvePlayer = (
    path: string,
    entrantId: string,
    playerId: string | null | undefined,
  ): string | null | undefined => {
    const participant = entrants.get(entrantId);
    if (!participant) {
      issues.push({ path, message: "This entrant did not play the round." });
      return undefined;
    }
    if (playerId === undefined || playerId === null) return null;
    const player = participant.players.find(
      (name) => normalizeName(name) === normalizeName(playerId),
    );
    if (player === undefined) {
      issues.push({
        path,
        message: `${playerId} is not on this entrant's roster.`,
      });
      return undefined;
    }
    return player;
  };

  let map: string | null = null;
  if (input.map !== undefined && input.map !== null) {
    const found = catalog.maps.find(
      (name) => normalizeName(name) === normalizeName(input.map!),
    );
    if (found === undefined)
      issues.push({
        path: "map",
        message: catalog.maps.length
          ? `Unknown map "${input.map}".`
          : "This game has no maps.",
      });
    else map = found;
  }

  const selections: ValidatedRound["selections"] = [];
  const seenSelections = new Set<string>();
  (input.selections ?? []).forEach((selection, index) => {
    const path = `selections[${index}]`;
    const character = catalog.characters.find(
      (name) => normalizeName(name) === normalizeName(selection.character),
    );
    if (character === undefined)
      issues.push({
        path: `${path}.character`,
        message: catalog.characters.length
          ? `Unknown character "${selection.character}".`
          : "This game has no characters.",
      });
    const player = resolvePlayer(path, selection.entrantId, selection.playerId);
    if (character === undefined || player === undefined) return;
    const slot = `${selection.entrantId}\u0000${player ?? ""}`;
    if (seenSelections.has(slot))
      return void issues.push({
        path,
        message: "A character is already recorded for this entrant or player.",
      });
    seenSelections.add(slot);
    selections.push({
      entrantId: selection.entrantId,
      playerId: player,
      character,
    });
  });

  const stats: ValidatedRound["stats"] = [];
  const seenStats = new Set<string>();
  (input.stats ?? []).forEach((row, index) => {
    const path = `stats[${index}]`;
    const stat = definitions.get(row.key);
    if (!stat)
      return void issues.push({
        path: `${path}.key`,
        message: `Unknown statistic "${row.key}".`,
      });
    if (stat.retired)
      return void issues.push({
        path: `${path}.key`,
        message: `${stat.label} is retired and cannot be recorded.`,
      });
    const player = resolvePlayer(path, row.entrantId, row.playerId);
    if (player === undefined) return;
    if (stat.scope === "ENTRANT" && player !== null)
      return void issues.push({
        path,
        message: `${stat.label} is recorded per entrant, not per player.`,
      });
    if (stat.scope === "PLAYER" && player === null)
      return void issues.push({
        path,
        message: `${stat.label} is recorded per player: name the player.`,
      });
    const checked = checkValue(stat, row.value);
    if ("message" in checked)
      return void issues.push({
        path: `${path}.value`,
        message: checked.message,
      });
    const slot = `${stat.key}\u0000${row.entrantId}\u0000${player ?? ""}`;
    if (seenStats.has(slot))
      return void issues.push({
        path,
        message: `${stat.label} is already recorded for this entrant or player.`,
      });
    seenStats.add(slot);
    stats.push({
      key: stat.key,
      entrantId: row.entrantId,
      playerId: player,
      value: checked.value,
    });
  });

  for (const stat of catalog.stats) {
    if (!stat.required || stat.retired) continue;
    for (const participant of participants) {
      // A solo entrant has no roster, so a per-player statistic cannot apply to it.
      const subjects =
        stat.scope === "ENTRANT" ? [""] : [...participant.players];
      for (const subject of subjects)
        if (
          !seenStats.has(
            `${stat.key}\u0000${participant.entrantId}\u0000${subject}`,
          )
        )
          issues.push({
            path: "stats",
            message: `${stat.label} is required for ${
              subject || `entrant ${participant.entrantId}`
            }.`,
          });
    }
  }

  return issues.length
    ? { ok: false, issues }
    : { ok: true, round: { map, selections, stats } };
}

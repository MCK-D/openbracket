export const IMPORT_FORMATS = ["csv", "json"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

export const IMPORT_LIMITS = { maxBytes: 262_144, maxRows: 256 } as const;

/** `line` is 1-based: a CSV record's first physical line (the header is line 1) or a JSON array index + 1; 0 for the whole file. */
export type RowError = {
  line: number;
  field: string | null;
  message: string;
};

export type EntrantRow = {
  line: number;
  name: string;
  seed: number | null;
  players: string[];
};
export type ResultRow = {
  line: number;
  matchId: string;
  score: [number, number];
};

export type ImportPreview<Row> = {
  format: ImportFormat;
  /** Rows that passed every check, in file order. */
  rows: Row[];
  errors: RowError[];
  /** At least one row and no error: the file can be applied. */
  ok: boolean;
};

const NICKNAME = /^[^\p{Cc}\p{Cf}]+$/u;
const MAX_NAME = 60;
const MAX_PLAYERS = 16;
const MAX_SEED = 999_999_999;
const MATCH_ID = /^[A-Za-z0-9-]{1,40}$/;
const ENTRANT_COLUMNS = ["name", "seed", "players"] as const;
const RESULT_COLUMNS = ["match", "home_score", "away_score"] as const;

const normalized = (value: string) => value.normalize("NFKC").toLowerCase();
const shown = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

type RawRow = { line: number; cells: Record<string, unknown> };
type Rows = { raw: RawRow[]; errors: RowError[]; fileError: RowError | null };

const fileProblem = (line: number, message: string): Rows => ({
  raw: [],
  errors: [],
  fileError: { line, field: null, message },
});

/** RFC 4180 records: quoted fields may hold commas, quotes ("") and newlines. */
function tokenizeCsv(
  text: string,
):
  | { records: { line: number; cells: string[]; error?: string }[] }
  | { unterminatedAt: number } {
  const records: { line: number; cells: string[]; error?: string }[] = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const startLine = line;
    const cells: string[] = [];
    let error: string | undefined;
    let quotedCell = false;
    for (;;) {
      if (text[i] === '"') {
        quotedCell = true;
        const openedAt = line;
        let value = "";
        i++;
        for (;;) {
          if (i >= text.length) return { unterminatedAt: openedAt };
          const c = text[i]!;
          if (c === '"') {
            if (text[i + 1] === '"') {
              value += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          if (c === "\n") line++;
          value += c;
          i++;
        }
        cells.push(value);
        if (i < text.length && !",\r\n".includes(text[i]!)) {
          error = "Unexpected text after a closing quote.";
          while (i < text.length && !",\r\n".includes(text[i]!)) i++;
        }
      } else {
        let value = "";
        while (i < text.length && !",\r\n".includes(text[i]!))
          value += text[i++];
        if (value.includes('"'))
          error = "A quote may only start a quoted field.";
        cells.push(value);
      }
      if (text[i] === ",") {
        i++;
        continue;
      }
      break;
    }
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    if (i < text.length) {
      i++;
      line++;
    }
    const blank = cells.length === 1 && cells[0] === "" && !quotedCell;
    if (!blank)
      records.push({ line: startLine, cells, ...(error && { error }) });
  }
  return { records };
}

function csvRows(
  text: string,
  columns: readonly string[],
  required: readonly string[],
): Rows {
  const tokens = tokenizeCsv(text);
  if ("unterminatedAt" in tokens)
    return fileProblem(
      tokens.unterminatedAt,
      "A quoted field is never closed.",
    );
  const [header, ...records] = tokens.records;
  if (!header) return fileProblem(0, "The file is empty.");
  const names = header.cells.map((cell) => cell.trim().toLowerCase());
  const unknown = names.find((name) => !columns.includes(name));
  if (unknown !== undefined)
    return fileProblem(
      header.line,
      `Unknown column "${shown(unknown)}". Use: ${columns.join(", ")}.`,
    );
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined)
    return fileProblem(header.line, `Column "${repeated}" appears twice.`);
  const missing = required.find((name) => !names.includes(name));
  if (missing !== undefined)
    return fileProblem(header.line, `The header needs a "${missing}" column.`);
  if (records.length > IMPORT_LIMITS.maxRows)
    return fileProblem(
      0,
      `The file has more than ${IMPORT_LIMITS.maxRows} rows.`,
    );

  const errors: RowError[] = [];
  const raw: RawRow[] = [];
  for (const record of records) {
    if (record.error)
      errors.push({ line: record.line, field: null, message: record.error });
    else if (record.cells.length !== names.length)
      errors.push({
        line: record.line,
        field: null,
        message: `Expected ${names.length} values but found ${record.cells.length}.`,
      });
    else
      raw.push({
        line: record.line,
        cells: Object.fromEntries(
          names.map((name, index) => [name, record.cells[index]]),
        ),
      });
  }
  return { raw, errors, fileError: null };
}

function jsonRows(text: string, key: string, allowed: readonly string[]): Rows {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return fileProblem(0, "The file is not valid JSON.");
  }
  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document) ||
    Object.keys(document).some((k) => k !== key)
  )
    return fileProblem(
      0,
      `The file must be an object with only a "${key}" array.`,
    );
  const list = (document as Record<string, unknown>)[key];
  if (!Array.isArray(list))
    return fileProblem(
      0,
      `The file must be an object with only a "${key}" array.`,
    );
  if (list.length > IMPORT_LIMITS.maxRows)
    return fileProblem(
      0,
      `The file has more than ${IMPORT_LIMITS.maxRows} rows.`,
    );

  const errors: RowError[] = [];
  const raw: RawRow[] = [];
  list.forEach((item: unknown, index) => {
    const line = index + 1;
    if (typeof item !== "object" || item === null || Array.isArray(item))
      return void errors.push({
        line,
        field: null,
        message: "Each entry must be an object.",
      });
    const unknown = Object.keys(item).find((k) => !allowed.includes(k));
    if (unknown !== undefined)
      return void errors.push({
        line,
        field: unknown.slice(0, 40),
        message: "Unknown field.",
      });
    raw.push({ line, cells: item as Record<string, unknown> });
  });
  return { raw, errors, fileError: null };
}

function load(
  format: ImportFormat,
  text: string,
  spec: {
    key: string;
    csv: readonly string[];
    required: readonly string[];
    json: readonly string[];
  },
): Rows {
  if (!IMPORT_FORMATS.includes(format))
    throw new Error(`Unknown import format "${String(format)}".`);
  if (new TextEncoder().encode(text).length > IMPORT_LIMITS.maxBytes)
    return fileProblem(
      0,
      `The file is larger than ${IMPORT_LIMITS.maxBytes / 1024} KB.`,
    );
  const body = text.replace(/^\uFEFF/, "");
  if (body.trim() === "") return fileProblem(0, "The file is empty.");
  return format === "csv"
    ? csvRows(body, spec.csv, spec.required)
    : jsonRows(body, spec.key, spec.json);
}

function finish<Row>(
  format: ImportFormat,
  rows: Rows,
  valid: Row[],
  errors: RowError[],
): ImportPreview<Row> {
  if (rows.fileError)
    return { format, rows: [], errors: [rows.fileError], ok: false };
  const all = [...rows.errors, ...errors].sort((a, b) => a.line - b.line);
  if (!all.length && !valid.length)
    all.push({ line: 0, field: null, message: "The file has no rows." });
  return {
    format,
    rows: valid,
    errors: all,
    ok: valid.length > 0 && all.length === 0,
  };
}

function nickname(
  value: unknown,
  line: number,
  field: string,
  errors: RowError[],
): string | null {
  if (typeof value !== "string") {
    errors.push({ line, field, message: "Enter text." });
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_NAME || !NICKNAME.test(trimmed)) {
    errors.push({
      line,
      field,
      message: `Use 1 to ${MAX_NAME} visible characters (got "${shown(value)}").`,
    });
    return null;
  }
  return trimmed;
}

export function parseEntrantImport(
  format: ImportFormat,
  text: string,
): ImportPreview<EntrantRow> {
  const loaded = load(format, text, {
    key: "entrants",
    csv: ENTRANT_COLUMNS,
    required: ["name"],
    json: ENTRANT_COLUMNS,
  });
  if (loaded.fileError) return finish(format, loaded, [], []);

  const errors: RowError[] = [];
  const candidates: (EntrantRow & { bad: boolean })[] = [];
  const nameLine = new Map<string, number>();
  const seedLine = new Map<number, number>();
  const nicknameLine = new Map<string, number>();

  for (const { line, cells } of loaded.raw) {
    const own: RowError[] = [];
    const name = nickname(cells.name, line, "name", own);

    let seed: number | null = null;
    const rawSeed = cells.seed;
    if (rawSeed !== undefined && rawSeed !== null && rawSeed !== "") {
      const ok =
        format === "csv"
          ? typeof rawSeed === "string" && /^[1-9]\d{0,8}$/.test(rawSeed.trim())
          : typeof rawSeed === "number" &&
            Number.isSafeInteger(rawSeed) &&
            rawSeed >= 1 &&
            rawSeed <= MAX_SEED;
      if (ok) seed = Number(rawSeed);
      else
        own.push({
          line,
          field: "seed",
          message: `Seed must be a positive whole number (got "${shown(rawSeed)}").`,
        });
    }

    const players: string[] = [];
    const rawPlayers = cells.players;
    if (rawPlayers !== undefined && rawPlayers !== null && rawPlayers !== "") {
      const items =
        format === "csv" && typeof rawPlayers === "string"
          ? rawPlayers.split(";")
          : rawPlayers;
      if (!Array.isArray(items))
        own.push({
          line,
          field: "players",
          message: "Players must be a list of nicknames.",
        });
      else if (items.length > MAX_PLAYERS)
        own.push({
          line,
          field: "players",
          message: `A roster holds at most ${MAX_PLAYERS} players.`,
        });
      else
        for (const item of items) {
          const player = nickname(item, line, "players", own);
          if (player === null) continue;
          if (players.some((p) => normalized(p) === normalized(player)))
            own.push({
              line,
              field: "players",
              message: `"${shown(player)}" is listed twice.`,
            });
          else players.push(player);
        }
    }

    if (name !== null) {
      const earlier = nameLine.get(normalized(name));
      if (earlier !== undefined)
        own.push({
          line,
          field: "name",
          message: `Already used on line ${earlier}.`,
        });
      else nameLine.set(normalized(name), line);
    }
    if (seed !== null) {
      const earlier = seedLine.get(seed);
      if (earlier !== undefined)
        own.push({
          line,
          field: "seed",
          message: `Seed ${seed} is already used on line ${earlier}.`,
        });
      else seedLine.set(seed, line);
    }
    for (const player of players) {
      const earlier = nicknameLine.get(normalized(player));
      if (earlier !== undefined)
        own.push({
          line,
          field: "players",
          message: `"${shown(player)}" is already on the team of line ${earlier}.`,
        });
      else nicknameLine.set(normalized(player), line);
    }

    errors.push(...own);
    candidates.push({
      line,
      name: name ?? "",
      seed,
      players,
      bad: own.length > 0,
    });
  }

  const sound = candidates.filter((row) => !row.bad);
  if (sound.some((row) => row.seed !== null))
    for (const row of sound)
      if (row.seed === null) {
        row.bad = true;
        errors.push({
          line: row.line,
          field: "seed",
          message: "Give every entrant a seed or none.",
        });
      }
  const valid = candidates
    .filter((row) => !row.bad)
    .map(({ line, name, seed, players }) => ({ line, name, seed, players }));
  return finish(format, loaded, valid, errors);
}

export function parseResultImport(
  format: ImportFormat,
  text: string,
): ImportPreview<ResultRow> {
  const loaded = load(format, text, {
    key: "results",
    csv: RESULT_COLUMNS,
    required: RESULT_COLUMNS,
    json: ["match", "score"],
  });
  if (loaded.fileError) return finish(format, loaded, [], []);

  const errors: RowError[] = [];
  const valid: ResultRow[] = [];
  const matchLine = new Map<string, number>();

  for (const { line, cells } of loaded.raw) {
    const own: RowError[] = [];
    const match = typeof cells.match === "string" ? cells.match.trim() : null;
    if (match === null || !MATCH_ID.test(match))
      own.push({
        line,
        field: "match",
        message: `Enter a match id such as W1-1 (got "${shown(cells.match)}").`,
      });

    const scores: [string, unknown][] =
      format === "csv"
        ? [
            ["home_score", cells.home_score],
            ["away_score", cells.away_score],
          ]
        : Array.isArray(cells.score) && cells.score.length === 2
          ? [
              ["score", (cells.score as unknown[])[0]],
              ["score", (cells.score as unknown[])[1]],
            ]
          : [];
    if (!scores.length)
      own.push({
        line,
        field: "score",
        message: "Score must be a list of two numbers, home then away.",
      });
    const parsed: number[] = [];
    for (const [field, value] of scores) {
      const ok =
        format === "csv"
          ? typeof value === "string" && /^[0-3]$/.test(value.trim())
          : typeof value === "number" &&
            Number.isInteger(value) &&
            value >= 0 &&
            value <= 3;
      if (ok) parsed.push(Number(value));
      else
        own.push({
          line,
          field,
          message: `A score is a whole number from 0 to 3 (got "${shown(value)}").`,
        });
    }
    if (parsed.length === 2 && parsed[0] === parsed[1])
      own.push({
        line,
        field: "score",
        message: "Enter a final score with a winner.",
      });

    if (match !== null && MATCH_ID.test(match)) {
      const earlier = matchLine.get(match);
      if (earlier !== undefined)
        own.push({
          line,
          field: "match",
          message: `Match ${match} already has a result on line ${earlier}.`,
        });
      else matchLine.set(match, line);
    }
    errors.push(...own);
    if (!own.length)
      valid.push({ line, matchId: match!, score: [parsed[0]!, parsed[1]!] });
  }
  return finish(format, loaded, valid, errors);
}

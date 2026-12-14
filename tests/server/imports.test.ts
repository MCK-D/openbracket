import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  IMPORT_LIMITS,
  parseEntrantImport,
  parseResultImport,
} from "~/server/domain/imports";

const messages = (preview: { errors: { message: string }[] }) =>
  preview.errors.map((e) => e.message);

describe("CSV tokenizing", () => {
  it("keeps commas and doubled quotes inside quoted fields", () => {
    const preview = parseEntrantImport(
      "csv",
      'name,players\n"Falcons, The",Ana;Bo\n"Blue ""Storm"" Crew",Cy\n',
    );
    expect(preview.errors).toEqual([]);
    expect(preview.rows.map((r) => r.name)).toEqual([
      "Falcons, The",
      'Blue "Storm" Crew',
    ]);
    expect(preview.rows[0]?.players).toEqual(["Ana", "Bo"]);
  });

  it("reports physical line numbers when a quoted field spans lines", () => {
    // A line break is not a visible character, so the name is refused, but the record after it must still be line 4.
    const preview = parseEntrantImport(
      "csv",
      'name,seed\n"two\nlines",1\nSolo,x\n',
    );
    expect(preview.errors).toEqual([
      expect.objectContaining({ line: 2, field: "name" }),
      expect.objectContaining({ line: 4, field: "seed" }),
    ]);
  });

  it("accepts a byte-order mark, CRLF, blank lines and a missing final newline", () => {
    const preview = parseResultImport(
      "csv",
      "\uFEFFmatch,home_score,away_score\r\nW1-0,2,1\r\n\r\nW1-1,0,2",
    );
    expect(preview.ok).toBe(true);
    expect(preview.rows).toEqual([
      { line: 2, matchId: "W1-0", score: [2, 1] },
      { line: 4, matchId: "W1-1", score: [0, 2] },
    ]);
  });

  it("refuses an unterminated quote, text after a closing quote and a bare quote", () => {
    expect(parseEntrantImport("csv", 'name\n"open').errors).toEqual([
      expect.objectContaining({ line: 2 }),
    ]);
    expect(parseEntrantImport("csv", 'name\n"a"b\n').errors[0]?.line).toBe(2);
    expect(parseEntrantImport("csv", 'name\nab"c\n').errors[0]?.line).toBe(2);
  });
});

describe("entrant rows", () => {
  it("reports every problem together with its line and field", () => {
    const preview = parseEntrantImport(
      "csv",
      [
        "name,seed,players",
        "Alpha,1,Ana;Bo",
        "alpha,2,",
        "Beta,1,",
        "Gamma,2,Bo",
        "Delta,0,",
        ",3,",
      ].join("\n"),
    );
    expect(
      preview.errors.map(({ line, field, message }) => [line, field, message]),
    ).toEqual([
      [3, "name", "Already used on line 2."],
      [4, "seed", "Seed 1 is already used on line 2."],
      [5, "seed", "Seed 2 is already used on line 3."],
      [5, "players", '"Bo" is already on the team of line 2.'],
      [6, "seed", 'Seed must be a positive whole number (got "0").'],
      [7, "name", expect.stringContaining("Use 1 to 60")],
    ]);
    expect(preview.ok).toBe(false);
    expect(preview.rows.map((r) => r.name)).toEqual(["Alpha"]);
  });

  it("compares names ignoring case and Unicode width", () => {
    const preview = parseEntrantImport("csv", "name\nＡlpha\nalpha\n");
    expect(preview.errors).toEqual([
      expect.objectContaining({ line: 3, field: "name" }),
    ]);
  });

  it("wants every entrant seeded or none", () => {
    const preview = parseEntrantImport("csv", "name,seed\nA,1\nB,\nC,3\n");
    expect(preview.errors).toEqual([
      {
        line: 3,
        field: "seed",
        message: "Give every entrant a seed or none.",
      },
    ]);
    expect(parseEntrantImport("csv", "name\nA\nB\n").ok).toBe(true);
  });

  it("limits rosters and rejects repeated or invisible nicknames", () => {
    const sixteen = Array.from({ length: 17 }, (_, i) => `p${i}`).join(";");
    expect(
      parseEntrantImport("csv", `name,players\nT,${sixteen}\n`).errors[0]
        ?.message,
    ).toContain("at most 16");
    expect(
      parseEntrantImport("csv", "name,players\nT,Ana;ANA\n").errors[0]?.field,
    ).toBe("players");
    expect(parseEntrantImport("csv", "name\nbad\u200Bname\n").ok).toBe(false);
    expect(parseEntrantImport("csv", "name,players\nT,Ana;;Bo\n").ok).toBe(
      false,
    );
  });

  it("never echoes more than the start of an offending value", () => {
    const long = "9".repeat(500);
    const [error] = parseEntrantImport("csv", `name,seed\nA,${long}\n`).errors;
    expect(error?.message.length).toBeLessThan(120);
  });
});

describe("JSON files", () => {
  it("is strict about shape, keys and types", () => {
    expect(parseEntrantImport("json", "[]").errors[0]?.line).toBe(0);
    expect(
      parseEntrantImport("json", '{"entrants":[],"extra":1}').errors[0]?.line,
    ).toBe(0);
    expect(parseEntrantImport("json", '{"entrants":{}}').ok).toBe(false);
    const preview = parseEntrantImport(
      "json",
      JSON.stringify({
        entrants: [
          { name: "A", seed: "1" },
          { name: "B", color: "red" },
          "oops",
          { name: "C", seed: 2.5 },
          { name: 7 },
          { name: "D", players: "Ana" },
        ],
      }),
    );
    expect(preview.errors.map((e) => [e.line, e.field])).toEqual([
      [1, "seed"],
      [2, "color"],
      [3, null],
      [4, "seed"],
      [5, "name"],
      [6, "players"],
    ]);
    expect(preview.rows).toEqual([]);
  });

  it("reads results as a [home, away] pair of JSON numbers", () => {
    const rows = (results: unknown[]) =>
      parseResultImport("json", JSON.stringify({ results }));
    expect(rows([{ match: "W1-0", score: [2, 1] }]).ok).toBe(true);
    for (const score of [["2", "1"], [2], [2, 1, 0], 3, [2.0, 1.5], [4, 0]])
      expect(rows([{ match: "W1-0", score }]).ok).toBe(false);
    expect(rows([{ match: "W1-0" }]).errors[0]?.field).toBe("score");
  });
});

describe("result rows", () => {
  it("refuses ties, out of range scores and digits that are not plain", () => {
    const run = (home: string, away: string) =>
      parseResultImport(
        "csv",
        `match,home_score,away_score\nW1-0,${home},${away}\n`,
      );
    expect(run("1", "1").errors[0]?.message).toBe(
      "Enter a final score with a winner.",
    );
    for (const bad of ["4", "-1", "2.0", "+2", "1e0", "", " ", "two"])
      expect(run(bad, "1").ok).toBe(false);
    expect(run(" 2 ", "1").ok).toBe(true);
  });

  it("refuses a match scored twice and a malformed match id", () => {
    const preview = parseResultImport(
      "csv",
      "match,home_score,away_score\nW1-0,2,0\nW1-0,0,2\nW 1,2,0\n",
    );
    expect(preview.errors).toEqual([
      expect.objectContaining({ line: 3, field: "match" }),
      expect.objectContaining({ line: 4, field: "match" }),
    ]);
    expect(messages(preview)[0]).toContain("line 2");
  });
});

describe("file rules", () => {
  it.each([
    ["csv", ""],
    ["csv", "  \n\n"],
    ["json", "   "],
  ] as const)("refuses an empty %s file", (format, text) => {
    expect(parseEntrantImport(format, text).errors).toEqual([
      expect.objectContaining({ line: 0, message: "The file is empty." }),
    ]);
  });

  it("checks the size before parsing", () => {
    const preview = parseEntrantImport("json", "{".repeat(300_000));
    expect(preview.errors[0]?.message).toContain("larger than 256 KB");
    const multibyte = parseEntrantImport("csv", `name\n${"é".repeat(140_000)}`);
    expect(multibyte.errors[0]?.message).toContain("larger than");
  });

  it("accepts exactly the row limit and refuses one more", () => {
    const csv = (n: number) =>
      `name\n${Array.from({ length: n }, (_, i) => `E${i}`).join("\n")}\n`;
    expect(parseEntrantImport("csv", csv(IMPORT_LIMITS.maxRows)).ok).toBe(true);
    const over = parseEntrantImport("csv", csv(IMPORT_LIMITS.maxRows + 1));
    expect(over.ok).toBe(false);
    expect(over.rows).toEqual([]);
  });

  it("explains bad headers and rows of the wrong width", () => {
    expect(parseEntrantImport("csv", "nom\nA\n").errors[0]).toMatchObject({
      line: 1,
      message: expect.stringContaining("Unknown column"),
    });
    expect(
      parseEntrantImport("csv", "name,name\nA,B\n").errors[0]?.message,
    ).toBe('Column "name" appears twice.');
    expect(parseEntrantImport("csv", "seed\n1\n").errors[0]?.message).toContain(
      '"name" column',
    );
    expect(
      parseResultImport("csv", "match,home_score\nW1-0,1\n").errors[0]?.line,
    ).toBe(1);
    expect(parseEntrantImport("csv", "name,seed\nA\n").errors).toEqual([
      expect.objectContaining({ line: 2 }),
    ]);
  });

  it("says so when a valid file has no rows and does not mutate or vary", () => {
    expect(parseEntrantImport("csv", "name\n").errors[0]?.message).toBe(
      "The file has no rows.",
    );
    const text = "name,seed\nA,1\nB,2\n";
    expect(parseEntrantImport("csv", text)).toEqual(
      parseEntrantImport("csv", text),
    );
  });

  it("only throws for an unknown format, never for bad input", () => {
    expect(() => parseEntrantImport("xml" as never, "<a/>")).toThrow();
    expect(() => parseEntrantImport("json", "{")).not.toThrow();
  });
});

// The container image carries no docs/; the server job in CI, where docs/ exists, still runs this.
describe.skipIf(!existsSync("docs/imports.md"))("docs/imports.md", () => {
  const example = (docs: string, lang: string, kind: string) =>
    new RegExp("```" + lang + " " + kind + "\\n([\\s\\S]*?)```").exec(
      docs,
    )?.[1];

  it("documents examples that the parsers accept", () => {
    const docs = readFileSync("docs/imports.md", "utf8");
    for (const lang of ["csv", "json"] as const) {
      const entrants = parseEntrantImport(
        lang,
        example(docs, lang, "entrants")!,
      );
      expect(entrants.errors).toEqual([]);
      expect(entrants.rows).toHaveLength(2);
      const results = parseResultImport(lang, example(docs, lang, "results")!);
      expect(results.errors).toEqual([]);
      expect(results.rows).toHaveLength(2);
    }
  });
});

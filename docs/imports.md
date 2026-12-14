# File imports

An administrator can bring entrants and results into a managed tournament from a CSV or JSON file. Nothing is stored until the administrator confirms the preview, and an import can be undone while the tournament has not changed since.

## Entrant files

Entrants can be imported while the tournament is in draft or registration. They are added after the entrants already present.

| Column / field | Required | Meaning                                                                                          |
| -------------- | -------- | ------------------------------------------------------------------------------------------------ |
| `name`         | yes      | Solo nickname or team name, 1 to 60 visible characters, unique in the file and in the tournament |
| `seed`         | no       | Positive whole number. Give every entrant a seed or none; seeds only order the new entrants      |
| `players`      | no       | Team rosters only: up to 16 nicknames, separated by `;` in CSV, an array in JSON                 |

```csv entrants
name,seed,players
Red Falcons,1,Ana;Bo;Cy
"Blue ""Storm"" Crew",2,Di;Eli
```

```json entrants
{
  "entrants": [
    { "name": "Red Falcons", "seed": 1, "players": ["Ana", "Bo", "Cy"] },
    { "name": "Blue Storm Crew", "seed": 2, "players": ["Di", "Eli"] }
  ]
}
```

## Result files

Results are final scores of bracket matches, identified by the bracket's match id (`W1-1`, `L2-1`, `GF-1`; see [engines](engines.md)). They are applied in file order, so a later row can score a match that an earlier row made ready.

| Column / field                                                    | Meaning                                                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `match`                                                           | Match id, letters, digits and hyphens, 40 characters at most                    |
| `home_score`, `away_score` (CSV) / `score` (JSON, `[home, away]`) | Games won, whole numbers from 0 to 3, written as plain digits. A tie is refused |

```csv results
match,home_score,away_score
W1-1,2,1
W1-2,0,2
```

```json results
{
  "results": [
    { "match": "W1-1", "score": [2, 1] },
    { "match": "W1-2", "score": [0, 2] }
  ]
}
```

Each result goes through the same checks as a score typed by hand: the match must be ready, and the winner needs exactly the games the series requires. A result that corrects an earlier one clears the later matches it invalidates, which then need new scores.

## Rules and limits

- CSV follows RFC 4180: comma separator, `"` quoting with `""` for a quote, quoted fields may contain commas and line breaks, CRLF or LF. The first line is the header. Column names are case-insensitive; unknown or repeated columns are refused. A leading byte-order mark is ignored.
- JSON is one object with a single `entrants` or `results` array. Unknown keys are refused, and numbers must be JSON numbers, not strings.
- A file is at most 256 KB and 256 rows. The size is checked before anything is parsed.
- Names and nicknames are compared ignoring case and Unicode width. A nickname can appear on one team only, across the file and the existing roster.

## Preview and errors

The preview checks the whole file and the live tournament, then discards everything it did. It reports every problem, not just the first, with the line it belongs to (the physical line of a CSV record, the position in a JSON array, or 0 for the whole file) and the field. A file with any error cannot be applied. An entrant import also refuses a full tournament, a started tournament, and names or nicknames already in use.

A result import stops at the first row the bracket refuses, because later rows may depend on it; fix that row and preview again.

Applying re-checks the file on the server, in one transaction with the tournament's revision: a stale page cannot import over newer changes, and a failure leaves nothing half done. Each import is recorded with the administrator and an audit entry. **Undo** restores the tournament exactly as it was (entrants removed, or the whole bracket and status put back). It is refused once anything else has changed the tournament, including a later import, so imports undo from the latest back.

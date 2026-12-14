# Live dashboard

`/tournaments/<id>/live` is the screen an organizer projects at a LAN: large text, one glance to see what is on now, what comes next and what just finished. It is public for public tournaments and visible to administrators for private ones; anyone else gets a not-found page.

## What it shows

| Section        | Content                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Playing now    | Matches whose two sides are known and that have no result.                                                                             |
| Up next        | Matches waiting for a result before they can start, as soon as one side is known (at most four).                                       |
| Latest results | The five most recent results, newest first; the winner is in bold and announced to screen readers as "(winner)".                       |
| Bracket        | Every round as a list of matches. Byes and skipped matches are never shown. The champion is announced above the sections once decided. |

A tournament run through the bracket engine is read from its bracket state. A tournament that only has a schedule (an imported one) uses the schedule: a match is "now" once its start time has passed without a result.

Not on the screen yet: tournament, global and group rankings, and Pick'em statistics. They depend on the rankings and prediction features, which do not exist yet; the screen has no placeholder for them.

## Staying current

The page subscribes to the tournament's [event stream](architecture.md#live-events) with `EventSource`, starting after the revision it was rendered at, so nothing between rendering and connecting is lost. Events that arrive together (a corrected result rewrites several matches) are applied as one refresh after 400 ms and announced once through a polite live region ("A match result was updated."). The browser reconnects by itself and resumes from the last event; if the connection stays broken for 8 seconds the screen says so in a status message. The page also reloads its data every minute, which is what keeps an imported tournament current and covers networks that block event streams.

## Keyboard, full screen and reading distance

- **Full screen** is a button (`aria-pressed`) and the shortcut Alt+Shift+F, announced with `aria-keyshortcuts`. It fills the screen with the dashboard only; Escape or the same control leaves it. A shortcut that needs a modifier cannot fire while someone types or dictates.
- Every control is reachable with Tab and has a visible focus outline.
- Text scales with the window (`clamp()`): at 1920 × 1080 match names are 40 px or larger, headings 40 px or larger and the title 64 px or larger. These sizes are asserted by the end-to-end test; the viewing distance they suit has not been measured in a real room.
- Reflow: at 320 CSS px (a 1280 px window at 400% zoom) the layout is a single column with no horizontal scrolling. Rounds are lists, not a drawn tree, so nothing needs two-dimensional scrolling.

## Tests

`tests/server/dashboard.test.ts` covers the model (labels, ordering, byes, schedule mode). `tests/e2e/live-dashboard.spec.ts` covers rendering, an accessibility scan, sizes at 1080p, reflow at 320 px, keyboard and full-screen operation, a result recorded in the database appearing without a reload, and a private tournament being hidden.

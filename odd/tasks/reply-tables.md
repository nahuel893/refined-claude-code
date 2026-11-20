# Reply tables fit the transcript column (openskin)

Objective: a markdown table in a reply fits the transcript column beside the docked panel instead of breaking its rows.
Branch: `feat/reply-tables`. Delivery: `exception-ok` (repo policy merges the branch into `main` locally). Test runner: `claude plugin test plugins/openskin`, plus `claude plugin validate plugins/openskin`.

## Specs

- **S1 The problem.** "la ventana del chat no tiene en cuenta el ancho del panel, por eso cuando claude code genera una tabla esta se quiebra." Confirmed live: a ~120-column table breaks with the panel open and draws whole with it closed. The engine's `Markdown` takes no width, and `e.viewport.columns` is the whole screen, not the transcript column.
- **S2 openskin draws the tables (option 1).** "vamos con la opcion 1": openskin finds the tables in a reply and draws them itself: every column starts at its natural width and, when the row does not fit the transcript column, the columns shrink and each cell's text wraps inside its cell, so no row breaks. Assumption: the layout does it (fixed `width` per cell, `flexShrink`), with no arithmetic on the panel's width, so opening, closing or resizing the panel needs no state.
- **S3 Check what it affects.** "revisa bien si hay algo que pueda verse afectado por este cambio." The impact list is recorded in the Log and in the delivery report.
- Assumptions on scope: only the terminal surface (the desktop and other surfaces draw markdown tables themselves); only replies drawn by `drawReply` (`opencodeStyle` on), not the engine-drawn prose of `commandFrames`-only mode; a table inside a fence, a blockquote or an indented list item stays the engine's; a table over 300 cells stays the engine's; cell alignment (`:--:`) is not drawn.
- Assumption on look: a bold `accent` header, a dim `─` rule under each header cell, cells as markdown (inline code, bold, links kept), body rows striped on odd rows with the `surface` color, two columns of space between cells.

## Tasks

| ID | Specs | Route | Status | Commit |
|----|-------|-------|--------|--------|
| T1 | S1-S3 | inline | done, live check pending | 77ab151, c02d40c, 5fee865 |

- T1: `hooks/tables.tsx` (split prose into prose and tables, draw a table), `drawReply` uses it on the terminal, tests, README and CLAUDE.md, openskin version bump.

## Log

- L1 (2026-11-20, user): "escuchame hay un problema, la ventana del chat no tiene en cuenta el ancho del panel, por eso cuando claude code genera una tabla esta se quiebra. Hay alguna solucion posible?"
- L2 (live check, user): "esta si, tuve que cerrar le panel para que se vea normal" (the ~120-column table).
- L3 (user): "Perfecto, vamos con la opcion 1, pero revisa bien si hay algo que pueda verse afectado por este cambio."
- L4 (exploration): replies are drawn by `register.tsx`'s `AssistantMessage` hook through `drawReply` (`hooks/opencode.tsx`), prose as one `Markdown` per segment from `splitCommands` (`hooks/commands.tsx`, shared with the `commandFrames`-only path). Engine `BoxProps` (2.1.329) have `width` (number or string), `flexShrink`, `minWidth`, no `flexBasis`, `maxWidth` or per-side borders. Baseline: openskin 184 tests on `main` + tab-fill (183 on `main`).
- L5 (impact, before writing): (1) every table in a terminal reply changes look, wide or not, panel open or closed; (2) `splitCommands` is not changed, the table split runs inside `drawReply` on prose segments only, so the `commandFrames`-only path and the command frames keep their drawing; (3) the desktop and other surfaces keep the engine's table; (4) summaries keep the engine drawing; (5) the scrollbar reads the engine's `onScreen` reports, unaffected by row heights; (6) a streamed table is prose until its delimiter row arrives, then a table; (7) selecting a table in fullscreen copies the drawn cells, not the markdown pipes; (8) the existing reply tests find the bar by `width: 1` with a background, so the table draws no one-column painted box.
- L6 (T1): `hooks/tables.tsx` splits each prose segment into prose and tables (header, delimiter row with as many cells, rows to a blank line or a line with no pipe; fences, quotes and indents of 4 skipped; a closing fence carries no info string; over 300 cells left to the engine) and draws a table as rows of cells, each `width` = its column's longest shown text (+2 gap but the last), `flexShrink` 1, `minWidth` min(natural, 3) (+gap); header bold `accent` with a dim `─` rule (`truncate-end`), cells as `Markdown`, odd body rows on `surface`. `drawReply` takes `tables` (true on `e.surface === 'terminal'`). RED: 3 behavior tests failed (4 preservation tests passed at once), then a nested-fence case failed; GREEN: `claude plugin test plugins/openskin` 190 pass, 0 fail; `claude plugin validate plugins/openskin` same warnings as `main`; tsc against the 2.1.329 types: one error, `scrollbar.tsx`, also on `main`. openskin 0.12.0 -> 0.13.0. Risk: item 6 (the shrink-and-wrap layout is the engine's, no test lays it out): independent verifier plus the user's live check.

# Enterprise-parity features (Instances grid)

## Cell range selection  (matrix #9)  — implemented, NOT yet browser-verified
Code: `frontend/src/gridParity/` (`rangeModel.ts`, `useRangeClipboard.ts`, `RangeStatusBar.tsx`), wired into `InstancesGrid.tsx`.
- Click-drag or Shift+click selects a rectangle; Shift+Arrows extend; Ctrl+A selects all; Esc / plain arrows collapse to one cell.
- Outline + tint drawn with a CSS `::after` overlay, so duplicate/missing-value cell highlights stay visible.
- Status bar shows cells selected, count, sum, avg, min, max (numeric cells only; skipped above 50,000 cells).
- Sorting or filtering clears the range (row indexes change).
- Keyboard accessible; the status bar is an `aria-live` region. Individual cells do not get `aria-selected`.
- Limits vs AG Grid Enterprise: one range only (no Ctrl+click multi-range), no autoscroll while dragging past the edge, no fill handle (Ctrl+D fill down instead).

## Clipboard  (matrix #10)  — implemented, NOT yet browser-verified
- Ctrl+C copies the range as TSV using the displayed text (labels, not ids), so it pastes cleanly into Excel.
- Ctrl+V parses TSV (quoted cells, CRLF). Pastes from the selection's top-left; a single value fills the whole selection.
- Validation per cell: read-only cells skipped; Type / Controller / Hierarchy accept a label or id and reject unknown text; Sample MS must be numeric. The status bar reports changed / read-only / invalid counts.
- Ctrl+X cuts (clears only cells that accept an empty value). Ctrl+D fills the top row down.
- Ctrl+Z (or the Undo button) reverts the last 50 paste/cut/fill operations. Edits go through `setDataValue`, so the existing `onRowUpdate` save path is used.
- Uses the browser `copy`/`cut`/`paste` events, so no clipboard permission prompt.
- Limits: undo is per grid instance and lost on reload; no redo.

## Tests
- Unit (pure logic): `npm run test:unit` in `frontend/` — 6 passing.
- Browser smoke: `npm run test:e2e` with `npx vite --port 5199` running; harness at `/e2e/harness.html`. Could not run on the author's machine (browser automation blocked by admin policy).

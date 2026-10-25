// Cell-range selection + clipboard for AG Grid *Community* (no Enterprise
// modules involved). Uses only public Community APIs plus DOM events.
//
//  Mouse     click-drag, Shift+click to select a rectangular range
//  Keyboard  Shift+Arrows extend, Ctrl+A select all, Esc collapse, arrows reset
//  Clipboard Ctrl+C copy (TSV, shows what the grid shows), Ctrl+X cut,
//            Ctrl+V paste (validated, read-only cells skipped), Ctrl+D fill
//            down, Ctrl+Z undo of the last paste/cut/fill
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import type { AgGridReact } from "ag-grid-react";
import type { CellClassParams, Column, GridApi, IRowNode } from "ag-grid-community";
import {
  clamp, rectCellCount, rectContains, rectEdges, rectFrom, rectUnion, summarize,
} from "./rangeModel.ts";
import type { Rect, RangeSummary } from "./rangeModel.ts";
import { buildValueLookup, parseTsv, toTsv } from "./clipboardModel.ts";

const MAX_SUMMARY_CELLS = 50_000;
const MAX_UNDO = 50;

interface Corner { row: number; colId: string }
interface Change { rowId: string; colId: string; oldValue: unknown; newValue: unknown }
interface UndoEntry { label: string; changes: Change[] }
interface Entry { row: number; col: Column; text: string }

export interface RangeSummaryState extends RangeSummary {
  cells: number;
  tooLarge: boolean;
}

export interface UseRangeClipboardOptions<T> {
  gridRef: RefObject<AgGridReact<T> | null>;
  /** Columns that are chrome, not data (row number, delete button). */
  excludeColIds?: string[];
  /** Text for columns whose value only exists in a cell renderer. */
  textOverrides?: Record<string, (data: T) => string>;
}

export function useRangeClipboard<T>({
  gridRef, excludeColIds = [], textOverrides = {},
}: UseRangeClipboardOptions<T>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<{ anchor: Corner; head: Corner } | null>(null);
  const rectRef = useRef<Rect | null>(null);
  const colIndexRef = useRef<Map<string, number>>(new Map());
  const draggingRef = useRef(false);
  const undoRef = useRef<UndoEntry[]>([]);
  const msgTimer = useRef<number | undefined>(undefined);
  const excludeRef = useRef(new Set(excludeColIds));
  const overridesRef = useRef(textOverrides);
  overridesRef.current = textOverrides;
  excludeRef.current = new Set(excludeColIds);

  const [summary, setSummary] = useState<RangeSummaryState | null>(null);
  const [message, setMessage] = useState("");
  const [undoCount, setUndoCount] = useState(0);

  const api = (): GridApi<T> | null => (gridRef.current?.api as GridApi<T> | undefined) ?? null;
  const isEligible = (colId: string) => !colId.startsWith("ag-Grid-") && !excludeRef.current.has(colId);
  const eligibleCols = (): Column[] =>
    (api()?.getAllDisplayedColumns() ?? []).filter((c) => isEligible(c.getColId()));

  const flash = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(msgTimer.current);
    msgTimer.current = window.setTimeout(() => setMessage(""), 7000);
  }, []);

  // ── Text of a cell (what the user sees) ────────────────────────────────────
  const cellText = (node: IRowNode<T>, col: Column): string => {
    const ov = overridesRef.current[col.getColId()];
    if (ov && node.data) return ov(node.data);
    const v = api()?.getCellValue({ rowNode: node, colKey: col, useFormatter: true });
    return v === null || v === undefined ? "" : String(v);
  };

  const rectTexts = (rect: Rect): string[][] => {
    const a = api();
    const cols = eligibleCols();
    const out: string[][] = [];
    if (!a) return out;
    for (let r = rect.r1; r <= rect.r2; r++) {
      const node = a.getDisplayedRowAtIndex(r);
      if (!node) continue;
      const row: string[] = [];
      for (let c = rect.c1; c <= rect.c2; c++) row.push(cols[c] ? cellText(node, cols[c]) : "");
      out.push(row);
    }
    return out;
  };

  // ── Range state + painting ─────────────────────────────────────────────────
  const recompute = () => {
    const a = api();
    const rng = rangeRef.current;
    if (!a || !rng) { rectRef.current = null; colIndexRef.current = new Map(); return; }
    const cols = eligibleCols();
    const idx = new Map<string, number>();
    cols.forEach((c, i) => idx.set(c.getColId(), i));
    colIndexRef.current = idx;
    const ac = idx.get(rng.anchor.colId);
    const hc = idx.get(rng.head.colId);
    const maxRow = a.getDisplayedRowCount() - 1;
    if (ac === undefined || hc === undefined || maxRow < 0) { rectRef.current = null; return; }
    rectRef.current = rectFrom(
      { row: clamp(rng.anchor.row, 0, maxRow), col: ac },
      { row: clamp(rng.head.row, 0, maxRow), col: hc }
    );
  };

  const paint = (area: Rect | null) => {
    const a = api();
    if (!a || !area) return;
    const cols = eligibleCols().slice(area.c1, area.c2 + 1);
    // Only rows that exist in the DOM matter; this keeps huge ranges cheap.
    const first = Math.max(area.r1, a.getFirstDisplayedRowIndex());
    const last = Math.min(area.r2, a.getLastDisplayedRowIndex());
    const rowNodes: IRowNode<T>[] = [];
    for (let r = first; r <= last; r++) {
      const n = a.getDisplayedRowAtIndex(r);
      if (n) rowNodes.push(n);
    }
    if (rowNodes.length && cols.length) {
      a.refreshCells({ rowNodes, columns: cols, force: true, suppressFlash: true });
    }
  };

  const updateSummary = () => {
    const rect = rectRef.current;
    if (!rect || rectCellCount(rect) < 2) { setSummary(null); return; }
    const cells = rectCellCount(rect);
    if (cells > MAX_SUMMARY_CELLS) {
      setSummary({ cells, tooLarge: true, count: 0, numericCount: 0, sum: 0, avg: null, min: null, max: null });
      return;
    }
    setSummary({ cells, tooLarge: false, ...summarize(rectTexts(rect).flat()) });
  };

  const setRange = (anchor: Corner | null, head: Corner | null) => {
    const prev = rectRef.current;
    rangeRef.current = anchor && head ? { anchor, head } : null;
    recompute();
    paint(rectUnion(prev, rectRef.current));
    updateSummary();
  };

  const clearRange = () => setRange(null, null);

  const refreshAll = () => {
    const prev = rectRef.current;
    recompute();
    paint(rectUnion(prev, rectRef.current));
    updateSummary();
  };

  // ── Writing values (paste / cut / fill) ────────────────────────────────────
  const lookupFor = (col: Column, node: IRowNode<T>) => {
    const def = col.getColDef();
    const params = def.cellEditorParams as { values?: unknown } | undefined;
    if (!params || !Array.isArray(params.values)) return null;
    const vf = def.valueFormatter;
    return buildValueLookup(params.values.map(String), (raw) => {
      if (typeof vf !== "function") return raw;
      const out = (vf as (p: unknown) => unknown)({
        value: raw, data: node.data, node, colDef: def, column: col, api: api(),
        context: gridRef.current?.props.context,
      });
      return out == null ? "" : String(out);
    });
  };

  const applyEntries = (entries: Entry[], label: string) => {
    const a = api();
    if (!a) return;
    const changes: Change[] = [];
    let readOnly = 0, invalid = 0, unchanged = 0;
    const lookups = new Map<string, ReturnType<typeof lookupFor>>();

    for (const { row, col, text } of entries) {
      const node = a.getDisplayedRowAtIndex(row);
      if (!node || node.data == null) continue;
      if (!col.isCellEditable(node)) { readOnly++; continue; }
      const colId = col.getColId();
      const def = col.getColDef();
      const oldValue = (node.data as Record<string, unknown>)[def.field ?? colId];
      let value: unknown = text;

      if (!lookups.has(colId)) lookups.set(colId, lookupFor(col, node));
      const lookup = lookups.get(colId);
      if (lookup) {
        const found = lookup(text);
        if (found === undefined) { invalid++; continue; }
        value = found;
      } else if (typeof def.valueParser === "function") {
        const parsed = def.valueParser({
          newValue: text, oldValue, data: node.data, node, colDef: def, column: col, api: a,
          context: gridRef.current?.props.context,
        });
        // The numeric parsers in this grid fall back to oldValue on bad input.
        if (parsed === oldValue && text.trim() !== String(oldValue ?? "")) { invalid++; continue; }
        value = parsed;
      }
      if (String(value ?? "") === String(oldValue ?? "")) { unchanged++; continue; }
      changes.push({ rowId: node.id as string, colId, oldValue, newValue: value });
    }

    for (const ch of changes) a.getRowNode(ch.rowId)?.setDataValue(ch.colId, ch.newValue);
    if (changes.length) {
      undoRef.current.push({ label, changes });
      if (undoRef.current.length > MAX_UNDO) undoRef.current.shift();
      setUndoCount(undoRef.current.length);
    }
    const parts = [`${label}: ${changes.length} cell${changes.length === 1 ? "" : "s"} changed`];
    if (readOnly) parts.push(`${readOnly} read-only skipped`);
    if (invalid) parts.push(`${invalid} invalid skipped`);
    if (unchanged && !changes.length) parts.push(`${unchanged} already equal`);
    flash(parts.join(" · "));
  };

  const undo = useCallback(() => {
    const a = api();
    const entry = undoRef.current.pop();
    setUndoCount(undoRef.current.length);
    if (!a || !entry) return;
    let restored = 0;
    for (const ch of [...entry.changes].reverse()) {
      const node = a.getRowNode(ch.rowId);
      if (node) { node.setDataValue(ch.colId, ch.oldValue); restored++; }
    }
    flash(`Undid ${entry.label.toLowerCase()}: ${restored} cell${restored === 1 ? "" : "s"} restored`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash]);

  // ── DOM event wiring ───────────────────────────────────────────────────────
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;

    const EDITING = "input,textarea,select,.ag-cell-inline-editing,.ag-popup";
    const inEditor = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.(EDITING);

    const cellFromTarget = (t: EventTarget | null): Corner | null => {
      const cell = (t as HTMLElement | null)?.closest?.(".ag-cell");
      if (!cell) return null;
      const colId = cell.getAttribute("col-id");
      const ri = cell.closest(".ag-row")?.getAttribute("row-index");
      const row = ri == null ? NaN : Number(ri);
      if (colId == null || Number.isNaN(row) || !isEligible(colId)) return null;
      return { row, colId };
    };

    const focusedCorner = (): Corner | null => {
      const fc = api()?.getFocusedCell();
      if (!fc || !isEligible(fc.column.getColId())) return null;
      return { row: fc.rowIndex, colId: fc.column.getColId() };
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest(`${EDITING},button,a,.ag-checkbox`)) return;
      const c = cellFromTarget(e.target);
      if (!c) return;
      if (e.shiftKey && rangeRef.current) {
        e.preventDefault();
        setRange(rangeRef.current.anchor, c);
        return;
      }
      draggingRef.current = true;
      setRange(c, c);
    };
    const onMouseOver = (e: MouseEvent) => {
      if (!draggingRef.current || !rangeRef.current) return;
      const c = cellFromTarget(e.target);
      const cur = rangeRef.current.head;
      if (c && (c.row !== cur.row || c.colId !== cur.colId)) setRange(rangeRef.current.anchor, c);
    };
    const onMouseUp = () => { draggingRef.current = false; };

    const NAV = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "Enter", "Home", "End", "PageUp", "PageDown"]);
    const onKeyDown = (e: KeyboardEvent) => {
      if (inEditor(e.target)) return;
      const a = api();
      if (!a) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key;

      if (e.shiftKey && !mod && key.startsWith("Arrow")) {
        const base = rangeRef.current ?? (() => { const f = focusedCorner(); return f ? { anchor: f, head: f } : null; })();
        if (!base) return;
        const cols = eligibleCols();
        const ci = cols.findIndex((c) => c.getColId() === base.head.colId);
        if (ci < 0) return;
        let row = base.head.row, col = ci;
        if (key === "ArrowUp") row--; else if (key === "ArrowDown") row++;
        else if (key === "ArrowLeft") col--; else col++;
        row = clamp(row, 0, a.getDisplayedRowCount() - 1);
        col = clamp(col, 0, cols.length - 1);
        e.preventDefault(); e.stopPropagation();
        setRange(base.anchor, { row, colId: cols[col].getColId() });
        a.ensureIndexVisible(row);
        a.ensureColumnVisible(cols[col]);
        return;
      }
      if (mod && !e.shiftKey && key.toLowerCase() === "a") {
        const cols = eligibleCols();
        const rows = a.getDisplayedRowCount();
        if (!cols.length || !rows) return;
        e.preventDefault(); e.stopPropagation();
        setRange({ row: 0, colId: cols[0].getColId() }, { row: rows - 1, colId: cols[cols.length - 1].getColId() });
        flash(`Selected ${rows * cols.length} cells`);
        return;
      }
      if (mod && !e.shiftKey && key.toLowerCase() === "z") {
        if (undoRef.current.length) { e.preventDefault(); e.stopPropagation(); undo(); }
        return;
      }
      if (mod && !e.shiftKey && key.toLowerCase() === "d") {
        const rect = rectRef.current;
        if (!rect || rect.r1 === rect.r2) return;
        e.preventDefault(); e.stopPropagation();
        const cols = eligibleCols();
        const top = rectTexts({ ...rect, r2: rect.r1 })[0] ?? [];
        const entries: Entry[] = [];
        for (let r = rect.r1 + 1; r <= rect.r2; r++) {
          for (let c = rect.c1; c <= rect.c2; c++) {
            entries.push({ row: r, col: cols[c], text: top[c - rect.c1] ?? "" });
          }
        }
        applyEntries(entries, "Fill down");
        return;
      }
      if (key === "Escape" && rangeRef.current) {
        const f = focusedCorner();
        setRange(f, f);
        return;
      }
      if (NAV.has(key) && !mod && !(e.shiftKey && key !== "Tab")) {
        // Let AG Grid move focus, then collapse the range onto the new cell.
        requestAnimationFrame(() => { const f = focusedCorner(); if (f) setRange(f, f); });
      }
    };

    const writeClipboard = (e: ClipboardEvent, rect: Rect) => {
      e.clipboardData?.setData("text/plain", toTsv(rectTexts(rect)));
      e.preventDefault();
    };
    const onCopy = (e: ClipboardEvent) => {
      const rect = rectRef.current;
      if (inEditor(e.target) || !rect) return;
      writeClipboard(e, rect);
      const n = rectCellCount(rect);
      flash(`Copied ${n} cell${n === 1 ? "" : "s"}`);
    };
    const onCut = (e: ClipboardEvent) => {
      const rect = rectRef.current;
      if (inEditor(e.target) || !rect) return;
      writeClipboard(e, rect);
      const cols = eligibleCols();
      const entries: Entry[] = [];
      for (let r = rect.r1; r <= rect.r2; r++) {
        for (let c = rect.c1; c <= rect.c2; c++) entries.push({ row: r, col: cols[c], text: "" });
      }
      applyEntries(entries, "Cut");
    };
    const onPaste = (e: ClipboardEvent) => {
      if (inEditor(e.target)) return;
      const a = api();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!a || !text) return;
      const grid = parseTsv(text);
      if (!grid.length) return;
      const cols = eligibleCols();
      let rect = rectRef.current;
      if (!rect) {
        const f = focusedCorner();
        const ci = f ? cols.findIndex((c) => c.getColId() === f.colId) : -1;
        if (!f || ci < 0) return;
        rect = { r1: f.row, r2: f.row, c1: ci, c2: ci };
      }
      e.preventDefault();
      const rows = a.getDisplayedRowCount();
      const start = rect;
      const entries: Entry[] = [];
      let area: Rect;
      if (grid.length === 1 && grid[0].length === 1 && rectCellCount(start) > 1) {
        // Single value + multi-cell selection: fill the whole selection.
        area = start;
        for (let r = start.r1; r <= start.r2; r++) {
          for (let c = start.c1; c <= start.c2; c++) entries.push({ row: r, col: cols[c], text: grid[0][0] });
        }
      } else {
        const width = Math.max(...grid.map((g) => g.length));
        area = {
          r1: start.r1, c1: start.c1,
          r2: Math.min(rows - 1, start.r1 + grid.length - 1),
          c2: Math.min(cols.length - 1, start.c1 + width - 1),
        };
        grid.forEach((line, i) => line.forEach((txt, j) => {
          const r = start.r1 + i, c = start.c1 + j;
          if (r < rows && c < cols.length) entries.push({ row: r, col: cols[c], text: txt });
        }));
      }
      applyEntries(entries, "Paste");
      setRange(
        { row: area.r1, colId: cols[area.c1].getColId() },
        { row: area.r2, colId: cols[area.c2].getColId() }
      );
    };

    wrap.addEventListener("mousedown", onMouseDown);
    wrap.addEventListener("mouseover", onMouseOver);
    wrap.addEventListener("keydown", onKeyDown, true);
    wrap.addEventListener("copy", onCopy);
    wrap.addEventListener("cut", onCut);
    wrap.addEventListener("paste", onPaste);
    document.addEventListener("mouseup", onMouseUp);
    return () => {
      wrap.removeEventListener("mousedown", onMouseDown);
      wrap.removeEventListener("mouseover", onMouseOver);
      wrap.removeEventListener("keydown", onKeyDown, true);
      wrap.removeEventListener("copy", onCopy);
      wrap.removeEventListener("cut", onCut);
      wrap.removeEventListener("paste", onPaste);
      document.removeEventListener("mouseup", onMouseUp);
      window.clearTimeout(msgTimer.current);
    };
    // Handlers only read refs, so a single subscription is correct.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Props to spread onto the grid ──────────────────────────────────────────
  const cellClassRules = useMemo(() => {
    const info = (p: CellClassParams) => {
      const rect = rectRef.current;
      const row = p.node?.rowIndex;
      if (!rect || row == null) return null;
      const ci = colIndexRef.current.get(p.column.getColId());
      if (ci === undefined || !rectContains(rect, row, ci)) return null;
      return rectEdges(rect, row, ci);
    };
    return {
      "ig-range": (p: CellClassParams) => info(p) !== null,
      "ig-range-top": (p: CellClassParams) => !!info(p)?.top,
      "ig-range-bottom": (p: CellClassParams) => !!info(p)?.bottom,
      "ig-range-left": (p: CellClassParams) => !!info(p)?.left,
      "ig-range-right": (p: CellClassParams) => !!info(p)?.right,
    };
  }, []);

  return {
    wrapRef,
    cellClassRules,
    summary,
    message,
    canUndo: undoCount > 0,
    undo,
    /** Row indexes mean something else after sort/filter, so drop the range. */
    onViewChanged: clearRange,
    /** Column order/visibility changed: recompute the rectangle. */
    onColumnsChanged: refreshAll,
  };
}

// Pure geometry + aggregation helpers for cell-range selection.
// No AG Grid or DOM imports so they can be unit-tested with `node --test`.

export interface CellRef {
  row: number;
  col: number;
}

export interface Rect {
  r1: number;
  r2: number;
  c1: number;
  c2: number;
}

/** Normalised rectangle spanning two corner cells, in any drag direction. */
export function rectFrom(a: CellRef, b: CellRef): Rect {
  return {
    r1: Math.min(a.row, b.row),
    r2: Math.max(a.row, b.row),
    c1: Math.min(a.col, b.col),
    c2: Math.max(a.col, b.col),
  };
}

export function rectContains(rect: Rect, row: number, col: number): boolean {
  return row >= rect.r1 && row <= rect.r2 && col >= rect.c1 && col <= rect.c2;
}

export function rectCellCount(rect: Rect): number {
  return (rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1);
}

/** Which outer borders of the rectangle a given cell sits on. */
export function rectEdges(rect: Rect, row: number, col: number) {
  return {
    top: row === rect.r1,
    bottom: row === rect.r2,
    left: col === rect.c1,
    right: col === rect.c2,
  };
}

/** Smallest rectangle covering both inputs (used to limit repaints). */
export function rectUnion(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  return {
    r1: Math.min(a.r1, b.r1),
    r2: Math.max(a.r2, b.r2),
    c1: Math.min(a.c1, b.c1),
    c2: Math.max(a.c2, b.c2),
  };
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

// ── Aggregation for the status bar ───────────────────────────────────────────

export interface RangeSummary {
  count: number;
  numericCount: number;
  sum: number;
  avg: number | null;
  min: number | null;
  max: number | null;
}

const NUMERIC = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)\s*$/;

export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && NUMERIC.test(v)) return parseFloat(v);
  return null;
}

/** `count` counts non-empty cells; numeric stats ignore anything non-numeric. */
export function summarize(values: Iterable<unknown>): RangeSummary {
  let count = 0;
  let numericCount = 0;
  let sum = 0;
  let min: number | null = null;
  let max: number | null = null;
  for (const v of values) {
    if (v === null || v === undefined || v === "") continue;
    count++;
    const n = toNumber(v);
    if (n === null) continue;
    numericCount++;
    sum += n;
    min = min === null ? n : Math.min(min, n);
    max = max === null ? n : Math.max(max, n);
  }
  return { count, numericCount, sum, avg: numericCount ? sum / numericCount : null, min, max };
}

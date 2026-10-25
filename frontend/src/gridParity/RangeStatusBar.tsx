import type { RangeSummaryState } from "./useRangeClipboard.ts";

interface Props {
  summary: RangeSummaryState | null;
  message: string;
  canUndo: boolean;
  onUndo: () => void;
}

const fmt = (n: number | null) =>
  n === null ? "–" : n.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** Bottom status bar: selection aggregates + last clipboard result. The
 *  region is a polite live region so screen readers hear results. */
export default function RangeStatusBar({ summary, message, canUndo, onUndo }: Props) {
  return (
    <div className="ig-statusbar">
      <div
        role="status"
        aria-live="polite"
        className="ig-statusbar-text"
        title="Shift+click/drag or Shift+Arrows select a range · Ctrl+C copy · Ctrl+X cut · Ctrl+V paste · Ctrl+D fill down · Ctrl+Z undo"
      >
        {message && <span className="ig-statusbar-msg">{message}</span>}
        {summary && (
          <span className="ig-statusbar-agg">
            <b>{summary.cells.toLocaleString()}</b> cells selected
            {summary.tooLarge ? " (too large to summarise)" : (
              <>
                {" · "}Count <b>{summary.count.toLocaleString()}</b>
                {summary.numericCount > 0 && (
                  <>
                    {" · "}Sum <b>{fmt(summary.sum)}</b>
                    {" · "}Avg <b>{fmt(summary.avg)}</b>
                    {" · "}Min <b>{fmt(summary.min)}</b>
                    {" · "}Max <b>{fmt(summary.max)}</b>
                  </>
                )}
              </>
            )}
          </span>
        )}
        {!message && !summary && (
          <span className="ig-statusbar-hint">Select cells with click-drag or Shift+click · Ctrl+C / Ctrl+V to copy and paste</span>
        )}
      </div>
      {canUndo && (
        <button type="button" className="ig-btn ig-btn-ghost ig-statusbar-undo" onClick={onUndo} title="Undo last paste / cut / fill (Ctrl+Z)">
          <i className="ti ti-arrow-back-up" aria-hidden="true" /> Undo
        </button>
      )}
    </div>
  );
}

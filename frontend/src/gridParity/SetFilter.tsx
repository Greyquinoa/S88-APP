// Set filter (checkbox list of distinct values) for AG Grid *Community*,
// built as a custom filter component. Works in two modes:
//   * client row model: values are collected from the loaded rows
//   * server mode:      `filterParams.loadValues(search)` fetches distinct
//                       values (with counts) from GET /api/grid/.../distinct
// Model shape matches what the server's SQL builder expects:
//   { filterType: "set", values: (string | null)[] }   (null = blanks)
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useGridFilter } from "ag-grid-react";
import type { CustomFilterProps } from "ag-grid-react";

export interface SetFilterModel {
  filterType: "set";
  values: (string | null)[];
}

export interface DistinctResult {
  values: { value: unknown; count: number }[];
  truncated: boolean;
}

export interface SetFilterExtra {
  /** Server mode: fetch distinct values, optionally narrowed by a search. */
  loadValues?: (search: string) => Promise<DistinctResult>;
}

interface Option {
  key: string | null;
  label: string;
  count?: number;
}

const keyOf = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));
const BLANKS = "(Blanks)";

export default function SetFilter(props: CustomFilterProps<any, any, SetFilterModel> & SetFilterExtra) {
  const { model, onModelChange, getValue, api, column, loadValues } = props;
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0); // bump to reload when the popup opens
  const allRef = useRef<HTMLInputElement>(null);

  useGridFilter({
    doesFilterPass: ({ node }) => {
      if (!model) return true;
      return model.values.includes(keyOf(getValue(node)));
    },
    getModelAsString: (m: SetFilterModel | null) => (m ? `${m.values.length} selected` : ""),
    afterGuiAttached: () => setTick((t) => t + 1),
  });

  // ── Load options ───────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    if (loadValues) {
      setLoading(true);
      setError("");
      const timer = window.setTimeout(() => {
        loadValues(search)
          .then((res) => {
            if (cancelled) return;
            // NULL and '' are both "blank" to the server filter: merge them.
            const merged = new Map<string | null, number>();
            for (const v of res.values) {
              const k = keyOf(v.value);
              merged.set(k, (merged.get(k) ?? 0) + v.count);
            }
            setOptions([...merged].map(([key, count]) => ({ key, label: key ?? BLANKS, count })));
            setTruncated(res.truncated);
          })
          .catch((e) => { if (!cancelled) setError(e?.message || "Could not load values"); })
          .finally(() => { if (!cancelled) setLoading(false); });
      }, 200);
      return () => { cancelled = true; window.clearTimeout(timer); };
    }
    // Client mode: scan the loaded rows.
    const counts = new Map<string | null, { label: string; count: number }>();
    api.forEachNode((node) => {
      const k = keyOf(getValue(node));
      const hit = counts.get(k);
      if (hit) { hit.count++; return; }
      const shown = api.getCellValue({ rowNode: node, colKey: column, useFormatter: true });
      counts.set(k, { label: k === null ? BLANKS : String(shown ?? k), count: 1 });
    });
    const q = search.trim().toLowerCase();
    const list = [...counts].map(([key, v]) => ({ key, label: v.label, count: v.count }))
      .filter((o) => !q || o.label.toLowerCase().includes(q))
      .sort((a, b) => (a.key === null ? -1 : b.key === null ? 1 : a.label.localeCompare(b.label, undefined, { numeric: true })));
    setOptions(list);
    setTruncated(false);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, tick, loadValues]);

  // ── Selection logic ────────────────────────────────────────────────────────
  const visibleKeys = useMemo(() => options.map((o) => o.key), [options]);
  const selected = useMemo(() => (model ? new Set(model.values) : null), [model]);
  const isChecked = (k: string | null) => (selected ? selected.has(k) : true); // no model = everything passes
  const checkedCount = visibleKeys.filter(isChecked).length;
  const allChecked = visibleKeys.length > 0 && checkedCount === visibleKeys.length;

  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = checkedCount > 0 && !allChecked;
  }, [checkedCount, allChecked]);

  const commit = useCallback((next: Set<string | null>) => {
    // Everything visible selected and the list is complete -> no filter at all.
    const complete = !search && !truncated;
    if (complete && visibleKeys.every((k) => next.has(k))) onModelChange(null);
    else onModelChange({ filterType: "set", values: [...next] });
  }, [onModelChange, search, truncated, visibleKeys]);

  const toggle = (k: string | null) => {
    const base = new Set(selected ?? visibleKeys);
    if (base.has(k)) base.delete(k); else base.add(k);
    commit(base);
  };
  const toggleAll = () => {
    const base = new Set(selected ?? visibleKeys);
    if (allChecked) visibleKeys.forEach((k) => base.delete(k));
    else visibleKeys.forEach((k) => base.add(k));
    commit(base);
  };

  return (
    <div className="ig-setfilter" role="group" aria-label={`Filter ${props.colDef.headerName ?? "column"}`}>
      <input
        className="ig-setfilter-search"
        type="search"
        placeholder="Search values…"
        aria-label="Search values"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        autoFocus
      />
      <label className="ig-setfilter-row ig-setfilter-all">
        <input ref={allRef} type="checkbox" checked={allChecked} onChange={toggleAll} disabled={!visibleKeys.length} />
        <span>{search ? "Select all results" : "Select all"}</span>
      </label>
      <ul className="ig-setfilter-list" aria-busy={loading}>
        {options.map((o) => (
          <li key={o.key ?? "\u0000blank"}>
            <label className="ig-setfilter-row">
              <input type="checkbox" checked={isChecked(o.key)} onChange={() => toggle(o.key)} />
              <span className="ig-setfilter-label" title={o.label}>{o.label}</span>
              {o.count !== undefined && <span className="ig-setfilter-count">{o.count.toLocaleString()}</span>}
            </label>
          </li>
        ))}
        {!options.length && !loading && !error && <li className="ig-setfilter-empty">No values</li>}
      </ul>
      {loading && <div className="ig-setfilter-note" role="status">Loading…</div>}
      {error && <div className="ig-setfilter-note ig-setfilter-error" role="alert">{error}</div>}
      {truncated && (
        <div className="ig-setfilter-note" role="status">
          Showing the first {options.length} values. Search to find others. Changing the selection here limits the filter to the listed values.
        </div>
      )}
    </div>
  );
}

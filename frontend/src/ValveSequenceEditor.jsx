// ValveSequenceEditor.jsx — optional IEMT_SEQ input for a matrix composite.
//
// Lives directly under the Mode × CM matrix and uses the same orientation
// (rows = valves/CMs, columns = modes). Each cell holds the valve's step in
// that mode's opening order: 1 = opens first, 0 / blank = not in sequence.
// Steps are stored on editing.matrixModes[i].steps = { [columnName]: step }.
// The read-only SequenceView underneath updates live from the same state.
import React, { useMemo, useState } from "react";
import { validateSequence, hasSequenceData, fieldRef } from "./valveSequence.js";
import { buildMatrixCsv, downloadCsv, parseMatrixCsv, readFileText } from "./matrixCsv.js";
import SequenceView from "./SequenceView.jsx";

const LEVEL_BORDER = { error: "var(--sx-red)", warning: "var(--sx-orange)" };

export default function ValveSequenceEditor({ editing, setEditing, limits, Btn, SLabel }) {
  const [csvMsg, setCsvMsg] = useState("");
  const columns = editing.matrixColumns || [];
  const modes   = editing.matrixModes   || [];
  const enabled = !!editing.seq_enabled;
  const opts = { allowParallel: !!editing.seq_allow_parallel, gapsAreErrors: !!editing.seq_gaps_error };

  const validation = useMemo(
    () => validateSequence({ columns, modes }, opts, limits || {}),
    [columns, modes, opts.allowParallel, opts.gapsAreErrors, limits]
  );
  // "modeNr|valveIndex" → worst issue level, for cell borders + tooltips
  const cellIssues = useMemo(() => {
    const map = {};
    for (const iss of validation.issues) for (const v of iss.valves || []) {
      const k = `${iss.modeNr}|${v.index}`;
      (map[k] ||= []).push(iss);
    }
    return map;
  }, [validation]);

  const setFlag = (key, val) => setEditing(p => ({ ...p, [key]: val }));

  // Raw text is kept so an invalid entry stays visible (and flagged) instead of
  // silently turning into 0; the payload is normalised on save.
  function setStep(mi, colName, raw) {
    setEditing(p => ({
      ...p,
      matrixModes: (p.matrixModes || []).map((m, i) => {
        if (i !== mi) return m;
        const steps = { ...(m.steps || {}) };
        if (raw === "" || raw === "0") delete steps[colName];
        else steps[colName] = raw;
        return { ...m, steps };
      }),
    }));
  }

  function clearAll() {
    if (!window.confirm("Clear all sequence steps for every mode?")) return;
    setEditing(p => ({ ...p, matrixModes: (p.matrixModes || []).map(m => ({ ...m, steps: {} })) }));
  }

  function exportCsv() {
    const csv = buildMatrixCsv(columns, modes, (m, col) => (m.steps || {})[col] ?? 0);
    downloadCsv(csv, `${editing.name || "matrix"}_sequence.csv`);
  }

  // Imports steps only — valves and modes are owned by the matrix above, so rows /
  // mode columns are matched by name / mode number and anything unknown is reported.
  async function importCsv(file) {
    const parsed = parseMatrixCsv(await readFileText(file));
    if (!parsed) { setCsvMsg("CSV has no data rows."); return; }
    const unknownValves = parsed.rows.map(r => r.name).filter(n => !columns.includes(n));
    const unknownModes  = parsed.modes.filter(pm => !modes.some(m => m.mode_nr === pm.mode_nr)).map(pm => pm.mode_nr);
    setEditing(p => ({
      ...p,
      matrixModes: (p.matrixModes || []).map(m => {
        const ci = parsed.modes.findIndex(pm => pm.mode_nr === m.mode_nr);
        if (ci < 0) return m;
        const steps = {};
        for (const row of parsed.rows) {
          if (!columns.includes(row.name)) continue;
          const raw = (row.values[ci] ?? "").trim();
          if (raw !== "" && raw !== "0") steps[row.name] = raw;
        }
        return { ...m, steps };
      }),
    }));
    const notes = [];
    if (unknownValves.length) notes.push(`ignored valves not in the matrix: ${unknownValves.join(", ")}`);
    if (unknownModes.length)  notes.push(`ignored modes not in the matrix: ${unknownModes.join(", ")}`);
    setCsvMsg(notes.length ? `Imported — ${notes.join("; ")}.` : "Imported.");
  }

  const hdrBg   = "var(--color-background-secondary)";
  const borderH = "0.5px solid var(--color-border-tertiary)";
  // Same cell style as the Mode × CM matrix editor in App.jsx
  const cellSx  = { padding: "2px 4px", border: "0.5px solid var(--color-border-secondary)",
    borderRadius: "var(--border-radius-md)", fontSize: 11, boxSizing: "border-box",
    background: "var(--color-background-primary)", color: "var(--color-text-primary)", width: "100%" };
  const ownedByMatrix = "Modes and valves are edited in the Mode × CM matrix above";

  const nErr = validation.errors.length, nWarn = validation.warnings.length;

  return (
    <div style={{ marginBottom: "1.25rem" }}>
      {/* ── Opt-in toggle — off = no IEMT_SEQ output, exactly as before ── */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10, fontSize: 12,
          padding: "8px 12px", background: enabled ? "var(--sx-surface-2)" : "var(--color-background-secondary)",
          borderRadius: "var(--border-radius-md)", border: `0.5px solid ${enabled ? "var(--sx-green-border)" : "var(--color-border-tertiary)"}` }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
          <input type="checkbox" checked={enabled} onChange={e => setFlag("seq_enabled", e.target.checked)} />
          <span style={{ fontWeight: 600 }}>Valve sequencing (IEMT_SEQ)</span>
        </label>
        <span style={{ color: "var(--color-text-secondary)" }}>
          {enabled
            ? "Set the opening order per mode below — written to the IEMT_SEQ block of this CM"
            : "Off — no IEMT_SEQ block is generated"}
        </span>
      </div>

      {enabled && (
        <>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2, gap: 8, flexWrap: "wrap" }}>
            <SLabel text="Valve sequence (step per mode)" />
            <div style={{ display: "flex", gap: 6 }}>
              <Btn onClick={exportCsv} style={{ fontSize: 11 }}>
                <i className="ti ti-download" /> Export CSV
              </Btn>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 4, cursor: "pointer", fontSize: 11,
                  padding: "4px 10px", borderRadius: "var(--border-radius-md)",
                  border: "0.5px solid var(--color-border-secondary)", background: "var(--color-background-primary)",
                  color: "var(--color-text-primary)", userSelect: "none" }}
                title="Import steps from CSV (same layout as the matrix CSV; replaces current steps)">
                <i className="ti ti-upload" /> Import CSV
                <input type="file" accept=".csv" style={{ display: "none" }}
                  onChange={e => { const f = e.target.files[0]; if (f) { importCsv(f); e.target.value = ""; } }} />
              </label>
              <Btn onClick={clearAll} style={{ fontSize: 11 }}>
                <i className="ti ti-eraser" /> Clear
              </Btn>
            </div>
          </div>

          <div style={{ display: "flex", gap: 16, fontSize: 12, margin: "4px 0 8px", flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
              title="Allow two or more valves to share a step (they open together)">
              <input type="checkbox" checked={opts.allowParallel}
                onChange={e => setFlag("seq_allow_parallel", e.target.checked)} />
              Allow parallel steps
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
              title="Treat a missing step number (e.g. 1, 2, 4) as an error instead of a warning">
              <input type="checkbox" checked={opts.gapsAreErrors}
                onChange={e => setFlag("seq_gaps_error", e.target.checked)} />
              Gaps in a sequence are errors
            </label>
            <span style={{ color: "var(--color-text-secondary)" }}>
              1 = opens first · 0 / blank = not in sequence · allowed 0..{columns.length}
              {limits?.maxModeSlots != null && ` · block slots Mode01..Mode${String(limits.maxModeSlots).padStart(2, "0")}`}
            </span>
          </div>

          {csvMsg && <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 6 }}>{csvMsg}</div>}

          {columns.length === 0 || modes.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", padding: "6px 0" }}>
              Add valves and modes to the matrix above first.
            </div>
          ) : (
            <div style={{ overflowX: "auto", marginTop: 8 }}>
              <table style={{ borderCollapse: "collapse", fontSize: 11 }}>
                <thead>
                  <tr style={{ background: hdrBg }}>

                    {/* ── Corner cell: diagonal split "Mode / CM" ── */}
                    <th style={{ position: "relative", width: 110, minWidth: 110,
                        padding: 0, borderBottom: borderH, borderRight: borderH,
                        background: hdrBg }}>
                      <svg style={{ position: "absolute", inset: 0, width: "100%", height: "100%",
                          pointerEvents: "none" }} preserveAspectRatio="none">
                        <line x1="0" y1="0" x2="100%" y2="100%"
                          stroke="var(--color-border-tertiary)" strokeWidth="1" />
                      </svg>
                      <span style={{ position: "absolute", top: 5, right: 7,
                          fontSize: 10, fontWeight: 600, color: "var(--color-text-secondary)",
                          lineHeight: 1, userSelect: "none" }}>
                        Mode
                      </span>
                      <span style={{ position: "absolute", bottom: 5, left: 7,
                          fontSize: 10, fontWeight: 600, color: "var(--color-text-secondary)",
                          lineHeight: 1, userSelect: "none" }}>
                        CM
                      </span>
                      <div style={{ visibility: "hidden", padding: "14px 8px", fontSize: 10 }}>CM{"\n"}Mode</div>
                    </th>

                    {/* ── One <th> per mode: Nr + Name (read-only, owned by the matrix) ── */}
                    {modes.map((m, mi) => (
                      <th key={mi} style={{ padding: "5px 6px", borderBottom: borderH,
                          borderRight: borderH, textAlign: "center", minWidth: 140,
                          verticalAlign: "bottom", background: hdrBg }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 3, alignItems: "stretch" }}>
                          <div title={ownedByMatrix}
                            style={{ fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 13 }}>
                            {m.mode_nr ?? mi + 1}
                          </div>
                          <div title={ownedByMatrix}
                            style={{ fontWeight: 400, color: "var(--color-text-secondary)", minHeight: 14 }}>
                            {m.mode_name || " "}
                          </div>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {/* ── One row per CM ── */}
                  {columns.map((colName, ci) => (
                    <tr key={ci} style={{ borderBottom: borderH,
                        background: ci % 2 === 0 ? "transparent" : hdrBg }}>
                      <td style={{ padding: "3px 6px", borderRight: borderH, whiteSpace: "nowrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <span title={ownedByMatrix}
                            style={{ display: "inline-block", minWidth: 90, padding: "2px 4px",
                              fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                            {colName || `RCM${String(ci + 1).padStart(2, "0")}`}
                          </span>
                        </div>
                      </td>

                      {/* ── One step cell per mode ── */}
                      {modes.map((m, mi) => {
                        const issues = cellIssues[`${m.mode_nr}|${ci}`] || [];
                        const lvl = issues.some(i => i.level === "error") ? "error" : issues.length ? "warning" : null;
                        const raw = (m.steps || {})[colName];
                        return (
                          <td key={mi} style={{ padding: "3px 6px", borderRight: borderH }}>
                            <input value={raw ?? ""} placeholder="0" inputMode="numeric"
                              onChange={e => setStep(mi, colName, e.target.value.trim())}
                              title={issues.length ? issues.map(i => i.message).join("\n") : fieldRef(m.mode_nr, ci)}
                              style={{ ...cellSx, ...(lvl ? { border: `1.5px solid ${LEVEL_BORDER[lvl]}` } : {}) }} />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(nErr > 0 || nWarn > 0) && (
            <div style={{ fontSize: 11, marginTop: 6, color: nErr ? "var(--sx-red-strong)" : "var(--sx-orange-strong)" }}>
              <i className="ti ti-alert-triangle" /> {nErr} error(s), {nWarn} warning(s)
              {nErr > 0 && " — errors must be fixed before saving"}
            </div>
          )}

          {/* ── Sequence view (read-only, live) ── */}
          <div style={{ marginTop: 12 }}>
            <SLabel text="Sequence view" />
            {hasSequenceData(modes) ? (
              <SequenceView columns={columns} modes={modes} limits={limits}
                allowParallel={opts.allowParallel} gapsAreErrors={opts.gapsAreErrors} />
            ) : (
              <div style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
                Enter step numbers above to see the opening order for each mode.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

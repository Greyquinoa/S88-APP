// SequenceView.jsx — read-only "which valve opens when" view for IEMT_SEQ.
//
// All ordering, validation and playback rules live in sequenceModel.js (pure,
// unit tested); this component only renders them and owns the timers. It never
// edits data — editing stays in the valve-sequence grid. Styling: SequenceView.css.
//
// props: columns: string[]   modes: [{ mode_nr | iModeNr, mode_name, steps }]
//        allowParallel, gapsAreErrors: booleans   limits: { maxModeSlots, maxValves }
import React, { Fragment, useEffect, useMemo, useRef, useState } from "react";
import "./SequenceView.css";
import {
  buildSequenceModel, hasSequenceData, advance, isFinished, startCur, nextLoop, STEP_MS, stepBy,
  stepStatus, STATUS_LABEL, modeForDigit,
} from "./sequenceModel.js";

const pad2 = n => String(n).padStart(2, "0");

function usePrefersReducedMotion() {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia === "undefined") return undefined;
    const mq = matchMedia(query);
    const onChange = e => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function WarnIcon({ level, title }) {
  if (!level) return null;
  return <i className={`ti ti-alert-triangle sqv-warnicon ${level === "error" ? "err" : ""}`}
    title={title} role="img" aria-label={`${level === "error" ? "Error" : "Warning"}: ${title}`} />;
}

function IssueLine({ issue }) {
  return (
    <div className={`sqv-issue ${issue.level}`}>
      <i className="ti ti-alert-triangle" aria-hidden="true" />
      <span>
        {issue.message}
        {issue.valves?.length > 0 && <> <code>{issue.valves.map(v => v.field).join(", ")}</code></>}
      </span>
    </div>
  );
}

// Valve gate icon — the gate bar rotates when the valve opens
const GateIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
    <circle cx="12" cy="12" r="9" strokeWidth="1.6" />
    <rect className="sqv-gate" x="10.9" y="4.5" width="2.2" height="15" rx="1" fill="currentColor" stroke="none" />
  </svg>
);

export default function SequenceView({ columns = [], modes = [], allowParallel = false, gapsAreErrors = false, limits = {} }) {
  const model = useMemo(
    () => buildSequenceModel({ columns, modes, allowParallel, gapsAreErrors, limits }),
    [columns, modes, allowParallel, gapsAreErrors, limits]
  );
  const reduced = usePrefersReducedMotion();

  const [mode, setMode]       = useState("all");   // "all" | mode number
  const [cur, setCur]         = useState(-1);      // step being opened (-1 = all closed)
  const [playing, setPlaying] = useState(false);
  const [ot, setOt]           = useState(-1);      // overview loop frame
  const [hover, setHover]     = useState(null);    // valve index traced across modes

  const stageRef = useRef(null);
  const mounted  = useRef(false);

  const current = mode === "all" ? null : model.modes.find(m => m.key === mode) || null;
  const n = current ? current.groups.length : 0;

  // A mode removed while editing falls back to the overview.
  useEffect(() => { if (mode !== "all" && !current) setMode("all"); }, [mode, current]);
  // Steps removed while editing: keep the playhead inside the chain.
  useEffect(() => { setCur(c => (c > n ? n : c)); }, [n]);

  // Overview: all rows loop together to show the opening order.
  useEffect(() => {
    if (mode !== "all" || reduced) return undefined;
    const id = setInterval(() => setOt(o => nextLoop(o, model.maxGroups)), 1000);
    return () => clearInterval(id);
  }, [mode, reduced, model.maxGroups]);

  // Detail: playback stops by itself once every step is OPEN (it does not loop).
  useEffect(() => { if (playing && current && isFinished(cur, n)) setPlaying(false); }, [playing, current, cur, n]);

  // Detail: playback clock.
  useEffect(() => {
    if (!playing || !current) return undefined;
    const id = setInterval(() => setCur(c => advance(c, n)), STEP_MS);
    return () => clearInterval(id);
  }, [playing, n, current]);

  // Keyboard users land in the panel after choosing a mode, so Space/arrows work.
  useEffect(() => {
    if (!mounted.current) { mounted.current = true; return; }
    stageRef.current?.focus({ preventScroll: true });
  }, [mode]);

  function openMode(key) {
    setMode(key);
    setCur(-1);
    setPlaying(!reduced && key !== "all");   // reduced motion: no autoplay
  }
  // Play after a finished run starts again from the beginning.
  const togglePlay = () => {
    if (!playing) setCur(c => startCur(c, n));
    setPlaying(p => !p);
  };
  const jump       = i => setCur(i);
  const step       = delta => { setPlaying(false); setCur(c => stepBy(c, n, delta)); };

  function onKeyDown(e) {
    const tag = e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const byDigit = modeForDigit(e.key, model.modes);
    if (byDigit) { e.preventDefault(); openMode(byDigit.key); return; }
    if (mode === "all") return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); openMode("all"); }
    else if (e.key === " " && tag !== "BUTTON") { e.preventDefault(); togglePlay(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); step(1); }
    else if (e.key === "ArrowLeft")  { e.preventDefault(); step(-1); }
  }

  if (!hasSequenceData(modes)) return null;   // no sequence data → nothing changes for the user

  const tabs = [{ key: "all", label: "All modes", level: model.level, title: `${model.issues.length} problem(s)` },
    ...model.modes.map(m => ({
      key: m.key, label: m.label, level: m.level,
      title: m.issues.map(i => i.message).join("\n") || m.name,
    }))];

  return (
    <div className="sqv" onKeyDown={onKeyDown}>
      <div className="sqv-head">
        <i className="sqv-dot" aria-hidden="true" />
        <span>IEMT_SEQ · read-only</span>
      </div>

      <div className="sqv-tabs" role="tablist" aria-label="Mode">
        {tabs.map(t => (
          <button key={t.key} type="button" role="tab" className="sqv-tab" aria-selected={mode === t.key}
            title={t.title || undefined} onClick={() => openMode(t.key)}>
            {t.label}
            <WarnIcon level={t.level} title={t.title} />
          </button>
        ))}
      </div>

      <div className="sqv-panel sqv-stage" role="tabpanel" tabIndex={-1} ref={stageRef}>
        {model.globalIssues.map((iss, i) => <IssueLine key={`g${i}`} issue={iss} />)}

        {!current ? (
          /* ── All modes overview ── */
          <div>
            {model.modes.map(m => {
              const open = e => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openMode(m.key); }
              };
              const problems = m.issues.map(i => i.message).join("\n");
              return (
                <div key={m.key} className="sqv-row" role="button" tabIndex={0}
                  aria-label={`${m.label}: ${m.sentence.slice(m.label.length + 2)}${problems ? ` Problem: ${problems}` : ""}`}
                  onClick={() => openMode(m.key)} onKeyDown={open}>
                  <span className="sqv-row-mode">{m.label}<WarnIcon level={m.level} title={problems} /></span>
                  <div className="sqv-chain">
                    {m.groups.length === 0 && <span className="sqv-note">no valves sequenced</span>}
                    {m.groups.map((g, i) => (
                      <Fragment key={g.step}>
                        {i > 0 && <span className={`sqv-arr ${ot >= i ? "on" : ""}`} aria-hidden="true">➜</span>}
                        <span className={`sqv-grp ${g.parallel ? "par" : ""}`}>
                          {g.valves.map(v => (
                            <span key={v.index}
                              className={`sqv-chip ${stepStatus(i, ot)} ${hover === v.index ? "hl" : ""} ${m.valveIssues[v.index] ? "warn" : ""}`}
                              title={m.valveIssues[v.index]?.map(x => x.message).join("\n") || `${v.tag} (${v.rcm})`}
                              onMouseEnter={() => setHover(v.index)} onMouseLeave={() => setHover(null)}>
                              {v.tag}
                            </span>
                          ))}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                  <span className="sqv-row-tag">
                    {m.groups.length} step{m.groups.length === 1 ? "" : "s"}{m.parallel ? " · parallel" : ""}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          /* ── Mode detail ── */
          <div>
            {current.name && <p className="sqv-note" style={{ marginTop: 0 }}>{current.label} – {current.name}</p>}

            {n === 0 ? (
              <div className="sqv-empty">No valves are sequenced in this mode.</div>
            ) : (
              <div className="sqv-rail">
                {current.groups.map((g, i) => (
                  <Fragment key={g.step}>
                    {i > 0 && <div className={`sqv-con ${cur >= i ? "on" : ""}`} aria-hidden="true"><i /></div>}
                    <div className={`sqv-step ${stepStatus(i, cur)}`}>
                      <button type="button" className="sqv-sl" onClick={() => jump(i)} title="Jump to this step">
                        STEP {pad2(g.step)}{g.parallel ? " · PARALLEL" : ""}
                      </button>
                      {g.valves.map(v => {
                        const st = stepStatus(i, cur);
                        const vi = current.valveIssues[v.index] || [];
                        const lvl = vi.some(x => x.level === "error") ? "error" : vi.length ? "warning" : null;
                        const msg = vi.map(x => x.message).join("\n");
                        return (
                          <button key={v.index} type="button" className={`sqv-vc ${st} ${lvl ? "warn" : ""}`}
                            title={msg || `${v.tag} (${current.slot}.${v.rcm})`}
                            aria-label={`${v.tag}, ${v.rcm}, ${STATUS_LABEL[st].replace("…", "")}${msg ? `. Problem: ${msg}` : ""}`}
                            onClick={() => jump(i)}
                            onMouseEnter={() => setHover(v.index)} onMouseLeave={() => setHover(null)}>
                            <GateIcon />
                            <b>{v.tag}</b>
                            <small>{v.rcm}</small>
                            <em>{STATUS_LABEL[st]}</em>
                            {lvl && <span className={`sqv-badge ${lvl === "error" ? "err" : ""}`} aria-hidden="true">
                              <i className="ti ti-alert-triangle" /></span>}
                          </button>
                        );
                      })}
                    </div>
                  </Fragment>
                ))}
              </div>
            )}

            <p className="sqv-sum">{current.sentence}</p>

            {current.notInSequence.length > 0 && (
              <p className="sqv-note"><b>Not in sequence:</b> {current.notInSequence.map(v => v.tag).join(", ")}</p>
            )}
            {current.invalid.length > 0 && (
              <p className="sqv-note" style={{ color: "var(--sqv-err)" }}>
                <b>Invalid step value:</b> {current.invalid.map(v => `${v.tag} ("${v.raw}")`).join(", ")}
              </p>
            )}

            {current.fields.length > 0 && (
              <div className="sqv-data" style={{ marginTop: 10 }}>
                {current.fields.map(f => (
                  <span key={f.index} className={hover === f.index ? "hl" : ""}>{f.tag} · {f.field} = {f.step}</span>
                ))}
              </div>
            )}

            {current.issues.map((iss, i) => <IssueLine key={i} issue={iss} />)}
          </div>
        )}
      </div>

      <p className="sqv-hint">
        Hover a valve to trace it across modes. Click a step or the mode tab to replay. Keys (click the view first): number = mode,
        Space = play/pause, ← → = step, Esc = all modes.
      </p>
    </div>
  );
}

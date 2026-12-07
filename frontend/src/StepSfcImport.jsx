// StepSfcImport.jsx — EPH pool. Uploading a SimaticML export only feeds
// EquipmentPhases into the project's pool; phases are not tied to the file
// they came from. Two sub-views (internal state, not routes):
//   1. Pool: all EPH of the project, multi-select, export selected, delete
//   2. Detail: one phase's parameters + SFC canvas
import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  previewSfcImport, uploadSfcImport, listSfcPhases, getSfcPhase, applySfcTemplate,
  exportSfcPhases, exportSfcPhase, deleteSfcPhases,
} from './api.js';
import { Btn, PanelHeading, panelSx, panelHeaderSx, EmptyState } from './ImportUIKit.jsx';
import SfcParameterCatalog from './SfcParameterCatalog.jsx';
import SfcCanvas from './SfcCanvas.jsx';

const VIEW = { POOL: 'pool', IMPORT: 'import', DETAIL: 'detail' };

export default function StepSfcImport({ projectId }) {
  const [view, setView] = useState(VIEW.POOL);
  const [phases, setPhases] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [uploadProgress, setUploadProgress] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [activePhase, setActivePhase] = useState(null);
  const [draft, setDraft] = useState(null); // { file, fileName, phases } awaiting selection
  const [draftSelected, setDraftSelected] = useState(new Set());
  const [detailVersion, setDetailVersion] = useState(0); // remounts the detail panes after the phase changes

  const loadPhases = useCallback(async () => {
    if (!projectId) return;
    try {
      const rows = await listSfcPhases(projectId);
      setPhases(rows);
      setSelectedIds(prev => new Set(rows.filter(r => prev.has(r.id)).map(r => r.id)));
    } catch (e) {
      setError(e.message);
    }
  }, [projectId]);

  useEffect(() => { loadPhases(); }, [loadPhases]);

  // Step 1: parse the file and list its phases; nothing is imported yet.
  async function handleFileChosen(file) {
    if (!file || !projectId) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const preview = await previewSfcImport(projectId, file);
      setDraft({ file, fileName: preview.fileName, phases: preview.phases });
      setDraftSelected(new Set(preview.phases.map(p => p.folderId)));
      setView(VIEW.IMPORT);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  // Step 2: import only the ticked phases.
  async function handleImportSelected() {
    if (!draft || !draftSelected.size) return;
    setLoading(true);
    setError('');
    setUploadProgress(0);
    try {
      const result = await uploadSfcImport(projectId, draft.file, [...draftSelected], setUploadProgress);
      await loadPhases();
      setNotice(`${result.fileName}: ${result.added} phase(s) added` +
        (result.replaced ? `, ${result.replaced} existing replaced` : '') + '.');
      setDraft(null);
      setView(VIEW.POOL);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
      setUploadProgress(null);
    }
  }

  function toggleDraft(folderId) {
    setDraftSelected(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId); else next.add(folderId);
      return next;
    });
  }

  function toggle(id) {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function openPhaseDetail(phaseId) {
    setLoading(true);
    setError('');
    try {
      setActivePhase(await getSfcPhase(phaseId));
      setView(VIEW.DETAIL);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  // Generates position texts + sequences. Existing content triggers exactly one
  // confirmation listing what will be replaced; declining leaves everything as it was.
  async function handleApplyTemplate() {
    const phaseId = activePhase.id;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      let result;
      try {
        result = await applySfcTemplate(phaseId);
      } catch (e) {
        if (e.status !== 409 || !e.conflicts) throw e;
        const { positionTexts, populatedChains } = e.conflicts;
        const lines = [];
        if (positionTexts) lines.push(`• ${positionTexts} existing position text(s)`);
        if (populatedChains.length) lines.push(`• sequence(s) with content: ${populatedChains.join(', ')}`);
        const ok = confirm(
          `This phase already contains:\n${lines.join('\n')}\n\n` +
          'Applying the template replaces the position texts and the generated sequences ' +
          '(strategy sequences, END, Init). Strategies, parameters and setpoints are not touched.\n\nOverwrite?'
        );
        if (!ok) return;
        result = await applySfcTemplate(phaseId, { overwrite: true });
      }
      setActivePhase(await getSfcPhase(phaseId));
      setDetailVersion(v => v + 1);
      await loadPhases();
      const { report } = result;
      setNotice(`Template applied: ${report.positionTexts} position texts, ${report.chains.length} sequences` +
        (report.addedControlValue ? ', control value EMT_MODE_UPD_Q added' : '') + '.');
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(ids) {
    if (!ids.length) return;
    if (!confirm(`Delete ${ids.length} phase(s) from the pool?`)) return;
    try {
      await deleteSfcPhases(projectId, ids);
      await loadPhases();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      {error && (
        <div style={{ padding: '8px 14px', marginBottom: 12, borderRadius: 4, background: 'var(--sx-red-bg)', color: 'var(--sx-red-strong)', fontSize: 13, flexShrink: 0 }}>
          {error}
        </div>
      )}
      {notice && (
        <div style={{ padding: '8px 14px', marginBottom: 12, borderRadius: 4, background: 'var(--sx-green-bg)', color: 'var(--sx-green-strong)', fontSize: 13, flexShrink: 0 }}>
          {notice}
        </div>
      )}

      {view === VIEW.POOL && (
        <PoolView
          phases={phases}
          selectedIds={selectedIds}
          loading={loading}
          uploadProgress={uploadProgress}
          onUpload={handleFileChosen}
          onToggle={toggle}
          onSelectAll={() => setSelectedIds(new Set(phases.map(p => p.id)))}
          onSelectNone={() => setSelectedIds(new Set())}
          onOpenPhase={openPhaseDetail}
          onExportSelected={() => exportSfcPhases(projectId, [...selectedIds]).catch(e => setError(e.message))}
          onExportPhase={(id) => exportSfcPhase(id).catch(e => setError(e.message))}
          onDelete={handleDelete}
        />
      )}

      {view === VIEW.IMPORT && draft && (
        <ImportSelectView
          draft={draft}
          selected={draftSelected}
          loading={loading}
          uploadProgress={uploadProgress}
          onToggle={toggleDraft}
          onSelectAll={() => setDraftSelected(new Set(draft.phases.map(p => p.folderId)))}
          onSelectNone={() => setDraftSelected(new Set())}
          onImport={handleImportSelected}
          onCancel={() => { setDraft(null); setView(VIEW.POOL); }}
        />
      )}

      {view === VIEW.DETAIL && activePhase && (
        <DetailView
          key={`${activePhase.id}-${detailVersion}`}
          phase={activePhase}
          loading={loading}
          onBack={() => setView(VIEW.POOL)}
          onExport={() => exportSfcPhase(activePhase.id).catch(e => setError(e.message))}
          onApplyTemplate={handleApplyTemplate}
        />
      )}
    </div>
  );
}

function ImportSelectView({ draft, selected, loading, uploadProgress, onToggle, onSelectAll, onSelectNone, onImport, onCancel }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexShrink: 0 }}>
        <PanelHeading title={`Import from ${draft.fileName}`} subtitle="Choose which EquipmentPhases to add to the pool." />
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn onClick={onSelectAll}>Select all</Btn>
          <Btn onClick={onSelectNone}>Select none</Btn>
          <Btn onClick={onCancel} disabled={loading}>Cancel</Btn>
          <Btn primary onClick={onImport} disabled={loading || !selected.size}>
            {loading ? (uploadProgress !== null ? `Importing… ${uploadProgress}%` : 'Importing…') : `Import selected (${selected.size})`}
          </Btn>
        </div>
      </div>

      <div style={{ ...panelSx, flex: 1, minHeight: 0 }}>
        <div style={{ overflowY: 'auto', flex: 1 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--color-text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                <th style={{ padding: '8px 16px', width: 32 }}></th>
                <th style={{ padding: '8px 16px' }}>Name</th>
                <th style={{ padding: '8px 16px' }}>Path</th>
                <th style={{ padding: '8px 16px' }}>Chains</th>
                <th style={{ padding: '8px 16px' }}>Steps</th>
                <th style={{ padding: '8px 16px' }}>Transitions</th>
                <th style={{ padding: '8px 16px' }}>Parameters</th>
                <th style={{ padding: '8px 16px' }}></th>
              </tr>
            </thead>
            <tbody>
              {draft.phases.map(p => (
                <tr key={p.folderId} style={{ borderTop: '1px solid rgb(var(--sx-ink) / 0.06)' }}>
                  <td style={{ padding: '10px 16px' }}>
                    <input type="checkbox" checked={selected.has(p.folderId)} onChange={() => onToggle(p.folderId)} />
                  </td>
                  <td style={{ padding: '10px 16px', fontWeight: 500 }}>{p.name}</td>
                  <td style={{ padding: '10px 16px', color: 'var(--color-text-secondary)' }}>{p.path?.join(' / ') || '—'}</td>
                  <td style={{ padding: '10px 16px' }}>{p.summary.chainCount}</td>
                  <td style={{ padding: '10px 16px' }}>{p.summary.stepCount}</td>
                  <td style={{ padding: '10px 16px' }}>{p.summary.transitionCount}</td>
                  <td style={{ padding: '10px 16px' }}>{p.summary.parameterCount}</td>
                  <td style={{ padding: '10px 16px', fontSize: 12, color: 'var(--sx-orange-strong)' }}>
                    {p.existsInPool ? 'Already in pool — will be replaced' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function PoolView({
  phases, selectedIds, loading, uploadProgress, onUpload, onToggle, onSelectAll, onSelectNone,
  onOpenPhase, onExportSelected, onExportPhase, onDelete,
}) {
  const [filter, setFilter] = useState('');
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? phases.filter(p => p.name.toLowerCase().includes(q)) : phases;
  }, [phases, filter]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <PanelHeading title="EPH Pool" subtitle="Import EquipmentPhases from SimaticML files into one pool, then export any selection." />

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, flexShrink: 0, flexWrap: 'wrap' }}>
        <label style={{ display: 'inline-block' }}>
          <input type="file" accept=".xml" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ''; }} />
          <span style={{
            padding: '8px 18px', borderRadius: 'var(--border-radius-md)', fontSize: 13, fontWeight: 500,
            background: 'var(--color-accent)', color: 'var(--sx-on-color)', cursor: 'pointer', display: 'inline-block',
          }}>
            {loading ? (uploadProgress !== null ? `Uploading… ${uploadProgress}%` : 'Processing…') : 'Import SimaticML XML'}
          </span>
        </label>
        <input
          value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter by name…"
          style={{ padding: '7px 10px', fontSize: 13, borderRadius: 'var(--border-radius-md)', border: '1px solid rgb(var(--sx-ink) / 0.15)' }}
        />
        <div style={{ flex: 1 }} />
        <Btn onClick={onSelectAll} disabled={!phases.length}>Select all</Btn>
        <Btn onClick={onSelectNone} disabled={!selectedIds.size}>Select none</Btn>
        <Btn danger onClick={() => onDelete([...selectedIds])} disabled={!selectedIds.size}>
          Delete selected
        </Btn>
        <Btn primary onClick={onExportSelected} disabled={!selectedIds.size}>
          Export selected ({selectedIds.size})
        </Btn>
      </div>

      <div style={{ ...panelSx, flex: 1, minHeight: 0 }}>
        <div style={panelHeaderSx}>
          <div style={{ fontSize: 13, fontWeight: 500 }}>Equipment Phases ({phases.length})</div>
        </div>
        <div style={{ overflowY: 'auto', flex: 1 }}>
          {phases.length === 0 ? (
            <EmptyState>No phases yet. Import a SimaticML XML file to fill the pool.</EmptyState>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--color-text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '8px 16px', width: 32 }}></th>
                  <th style={{ padding: '8px 16px' }}>Name</th>
                  <th style={{ padding: '8px 16px' }}>Path</th>
                  <th style={{ padding: '8px 16px' }}>Chains</th>
                  <th style={{ padding: '8px 16px' }}>Steps</th>
                  <th style={{ padding: '8px 16px' }}>Transitions</th>
                  <th style={{ padding: '8px 16px' }}>Parameters</th>
                  <th style={{ padding: '8px 16px' }}></th>
                </tr>
              </thead>
              <tbody>
                {visible.map(p => (
                  <tr key={p.id} style={{ borderTop: '1px solid rgb(var(--sx-ink) / 0.06)' }}>
                    <td style={{ padding: '10px 16px' }}>
                      <input type="checkbox" checked={selectedIds.has(p.id)} onChange={() => onToggle(p.id)} />
                    </td>
                    <td style={{ padding: '10px 16px', fontWeight: 500, cursor: 'pointer' }} onClick={() => onOpenPhase(p.id)}>
                      {p.name}
                    </td>
                    <td style={{ padding: '10px 16px', color: 'var(--color-text-secondary)' }}>
                      {p.folder_path?.join(' / ') || '—'}
                    </td>
                    <td style={{ padding: '10px 16px' }}>{p.chain_count}</td>
                    <td style={{ padding: '10px 16px' }}>{p.step_count}</td>
                    <td style={{ padding: '10px 16px' }}>{p.transition_count}</td>
                    <td style={{ padding: '10px 16px' }}>{p.parameter_count}</td>
                    <td style={{ padding: '10px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <Btn onClick={() => onExportPhase(p.id)} style={{ padding: '4px 10px', fontSize: 12, marginRight: 6 }}>Export</Btn>
                      <Btn danger onClick={() => onDelete([p.id])} style={{ padding: '4px 10px', fontSize: 12 }}>Delete</Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function DetailView({ phase, loading, onBack, onExport, onApplyTemplate }) {
  const [parametersCollapsed, setParametersCollapsed] = useState(false);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexShrink: 0 }}>
        <div>
          <button onClick={onBack} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 12, color: 'var(--color-text-secondary)', padding: 0, marginBottom: 4 }}>
            ← Back to pool
          </button>
          <PanelHeading title={phase.name} subtitle={phase.folderPath?.join(' / ') || undefined} />
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {phase.template?.available && (
            <Btn onClick={onApplyTemplate} disabled={loading}>Apply template</Btn>
          )}
          <Btn primary onClick={onExport}>Export this phase</Btn>
        </div>
      </div>

      <div style={{ ...panelSx, flex: parametersCollapsed ? '0 0 auto' : '0 0 40%', minHeight: parametersCollapsed ? 'auto' : 220, marginBottom: 12, transition: 'all 0.2s ease' }}>
        <div style={{ ...panelHeaderSx, cursor: 'pointer', userSelect: 'none' }} onClick={() => setParametersCollapsed(!parametersCollapsed)}>
          <div style={{ fontSize: 13, fontWeight: 500, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>{parametersCollapsed ? '▶' : '▼'}</span>
            Parameters
          </div>
        </div>
        {!parametersCollapsed && (
          <div style={{ flex: 1, minHeight: 0 }}>
            <SfcParameterCatalog folders={phase.parameters.folders} />
          </div>
        )}
      </div>

      <div style={{ ...panelSx, flex: 1, minHeight: 300 }}>
        <div style={panelHeaderSx}>
          <div style={{ fontSize: 13, fontWeight: 500 }}>SFC</div>
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>
          <SfcCanvas chains={phase.sfc.chains} />
        </div>
      </div>
    </div>
  );
}

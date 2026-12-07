// StepFieldbuses.jsx — Fieldbuses tab (migrated from App2, App1 inline-style)
import React, { useState, useEffect, useCallback } from 'react';
import {
  listHwControllers,
  listHwFieldbuses, createHwFieldbus, updateHwFieldbus, deleteHwFieldbus,
} from './api.js';

const S = {
  input: {
    width: '100%', padding: '6px 10px',
    border: '0.5px solid var(--color-border-secondary)',
    borderRadius: 'var(--border-radius-md)', fontSize: 13,
    background: 'var(--color-background-primary)', color: 'var(--color-text-primary)',
    boxSizing: 'border-box',
  },
  cellInput: {
    width: '100%', border: '1px solid var(--sx-petrol-border)',
    borderRadius: 4, padding: '2px 6px', fontSize: '0.8125rem',
    background: 'var(--color-background-primary)', color: 'var(--color-text-primary)',
    boxSizing: 'border-box',
  },
  th: {
    padding: '6px 10px', fontSize: 11, fontWeight: 600, textTransform: 'uppercase',
    letterSpacing: '0.04em', color: 'var(--color-text-secondary)',
    borderBottom: '0.5px solid var(--color-border-tertiary)',
    background: 'var(--color-background-secondary)', textAlign: 'left',
  },
  td: {
    padding: '6px 10px', fontSize: 13, borderBottom: '0.5px solid var(--color-border-tertiary)',
    color: 'var(--color-text-primary)',
  },
};

export default function StepFieldbuses({ projectId }) {
  const [controllers, setControllers]   = useState([]);
  const [controllerId, setControllerId] = useState(null);
  const [rows, setRows]                 = useState([]);
  const [loading, setLoading]           = useState(false);
  const [editingId, setEditingId]       = useState(null);
  const [draft, setDraft]               = useState({});
  const [error, setError]               = useState('');

  // Load controller list for project
  useEffect(() => {
    if (!projectId) return;
    listHwControllers(projectId).then(data => {
      setControllers(data);
      if (data.length > 0 && !controllerId) setControllerId(data[0].id);
    }).catch(e => setError(e.message));
  }, [projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    if (!controllerId) { setRows([]); return; }
    setLoading(true);
    try {
      const data = await listHwFieldbuses(controllerId);
      setRows(data);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  }, [controllerId]);

  useEffect(() => { load(); }, [load]);

  const startEdit = (row) => { setEditingId(row.id); setDraft({ ...row }); };
  const startNew = (protocol = 'PROFINET') => {
    setEditingId('new');
    setDraft({ hw_controller_id: controllerId, INT_DP_Subsystem: '', INT_Bus_DP_Address: '', T50_Fieldbus_Name: '', protocol });
  };
  const cancel = () => { setEditingId(null); setDraft({}); };

  const save = async () => {
    try {
      if (editingId === 'new') {
        await createHwFieldbus(draft);
      } else {
        await updateHwFieldbus(editingId, draft);
      }
      cancel();
      await load();
      setError('');
    } catch (e) { setError(e.message); }
  };

  const remove = async (id) => {
    if (!window.confirm('Delete this fieldbus? Stations that reference it will be unaffected but orphaned.')) return;
    try {
      await deleteHwFieldbus(id);
      await load();
    } catch (e) { setError(e.message); }
  };

  if (!projectId) {
    return (
      <div style={{ color: 'var(--color-text-secondary)', fontSize: 13, paddingTop: '2rem', textAlign: 'center' }}>
        Select or create a project first.
      </div>
    );
  }

  return (
    <div>
      {error && (
        <div style={{ background: 'var(--sx-red-bg)', border: '1px solid var(--sx-red-border)', borderRadius: 'var(--border-radius-md)',
            padding: '8px 12px', marginBottom: '1rem', fontSize: 13, color: 'var(--sx-red-strong)' }}>
          {error}
        </div>
      )}

      {/* Controller selector */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: '1rem' }}>
        <label style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em',
            color: 'var(--color-text-secondary)' }}>
          Controller
        </label>
        {controllers.length === 0 ? (
          <span style={{ fontSize: 13, color: 'var(--color-text-secondary)' }}>
            No controllers — create one on the Controller tab first.
          </span>
        ) : (
          <select value={controllerId || ''} onChange={e => setControllerId(Number(e.target.value))}
            style={{ ...S.input, width: 'auto', minWidth: 200 }}>
            {controllers.map(c => (
              <option key={c.id} value={c.id}>
                {c.T16_Controller_TagName || `Controller #${c.id}`}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Fieldbus table */}
      <div style={{ border: '0.5px solid var(--color-border-tertiary)',
          borderRadius: 'var(--border-radius-lg)', overflow: 'hidden',
          background: 'var(--color-background-primary)' }}>
        {/* Header row */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '8px 12px', borderBottom: '0.5px solid var(--color-border-tertiary)',
            background: 'var(--color-background-secondary)' }}>
          <span style={{ fontSize: 13, fontWeight: 500 }}>Fieldbuses</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => startNew('PROFIBUS')} disabled={!controllerId || controllers.length === 0}
              style={{ fontSize: 12, color: 'var(--sx-red)', background: 'transparent', border: '1px solid var(--sx-red)',
                  borderRadius: 4, padding: '4px 8px', cursor: controllerId ? 'pointer' : 'default', fontWeight: 500 }}>
              + PROFIBUS
            </button>
            <button onClick={() => startNew('PROFINET')} disabled={!controllerId || controllers.length === 0}
              style={{ fontSize: 12, color: 'var(--sx-petrol)', background: 'transparent', border: '1px solid var(--sx-petrol)',
                  borderRadius: 4, padding: '4px 8px', cursor: controllerId ? 'pointer' : 'default', fontWeight: 500 }}>
              + PROFINET
            </button>
          </div>
        </div>

        <FieldbusesTable rows={rows} editingId={editingId} draft={draft} setDraft={setDraft}
          onSave={save} onCancel={cancel} startEdit={startEdit} remove={remove}
          loading={loading} controllers={controllers} />
      </div>
    </div>
  );
}

function FieldbusesTable({ rows, editingId, draft, setDraft, onSave, onCancel, startEdit, remove, loading, controllers }) {
  const profibusRows = rows.filter(r => r.protocol === 'PROFIBUS');
  const profinetRows = rows.filter(r => r.protocol !== 'PROFIBUS');
  const isAddingNew = editingId === 'new';
  const newDraftProtocol = draft.protocol || 'PROFINET';

  const TableSection = ({ title, protocol, data }) => {
    const isDp = protocol === 'PROFIBUS';
    const headers = isDp ? ['Subsystem No.', 'Name', ''] : ['Subsystem No.', 'Name', 'IP Address', ''];
    const colSpan = isDp ? 3 : 4;
    return (
    <div style={{ marginBottom: 16 }}>
      <div style={{
        fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em',
        color: 'var(--color-text-secondary)', padding: '8px 12px', marginBottom: 8,
        borderLeft: `3px solid ${isDp ? 'var(--sx-red)' : 'var(--sx-petrol)'}` }}>
        {title}
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', borderRadius: 'var(--border-radius-md)', overflow: 'hidden',
        border: '0.5px solid var(--color-border-tertiary)', tableLayout: 'fixed' }}>
        <colgroup>
          <col style={{ width: 140 }} />
          <col />
          {!isDp && <col style={{ width: 160 }} />}
          <col style={{ width: 110 }} />
        </colgroup>
        <thead>
          <tr style={{ background: 'var(--color-background-secondary)' }}>
            {headers.map(h => (
              <th key={h} style={S.th}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(isAddingNew && newDraftProtocol === protocol) && (
            <EditRow draft={draft} setDraft={setDraft} onSave={onSave} onCancel={onCancel} isDp={isDp} />
          )}
          {data.map(row =>
            editingId === row.id ? (
              <EditRow key={row.id} draft={draft} setDraft={setDraft} onSave={onSave} onCancel={onCancel} isDp={isDp} />
            ) : (
              <tr key={row.id}>
                <td style={S.td}>{row.INT_DP_Subsystem ?? '—'}</td>
                <td style={{ ...S.td, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.T50_Fieldbus_Name
                    ? `${row.T50_Fieldbus_Name}: ${isDp ? 'DP master system' : 'PROFINET IO system'} (${row.INT_DP_Subsystem ?? '?'})`
                    : '—'}
                </td>
                {!isDp && <td style={S.td}>{row.T15_IP_Address || '—'}</td>}
                <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button onClick={() => startEdit(row)}
                    style={{ fontSize: 12, color: 'var(--sx-petrol)', background: 'none', border: 'none', cursor: 'pointer', marginRight: 12 }}>
                    Edit
                  </button>
                  <button onClick={() => remove(row.id)}
                    style={{ fontSize: 12, color: 'var(--sx-red)', background: 'none', border: 'none', cursor: 'pointer' }}>
                    Delete
                  </button>
                </td>
              </tr>
            )
          )}
          {data.length === 0 && !(isAddingNew && newDraftProtocol === protocol) && (
            <tr>
              <td colSpan={colSpan} style={{ ...S.td, textAlign: 'center', color: 'var(--color-text-secondary)', padding: '1rem' }}>
                No {protocol} fieldbuses configured
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
    );
  };

  return (
    <div>
      <TableSection title="PROFIBUS DP" protocol="PROFIBUS" data={profibusRows} />
      <TableSection title="PROFINET IO" protocol="PROFINET" data={profinetRows} />
      {!loading && profibusRows.length === 0 && profinetRows.length === 0 && editingId !== 'new' && (
        <div style={{ textAlign: 'center', color: 'var(--color-text-secondary)', padding: '2rem', fontSize: 13 }}>
          {controllers.length === 0
            ? 'Create a controller first, then add fieldbuses.'
            : 'No fieldbuses yet for this controller.'}
        </div>
      )}
    </div>
  );
}

function EditRow({ draft, setDraft, onSave, onCancel, isDp = false }) {
  const set = (field, value) => setDraft(d => ({ ...d, [field]: value }));
  const ci = { width: '100%', border: '1px solid var(--sx-petrol-border)', borderRadius: 4,
    padding: '2px 6px', fontSize: '0.8125rem',
    background: 'var(--color-background-primary)', color: 'var(--color-text-primary)', boxSizing: 'border-box' };
  const td = { padding: '5px 8px', borderBottom: '0.5px solid var(--color-border-tertiary)' };
  return (
    <tr style={{ background: 'color-mix(in srgb, var(--sx-petrol-bg) 30%, transparent)' }}>
      <td style={td}><input style={ci} type="number" value={draft.INT_DP_Subsystem ?? ''}
        onChange={e => set('INT_DP_Subsystem', e.target.value === '' ? '' : Number(e.target.value))} /></td>
      <td style={td}><input style={ci} value={draft.T50_Fieldbus_Name ?? ''}
        onChange={e => set('T50_Fieldbus_Name', e.target.value)} /></td>
      {!isDp && <td style={{ ...td, textAlign: 'right' }}><input style={ci} value={draft.T15_IP_Address ?? ''}
        onChange={e => set('T15_IP_Address', e.target.value)} /></td>}
      <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
        <button onClick={onSave} style={{ fontSize: 12, color: 'var(--sx-green-strong)', background: 'none', border: 'none',
            cursor: 'pointer', fontWeight: 500, marginRight: 10 }}>Save</button>
        <button onClick={onCancel} style={{ fontSize: 12, color: 'var(--color-text-secondary)',
            background: 'none', border: 'none', cursor: 'pointer' }}>Cancel</button>
      </td>
    </tr>
  );
}

import { useState, useMemo, useCallback } from 'react';
import { AgGridReact } from 'ag-grid-react';
import { sxQuartz } from './gridTheme';
import { applyHwIoList } from './api';

// ── Colour palette per status ─────────────────────────────────────────────────
const STATUS_STYLE = {
  new:       { bg: 'var(--sx-green-bg)', color: 'var(--sx-green-strong)', label: 'New'       },
  modified:  { bg: 'var(--sx-yellow-bg)', color: 'var(--sx-orange-strong)', label: 'Modified'  },
  missing:   { bg: 'var(--sx-red-bg)', color: 'var(--sx-red-strong)', label: 'Missing'   },
  unchanged: { bg: 'var(--sx-surface-2)', color: 'var(--sx-text-secondary)', label: 'Unchanged' },
};

function StatusBadge({ value }) {
  const s = STATUS_STYLE[value] || STATUS_STYLE.unchanged;
  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 4,
      fontSize: 11, fontWeight: 700, background: s.bg, color: s.color,
    }}>{s.label}</span>
  );
}

// Tabular breakdown of stations involved in a "Duplicate stations" error — shows which
// field(s) collided per station instead of forcing the user to parse a run-on sentence.
function ConflictTable({ rows }) {
  return (
    <table style={{ marginTop: 8, borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
      <thead>
        <tr style={{ borderBottom: '1px solid var(--sx-red-border)' }}>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Address</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Name</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>IP</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Conflict</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} style={{ borderBottom: '1px solid var(--sx-red-bg)' }}>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.address}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.name || '—'}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.ip || '—'}</td>
            <td style={{ padding: '4px 8px' }}>{r.reasons.join(', ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Tabular breakdown of a "Duplicate signal addresses" error — shows which tags are
// colliding on the same station/slot/channel, mirroring ConflictTable above.
function DuplicateAddressTable({ rows }) {
  return (
    <table style={{ marginTop: 8, borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
      <thead>
        <tr style={{ borderBottom: '1px solid var(--sx-red-border)' }}>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Station</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Slot</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Channel</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Conflicting Tags</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} style={{ borderBottom: '1px solid var(--sx-red-bg)' }}>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.address}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.slot}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.channel}</td>
            <td style={{ padding: '4px 8px' }}>{r.tags.join(', ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Tabular breakdown of a "Module order numbers not in hardware catalogue" error — shows
// which order numbers have no matching hw_module_templates row, mirroring the tables above.
function MissingCatalogueTable({ rows }) {
  return (
    <table style={{ marginTop: 8, borderCollapse: 'collapse', fontSize: 12, width: '100%' }}>
      <thead>
        <tr style={{ borderBottom: '1px solid var(--sx-red-border)' }}>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Order No</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Rows</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Stations</th>
          <th style={{ textAlign: 'left', padding: '4px 8px' }}>Sample Rows</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} style={{ borderBottom: '1px solid var(--sx-red-bg)' }}>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.orderNo}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.rowCount}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.stations.join(', ')}</td>
            <td style={{ padding: '4px 8px', fontFamily: 'var(--font-mono)' }}>{r.sampleRowNumbers.join(', ')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CheckboxCell({ value, node, onToggle }) {
  return (
    <input type="checkbox" checked={value} style={{ cursor: 'pointer' }}
      onChange={() => onToggle(node.data.key)} />
  );
}

// ── CSV export ────────────────────────────────────────────────────────────────
function exportCsv(items) {
  const headers = ['Status','Station Addr','Station Name','IP Address','Subsystem No',
    'Slot','Module Order No','Module Name','Channel','Tag','Signal Type','Description',
    'Property Changed','App Value','Imported Value'];
  const escape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;

  const rows = [];
  for (const item of items) {
    const src = item.status === 'missing' ? item.current : (item.incoming || item.current || {});
    const base = [
      item.status,
      src.station_address ?? '', src.station_name ?? '', src.ip_address ?? '',
      src.subsystem_no ?? '', src.slot ?? '', src.module_order_no ?? '',
      src.module_name ?? '', src.channel ?? '', src.tag ?? '',
      src.signal_type ?? '', src.description ?? '',
    ];
    if (item.changes && item.changes.length > 0) {
      for (const c of item.changes) {
        rows.push([...base, c.property, c.currentValue ?? '', c.importedValue ?? ''].map(escape).join(','));
      }
    } else {
      rows.push([...base, '', '', ''].map(escape).join(','));
    }
  }

  const csv = [headers.map(escape).join(','), ...rows].join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = 'hw_import_review.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ── Summary card ──────────────────────────────────────────────────────────────
function SummaryCard({ label, count, status, active, onClick }) {
  const s = STATUS_STYLE[status];
  return (
    <div onClick={onClick} style={{
      cursor: 'pointer', userSelect: 'none',
      padding: '10px 18px', borderRadius: 4, minWidth: 90, textAlign: 'center',
      background: active ? s.bg : 'var(--sx-surface)',
      border: `2px solid ${active ? s.color : 'var(--sx-on-color-muted)'}`,
      color: active ? s.color : 'var(--sx-text-2)',
      transition: 'all 0.15s',
    }}>
      <div style={{ fontSize: 22, fontWeight: 800 }}>{count}</div>
      <div style={{ fontSize: 12, fontWeight: 600, marginTop: 2 }}>{label}</div>
    </div>
  );
}

// ── Resolution stats banner (Tier 1 vs Tier 2) ────────────────────────────────
function ResolutionStatsBanner({ stats }) {
  if (!stats || !stats.total) return null;
  const { tier1 = 0, tier2Resolved = 0, tier2Unresolved = 0 } = stats;
  if (tier2Resolved === 0 && tier2Unresolved === 0) return null; // pure Tier 1 import — nothing to call out

  return (
    <div style={{
      display: 'flex', gap: 16, padding: '10px 20px', background: 'var(--sx-surface-2)',
      borderBottom: '1px solid var(--sx-petrol-bg)', flexShrink: 0, alignItems: 'center', fontSize: 12,
    }}>
      <span style={{ fontWeight: 700, color: 'var(--sx-petrol)' }}>Hardware Resolution:</span>
      <span style={{ color: 'var(--sx-text-2)' }}>Tier 1 (direct MLFB): <strong>{tier1}</strong></span>
      <span style={{ color: 'var(--sx-green-strong)' }}>Tier 2 (Protocol+SignalType): <strong>{tier2Resolved}</strong></span>
      {tier2Unresolved > 0 && (
        <span style={{
          color: 'var(--sx-red-strong)', fontWeight: 700, padding: '2px 8px', borderRadius: 4, background: 'var(--sx-red-bg)',
        }}>
          ⚠ Unresolved (needs manual fix): {tier2Unresolved}
        </span>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function HwImportReview({ importId, summary, items, parsedRows, fileName, resolutionStats, controllerName, queuePosition, duplicateAddressRows, missingCatalogueRows, onApplied, onClose }) {
  const [filter, setFilter]   = useState('all');
  const [selected, setSelected] = useState(() => {
    // Pre-select all non-unchanged rows
    const s = new Set();
    for (const it of items) if (it.status !== 'unchanged') s.add(it.key);
    return s;
  });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);
  const [applyConflictRows, setApplyConflictRows] = useState(null);
  // Seeded from the preview response so the conflict is visible the moment the
  // review screen opens, not only after a failed Apply.
  const [applyDuplicateAddrRows, setApplyDuplicateAddrRows] = useState(duplicateAddressRows || null);
  const [applyMissingCatalogueRows, setApplyMissingCatalogueRows] = useState(missingCatalogueRows || null);

  // Expand rows for modified items (one row per property change, or one row if no changes)
  const flatItems = useMemo(() => {
    const out = [];
    for (const item of items) {
      if (item.status === 'modified' && item.changes.length > 1) {
        // First row carries the full data; extra rows only show extra property diffs
        out.push({ ...item, _changeIdx: 0, _changeOf: item.changes.length,
                   propertyChanged: item.changes[0].property,
                   appValue: String(item.changes[0].currentValue ?? ''),
                   importedValue: String(item.changes[0].importedValue ?? '') });
        for (let i = 1; i < item.changes.length; i++) {
          out.push({ key: item.key + '__' + i, status: item.status,
                     objectName: '', station_address: '', station_name: '',
                     slot: '', channel: '', tag: '', signal_type: '',
                     _extra: true, _changeIdx: i, _changeOf: item.changes.length,
                     propertyChanged: item.changes[i].property,
                     appValue: String(item.changes[i].currentValue ?? ''),
                     importedValue: String(item.changes[i].importedValue ?? '') });
        }
      } else {
        const c = item.changes[0];
        out.push({ ...item,
                   propertyChanged: c ? c.property : '',
                   appValue: c ? String(c.currentValue ?? '') : '',
                   importedValue: c ? String(c.importedValue ?? '') : '' });
      }
    }
    return out;
  }, [items]);

  const filtered = useMemo(() => {
    if (filter === 'all') return flatItems;
    return flatItems.filter(r => !r._extra && r.status === filter ||
                                  r._extra && flatItems.find(x => x.key === r.key.split('__')[0])?.status === filter);
  }, [flatItems, filter]);

  const toggleKey = useCallback((key) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  const acceptAll  = () => setSelected(new Set(items.filter(i => i.status !== 'unchanged').map(i => i.key)));
  const rejectAll  = () => setSelected(new Set());
  const acceptSelected = () => {}; // grid selection handled per-row via checkbox
  const rejectSelected = () => {};

  const missingKeys = useMemo(() => items.filter(i => i.status === 'missing').map(i => i.key), [items]);

  const handleApply = async () => {
    setApplying(true);
    setApplyError(null);
    setApplyConflictRows(null);
    setApplyDuplicateAddrRows(null);
    setApplyMissingCatalogueRows(null);
    try {
      await applyHwIoList(importId, [...selected], parsedRows, fileName, missingKeys);
      onApplied();
    } catch (e) {
      setApplyError(e.message);
      setApplyConflictRows(e.conflictRows || null);
      setApplyDuplicateAddrRows(e.duplicateAddressRows || null);
      setApplyMissingCatalogueRows(e.missingCatalogueRows || null);
      setApplying(false);
    }
  };

  // AG Grid column defs
  const colDefs = useMemo(() => [
    {
      headerName: '', width: 40, pinned: 'left',
      cellRenderer: (p) => {
        if (p.data._extra) return null;
        return <CheckboxCell value={selected.has(p.data.key)} node={p} onToggle={toggleKey} />;
      },
      cellStyle: { display: 'flex', alignItems: 'center', justifyContent: 'center' },
    },
    {
      headerName: 'Status', field: 'status', width: 100, pinned: 'left',
      cellRenderer: (p) => {
        if (p.data._extra) return null;
        const badge = <StatusBadge value={p.value} />;
        if (p.data.stationConflicts && p.data.stationConflicts.length > 0) {
          return (
            <div title={p.data.stationConflicts.join('\n')} style={{ cursor: 'help' }}>
              {badge}
            </div>
          );
        }
        if (p.data.addressConflict && p.data.addressConflict.length > 0) {
          return (
            <div title={`Same address used by: ${p.data.addressConflict.join(', ')}`} style={{ cursor: 'help' }}>
              {badge}
            </div>
          );
        }
        return badge;
      },
      cellStyle: { display: 'flex', alignItems: 'center' },
    },
    { headerName: 'Addr',    field: 'incoming.station_address', width: 60,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.station_address ?? p.data.current?.station_address ?? '') },
    { headerName: 'Station', field: 'station_name', width: 160,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.station_name ?? p.data.current?.station_name ?? '') },
    { headerName: 'Slot',    width: 55,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.slot ?? p.data.current?.slot ?? '') },
    { headerName: 'Ch',      width: 50,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.channel ?? p.data.current?.channel ?? '') },
    { headerName: 'Tag',     width: 130,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.tag ?? p.data.current?.tag ?? '') },
    { headerName: 'Signal Type', width: 100,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.signal_type ?? p.data.current?.signal_type ?? '') },
    { headerName: 'Module', width: 200,
      valueGetter: p => p.data._extra ? '' : (p.data.incoming?.module_order_no ?? p.data.current?.module_order_no ?? ''),
      cellRenderer: (p) => {
        if (p.data._extra) return null;
        const value = p.data.incoming?.module_order_no ?? p.data.current?.module_order_no ?? '';
        if (p.data.unresolved) {
          return (
            <span style={{ color: 'var(--sx-red-strong)', fontWeight: 600 }} title="Tier 2 lookup failed — select the correct module manually">
              ⚠ {value}
            </span>
          );
        }
        if (p.data.resolvedByTier2) {
          return (
            <span style={{ color: 'var(--sx-green-strong)' }} title="Resolved via Protocol + Signal Type lookup (Tier 2)">
              {value} <span style={{ fontSize: 10, opacity: 0.8 }}>(Tier 2)</span>
            </span>
          );
        }
        return value;
      },
    },
    { headerName: 'Property Changed', field: 'propertyChanged', width: 150,
      cellStyle: p => p.data._extra ? { color: 'var(--sx-text-secondary)', fontStyle: 'italic' } : {} },
    { headerName: 'App Value',      field: 'appValue',      width: 140,
      cellStyle: { color: 'var(--sx-red-strong)' } },
    { headerName: 'Imported Value', field: 'importedValue', width: 140,
      cellStyle: { color: 'var(--sx-green-strong)' } },
  ], [selected, toggleKey]);

  const getRowStyle = useCallback((p) => {
    if (p.data._extra) return { background: 'var(--sx-surface-2)' };
    // Highlight station conflicts in red
    if (p.data.stationConflicts && p.data.stationConflicts.length > 0) {
      return { background: 'var(--sx-red-bg)', borderLeft: '3px solid var(--sx-red)' };
    }
    // Highlight duplicate-address rows (two tags sharing one slot/channel) in orange
    if (p.data.addressConflict && p.data.addressConflict.length > 0) {
      return { background: 'var(--sx-orange-bg)', borderLeft: '3px solid var(--sx-orange)' };
    }
    const s = STATUS_STYLE[p.data.status];
    return { background: s?.bg || 'var(--sx-surface)' };
  }, []);

  const selectedCount = selected.size;
  // Only an unresolved conflict blocks Apply — once the user re-imports a fixed
  // file, a fresh review opens with duplicateAddressRows empty and this clears.
  const hasUnresolvedDuplicateAddrs = !!applyDuplicateAddrRows?.length;
  // Same treatment for module order numbers with no catalogue template — apply-iolist
  // rejects these outright (see hwConfig.js), so block client-side too.
  const hasMissingCatalogueOrders = !!applyMissingCatalogueRows?.length;

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 2000,
      background: 'rgba(0, 0, 40, 0.55)', display: 'flex', alignItems: 'stretch',
    }}>
      <div style={{
        margin: 'auto', width: '96vw', maxWidth: 1400, height: '92vh',
        background: 'var(--sx-surface)', borderRadius: 4, display: 'flex', flexDirection: 'column',
        boxShadow: '0 20px 60px rgba(0, 0, 40, 0.35)', overflow: 'hidden',
      }}>
        {/* Header */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '14px 20px', background: 'var(--sx-petrol-fill)', color: 'var(--sx-on-color)', flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 18, fontWeight: 700 }}>Import Review &amp; Validation</span>
            {controllerName && (
              <span style={{
                fontSize: 13, fontWeight: 700, fontFamily: 'var(--font-mono, ui-monospace, monospace)',
                background: 'rgba(255,255,255,0.18)', padding: '2px 10px', borderRadius: 4,
              }}>
                {controllerName}
              </span>
            )}
            {queuePosition && (
              <span style={{ fontSize: 12, opacity: 0.85 }}>
                Controller {queuePosition.index} of {queuePosition.total}
              </span>
            )}
            <span style={{ fontSize: 13, opacity: 0.8 }}>{fileName}</span>
          </div>
          <button onClick={onClose} style={{
            background: 'none', border: 'none', color: 'var(--sx-on-color)', fontSize: 22,
            cursor: 'pointer', lineHeight: 1, padding: '0 4px',
          }}>✕</button>
        </div>

        {/* Duplicate-address conflict — shown at the top, as soon as the review opens
            (before Apply is ever clicked), since these rows would be rejected by the
            server anyway. */}
        {!applyError && applyDuplicateAddrRows && applyDuplicateAddrRows.length > 0 && (
          <div style={{
            padding: '10px 20px', borderBottom: '1px solid var(--sx-red-border)',
            background: 'var(--sx-surface-2)', color: 'var(--sx-red-strong)', fontSize: 13, flexShrink: 0,
          }}>
            <div>⚠ Duplicate signal addresses — resolve in the source file before applying:</div>
            <DuplicateAddressTable rows={applyDuplicateAddrRows} />
          </div>
        )}

        {/* Missing-catalogue conflict — same treatment: shown as soon as the review
            opens, since these rows would be rejected by the server anyway. */}
        {!applyError && applyMissingCatalogueRows && applyMissingCatalogueRows.length > 0 && (
          <div style={{
            padding: '10px 20px', borderBottom: '1px solid var(--sx-red-border)',
            background: 'var(--sx-surface-2)', color: 'var(--sx-red-strong)', fontSize: 13, flexShrink: 0,
          }}>
            <div>⚠ Module order numbers not in the hardware catalogue — add them to the Catalogue before applying:</div>
            <MissingCatalogueTable rows={applyMissingCatalogueRows} />
          </div>
        )}

        {/* Tier 1 / Tier 2 resolution stats */}
        <ResolutionStatsBanner stats={resolutionStats} />

        {/* Summary cards */}
        <div style={{
          display: 'flex', gap: 12, padding: '14px 20px', background: 'var(--sx-surface-2)',
          borderBottom: '1px solid var(--sx-border)', flexShrink: 0, flexWrap: 'wrap',
          alignItems: 'center',
        }}>
          <SummaryCard label="New"       count={summary.new}       status="new"       active={filter==='new'}       onClick={() => setFilter(f => f==='new'       ? 'all' : 'new')}       />
          <SummaryCard label="Modified"  count={summary.modified}  status="modified"  active={filter==='modified'}  onClick={() => setFilter(f => f==='modified'  ? 'all' : 'modified')}  />
          <SummaryCard label="Missing"   count={summary.missing}   status="missing"   active={filter==='missing'}   onClick={() => setFilter(f => f==='missing'   ? 'all' : 'missing')}   />
          <SummaryCard label="Unchanged" count={summary.unchanged} status="unchanged" active={filter==='unchanged'} onClick={() => setFilter(f => f==='unchanged' ? 'all' : 'unchanged')} />
          <div style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--sx-text-secondary)' }}>
            {summary.total} objects analysed &nbsp;·&nbsp; {selectedCount} selected for import
          </div>
        </div>

        {/* Filter chips */}
        <div style={{
          display: 'flex', gap: 8, padding: '8px 20px', background: 'var(--sx-surface)',
          borderBottom: '1px solid var(--sx-border)', flexShrink: 0,
        }}>
          {['all','new','modified','missing','unchanged'].map(f => (
            <button key={f} onClick={() => setFilter(f)} style={{
              padding: '4px 14px', borderRadius: 4, fontSize: 12, fontWeight: 600,
              border: '1px solid',
              borderColor: filter === f ? 'var(--sx-petrol)' : 'var(--sx-border)',
              background: filter === f ? 'var(--sx-petrol-fill)' : 'var(--sx-surface)',
              color: filter === f ? 'var(--sx-on-color)' : 'var(--sx-text-2)',
              cursor: 'pointer', textTransform: 'capitalize',
            }}>{f === 'all' ? `All (${summary.total})` : f}</button>
          ))}
        </div>

        {/* Grid */}
        <div className="ag-theme-alpine" style={{ flex: 1, overflow: 'hidden' }}>
          <AgGridReact
            theme={sxQuartz}
            rowData={filtered}
            columnDefs={colDefs}
            getRowStyle={getRowStyle}
            rowHeight={32}
            headerHeight={36}
            suppressMovableColumns
            suppressCellFocus
            defaultColDef={{ resizable: true, sortable: true }}
          />
        </div>

        {applyError && (
          <div style={{
            padding: '10px 20px', borderTop: '1px solid var(--sx-border)',
            background: 'var(--sx-surface-2)', color: 'var(--sx-red-strong)', fontSize: 13, flexShrink: 0,
          }}>
            <div>Error: {applyError}</div>
            {applyConflictRows && applyConflictRows.length > 0 && (
              <ConflictTable rows={applyConflictRows} />
            )}
            {applyDuplicateAddrRows && applyDuplicateAddrRows.length > 0 && (
              <DuplicateAddressTable rows={applyDuplicateAddrRows} />
            )}
            {applyMissingCatalogueRows && applyMissingCatalogueRows.length > 0 && (
              <MissingCatalogueTable rows={applyMissingCatalogueRows} />
            )}
          </div>
        )}

        {/* Action bar */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '12px 20px', borderTop: '1px solid var(--sx-border)', background: 'var(--sx-surface-2)',
          flexShrink: 0, gap: 10, flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => exportCsv(items)} style={{
              padding: '6px 14px', borderRadius: 4, border: '1px solid var(--sx-border)',
              background: 'var(--sx-surface)', cursor: 'pointer', fontSize: 13, fontWeight: 600,
            }}>⬇ Export Report</button>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={rejectAll} style={{
              padding: '6px 14px', borderRadius: 4, border: '1px solid var(--sx-border)',
              background: 'var(--sx-surface)', cursor: 'pointer', fontSize: 13,
            }}>Deselect All</button>
            <button onClick={acceptAll} style={{
              padding: '6px 14px', borderRadius: 4, border: '1px solid var(--sx-border)',
              background: 'var(--sx-surface)', cursor: 'pointer', fontSize: 13,
            }}>Select All Changes</button>
            <button
              onClick={handleApply}
              disabled={applying || selectedCount === 0 || hasUnresolvedDuplicateAddrs || hasMissingCatalogueOrders}
              title={hasUnresolvedDuplicateAddrs ? 'Resolve duplicate signal addresses before applying'
                : hasMissingCatalogueOrders ? 'Add the missing order numbers to the hardware catalogue before applying' : undefined}
              style={{
                padding: '6px 18px', borderRadius: 4, border: 'none',
                background: applying || selectedCount === 0 || hasUnresolvedDuplicateAddrs || hasMissingCatalogueOrders ? 'var(--sx-text-disabled)' : 'var(--sx-petrol-fill)',
                color: 'var(--sx-on-color)', cursor: applying || selectedCount === 0 || hasUnresolvedDuplicateAddrs || hasMissingCatalogueOrders ? 'default' : 'pointer',
                fontSize: 13, fontWeight: 700,
              }}
            >{applying ? 'Applying…' : `Apply ${selectedCount} Change${selectedCount !== 1 ? 's' : ''}`}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

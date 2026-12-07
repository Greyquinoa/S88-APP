// SfcParameterCatalog.jsx — read-only parameter catalog for one EquipmentPhase:
// left nav of parameter-folder types, right grid of that folder's parameters.
import { useState, useMemo } from 'react';
import { AgGridReact } from 'ag-grid-react';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import { ROW_SELECTED_BG, EmptyState } from './ImportUIKit.jsx';

ModuleRegistry.registerModules([AllCommunityModule]);

const COLUMN_DEFS = [
  { field: 'name', headerName: 'Name', flex: 1, minWidth: 140 },
  { field: 'displayName', headerName: 'Display name', flex: 1, minWidth: 140 },
  { field: 'number', headerName: 'Number', width: 100 },
  { field: 'default', headerName: 'Default', flex: 1, minWidth: 120 },
  { field: 'comment', headerName: 'Comment', flex: 2, minWidth: 200 },
];

const BLOCK_CONTACT_COLUMN_DEFS = [
  { field: 'name', headerName: 'Name', flex: 1, minWidth: 160 },
  { field: 'type', headerName: 'Assigned type', flex: 1, minWidth: 200 },
];

export default function SfcParameterCatalog({ folders }) {
  const nonEmptyFolders = useMemo(() => (folders || []).filter(f => f.parameters.length > 0), [folders]);
  const [selectedType, setSelectedType] = useState(() => nonEmptyFolders[0]?.type || null);

  const activeFolder = useMemo(
    () => nonEmptyFolders.find(f => f.type === selectedType) || nonEmptyFolders[0] || null,
    [nonEmptyFolders, selectedType]
  );

  if (!nonEmptyFolders.length) {
    return <EmptyState>This phase has no parameters.</EmptyState>;
  }

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0 }}>
      <div style={{
        width: 220, flexShrink: 0, borderRight: '1px solid rgb(var(--sx-ink) / 0.08)',
        overflowY: 'auto', padding: '8px 0',
      }}>
        {nonEmptyFolders.map(f => {
          const active = f.type === (activeFolder?.type);
          return (
            <div key={f.type} onClick={() => setSelectedType(f.type)}
              style={{
                padding: '8px 16px', cursor: 'pointer', fontSize: 13,
                background: active ? ROW_SELECTED_BG : 'transparent',
                fontWeight: active ? 500 : 400,
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              }}>
              <span>{f.displayName}</span>
              <span style={{ fontSize: 11, color: 'var(--color-text-secondary)' }}>{f.parameters.length}</span>
            </div>
          );
        })}
      </div>
      <div className="ag-theme-quartz" style={{ flex: 1, minWidth: 0, padding: 8 }}>
        <AgGridReact
          rowData={activeFolder?.parameters || []}
          columnDefs={activeFolder?.kind === 'blockContacts' ? BLOCK_CONTACT_COLUMN_DEFS : COLUMN_DEFS}
          defaultColDef={{ resizable: true, sortable: true }}
          domLayout="normal"
          headerHeight={32}
          rowHeight={30}
        />
      </div>
    </div>
  );
}

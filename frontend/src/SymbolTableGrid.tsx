import { useCallback, useMemo, useRef, useEffect, useState } from "react";
import { AgGridReact } from "ag-grid-react";
import type {
  ColDef,
  CellStyle,
  GridApi,
} from "ag-grid-community";
import {
  AllCommunityModule,
  ModuleRegistry,
  themeQuartz,
} from "ag-grid-community";
// @ts-ignore
import "./SymbolTableGrid.css";
import { SX_GRID_PARAMS } from './gridTheme';

ModuleRegistry.registerModules([AllCommunityModule]);

// ── Types ─────────────────────────────────────────────────────────────────────

export interface Channel {
  channel: number;
  tag: string | null;
  signal_type: string | null;
  description: string | null;
}

export interface SymbolRow {
  rowNum: number;
  station: string;
  deviceSlotChannel: string;
  address: string;
  signalName: string;
  dataType: string;
  description: string;
}

interface SymbolTableGridProps {
  data: SymbolRow[];
  loading?: boolean;
}

// ── Data Type Badge Cell Renderer ─────────────────────────────────────────────

function DataTypeBadgeRenderer(props: { value: string }) {
  const badgeStyle: CellStyle = {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    padding: "2px 8px",
    borderRadius: 4,
    fontSize: 11,
    fontWeight: 600,
    fontFamily: "var(--font-sans, system-ui, -apple-system, sans-serif)",
    whiteSpace: "nowrap",
  };

  const colors: Record<string, [string, string]> = {
    BOOL: ["var(--sx-petrol-bg)", "var(--sx-petrol)"],
    DI: ["var(--sx-petrol-bg)", "var(--sx-petrol)"],
    DO: ["var(--sx-orange-border)", "var(--sx-orange)"],
    AI: ["var(--sx-green-bg)", "var(--sx-green-strong)"],
    AO: ["var(--sx-red-border)", "var(--sx-red-strong)"],
    IB: ["var(--sx-green-bg)", "var(--sx-green-strong)"],
    QB: ["var(--sx-red-border)", "var(--sx-red-strong)"],
    PA: ["var(--sx-purple-bg)", "var(--sx-purple-strong)"],
    INFRA: ["var(--sx-surface-2)", "var(--sx-text-2)"],
    MIXED: ["var(--sx-yellow-bg)", "var(--sx-orange-strong)"],
  };

  const [bg, fg] = colors[props.value] || ["var(--sx-surface-2)", "var(--sx-text-secondary)"];

  return (
    <span style={{ ...badgeStyle, background: bg, color: fg }}>
      {props.value}
    </span>
  );
}

// ── SymbolTableGrid Component ─────────────────────────────────────────────────

export default function SymbolTableGrid({ data, loading = false }: SymbolTableGridProps) {
  const gridRef = useRef<AgGridReact<SymbolRow>>(null);
  const [gridApi, setGridApi] = useState<GridApi<SymbolRow> | null>(null);

  const theme = useMemo(
    () =>
      themeQuartz.withParams({
        fontSize: 12,
        headerHeight: 36,
        ...SX_GRID_PARAMS,
      }),
    []
  );

  const columns: ColDef<SymbolRow>[] = useMemo(() => [
    {
      field: "rowNum",
      headerName: "#",
      width: 50,
      sortable: false,
      filter: false,
      suppressMenu: true,
      floatingFilter: false,
      cellStyle: { textAlign: "center", color: "var(--sx-text-disabled)", fontSize: 12 },
    },
    {
      field: "station",
      headerName: "Station",
      width: 140,
      sortable: true,
      filter: "agTextColumnFilter",
      suppressMenu: true,
      floatingFilter: true,
    },
    {
      field: "deviceSlotChannel",
      headerName: "Device/Slot/Channel",
      width: 160,
      sortable: true,
      filter: "agTextColumnFilter",
      suppressMenu: true,
      floatingFilter: true,
      cellStyle: { fontFamily: "var(--font-mono)", color: "var(--sx-text-secondary)", fontSize: 11 },
    },
    {
      field: "address",
      headerName: "ADDRESS",
      width: 120,
      sortable: true,
      filter: "agTextColumnFilter",
      suppressMenu: true,
      floatingFilter: true,
      cellStyle: { fontFamily: "var(--font-mono)", color: "var(--sx-petrol)", fontWeight: 600, fontSize: 13 },
    },
    {
      field: "signalName",
      headerName: "Signal Name",
      flex: 1,
      minWidth: 250,
      sortable: true,
      filter: "agTextColumnFilter",
      suppressMenu: true,
      floatingFilter: true,
      cellStyle: { fontFamily: "var(--font-mono)", color: "var(--sx-text)" },
    },
    {
      field: "dataType",
      headerName: "Data Type",
      width: 130,
      sortable: true,
      /* agSetColumnFilter is an enterprise module and is not registered here —
         using it logs AG Grid error #200 and leaves the column unfilterable. */
      filter: "agTextColumnFilter",
      suppressMenu: true,
      floatingFilter: true,
      cellRenderer: DataTypeBadgeRenderer,
    },
    {
      field: "description",
      headerName: "Description",
      flex: 1,
      minWidth: 250,
      sortable: true,
      filter: "agTextColumnFilter",
      suppressMenu: true,
      floatingFilter: true,
    },
  ], []);

  const defaultColDef: ColDef<SymbolRow> = useMemo(() => ({
    resizable: true,
    suppressMovable: false,
    suppressSizeToFit: false,
  }), []);

  const onGridReady = useCallback(({ api }: { api: GridApi<SymbolRow> }) => {
    setGridApi(api);
    setTimeout(() => {
      api.sizeColumnsToFit();
    }, 100);
  }, []);

  return (
    <div className="st-root">
      <div className="st-grid-wrap">
        {loading ? (
          <div className="st-loading">
            <div className="st-spinner">⟳</div>
            <span>Loading signals…</span>
          </div>
        ) : data.length === 0 ? (
          <div className="st-empty">
            <div className="st-empty-icon">◉</div>
            <div className="st-empty-title">No Signals Configured</div>
            <div className="st-empty-message">
              Configure hardware stations and assign signal names to see them here.
            </div>
          </div>
        ) : (
          <AgGridReact<SymbolRow>
            ref={gridRef}
            rowData={data}
            columnDefs={columns}
            defaultColDef={defaultColDef}
            theme={theme}
            pagination={false}
            enableCellTextSelection={true}
            rowHeight={32}
            headerHeight={36}
            floatingFilterHeight={32}
            animateRows={false}
            rowBuffer={10}
            onGridReady={onGridReady}
            /* deviceSlotChannel is the only globally-unique key: the mnemonic
               address repeats across stations (ET1 and ET2 both have "I 0.0"). */
            getRowId={({ data }) => data.deviceSlotChannel}
            /* NOT autoHeight — that renders every row into the DOM and costs
               seconds at a few thousand signals. Normal layout virtualizes. */
            style={{ height: "100%" }}
          />
        )}
      </div>
      <div className="st-status">
        {data.length > 0 && (
          <span className="st-row-count">{data.length} signal{data.length !== 1 ? 's' : ''}</span>
        )}
      </div>
    </div>
  );
}

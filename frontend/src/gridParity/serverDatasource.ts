// Infinite-row-model datasource backed by POST /api/grid/.../query.
// AG Grid Community's Infinite Row Model sends the sort/filter models; we
// forward them as-is (the server validates and translates to parameterised SQL).
import type { IDatasource, IGetRowsParams } from "ag-grid-community";
import type { DistinctResult } from "./SetFilter.tsx";

export interface ServerGridApi {
  query(body: Record<string, unknown>): Promise<{ rows: any[]; lastRow: number | null; totalCount?: number }>;
  distinct(col: string, search: string, limit?: number): Promise<DistinctResult>;
}

export interface DatasourceOptions {
  api: () => ServerGridApi | undefined;
  quickFilter: () => string;
  onTotal: (n: number) => void;
  onError: (message: string | null) => void;
  onLoading?: (loading: boolean) => void;
  pageSize?: number;
}

export function makeServerDatasource(opts: DatasourceOptions): IDatasource {
  return {
    getRows(params: IGetRowsParams) {
      const api = opts.api();
      if (!api) { params.failCallback(); return; }
      opts.onLoading?.(true);
      api.query({
        startRow: params.startRow,
        endRow: params.endRow,
        sortModel: params.sortModel.map((s) => ({ colId: s.colId, sort: s.sort })),
        filterModel: params.filterModel ?? {},
        quickFilter: opts.quickFilter() || undefined,
        // The total only changes with filters, so ask on the first block.
        countTotal: params.startRow === 0,
      })
        .then((res) => {
          if (res.totalCount !== undefined) opts.onTotal(res.totalCount);
          opts.onError(null);
          params.successCallback(res.rows, res.lastRow ?? undefined);
        })
        .catch((e: Error) => { opts.onError(e?.message || "Query failed"); params.failCallback(); })
        .finally(() => opts.onLoading?.(false));
    },
  };
}

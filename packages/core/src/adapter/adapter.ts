import type { AdapterCapabilities, ExportFormat } from "./capabilities";
import type { AdapterResult } from "./errors";
import type { Query } from "./query";
import type { PatchObserver } from "../live/patch";

export interface GetRowsRequest<TRow> {
  query: Query<TRow>;
  signal?: AbortSignal;
}

export interface GetRowsResponse<TRow> {
  rows: readonly TRow[];
  totalCount?: number;
  nextCursor?: string;
  prevCursor?: string;
  pinnedTop?: readonly TRow[];
  pinnedBottom?: readonly TRow[];
}

export type GetRowsResult<TRow> = AdapterResult<GetRowsResponse<TRow>>;

export interface Adapter<TRow> {
  readonly capabilities: AdapterCapabilities;
  getRows(query: Query<TRow>, ctx?: { signal?: AbortSignal }): Promise<GetRowsResult<TRow>>;
  subscribe?(observer: PatchObserver<TRow>): () => void;
  exportRows?(
    query: Query<TRow>,
    format: ExportFormat,
    ctx?: { signal?: AbortSignal },
  ): Promise<AdapterResult<Blob | string | Uint8Array>>;
}

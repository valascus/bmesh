import { useEffect, useRef } from "react";
import {
  Sel,
  InMemoryAdapter,
  interactionOf,
  ok,
  type AdapterCapabilities,
  type BulkAction,
  type ColumnDef,
  type GridApi,
  type InteractionHost,
  type Query,
  type RowAction,
} from "@bmesh/core";

// Shared building blocks for every focused example. Examples import from here so column,
// row, adapter, and action definitions are defined once and reused — never duplicated.

export interface Row {
  id: string;
  account: string;
  amount: number;
  status: "ok" | "review" | "hold";
  region: "amer" | "emea" | "apac";
  owner: string;
  score: number;
  segment: "enterprise" | "midmarket" | "smb";
  updatedAt: string;
}

export const getRowId = (row: Row): string => row.id;

/** For a page without a dialog of its own: an action with `requiresConfirm` does not run without a confirm. */
export const confirmInPage = ({ label }: { label: string }): Promise<boolean> =>
  Promise.resolve(window.confirm(`${label}?`));

/**
 * Deterministic row generator. The seeded values drive several specs (e.g. `status === "hold"`
 * rows get the danger tone, `region`/`segment` cycle for grouping/filtering). Generating on
 * demand lets focused examples pick a small or large dataset without duplicating seed logic.
 */
export const makeRow = (index: number): Row => ({
  id: String(index),
  account: `Account ${index.toString().padStart(6, "0")}`,
  amount: index + 0.5,
  status: index % 17 === 0 ? "hold" : index % 7 === 0 ? "review" : "ok",
  region: index % 3 === 0 ? "amer" : index % 3 === 1 ? "emea" : "apac",
  owner: `Owner ${index % 97}`,
  score: (index * 13) % 100,
  segment: index % 5 === 0 ? "enterprise" : index % 2 === 0 ? "midmarket" : "smb",
  updatedAt: `2026-05-${String((index % 28) + 1).padStart(2, "0")}`,
});

export const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, index) => makeRow(index));

/** A modest dataset for feature demos that do not need virtualization scale. */
export const sampleRows: Row[] = makeRows(500);

/** A large dataset for select-all / virtualization where `totalCount` must exceed the window. */
export const largeRowCount = 100_000;
export const largeRows: Row[] = makeRows(largeRowCount);

const sumAmounts = (rows: readonly Row[]): number =>
  rows.reduce((total, row) => total + row.amount, 0);

export const pinnedTopRows: readonly Row[] = [
  {
    id: "summary-top",
    account: "Static summary row",
    amount: sumAmounts(largeRows),
    status: "ok",
    region: "amer",
    owner: "Operations",
    score: 100,
    segment: "enterprise",
    updatedAt: "2026-05-20",
  },
];

export const pinnedBottomRows: readonly Row[] = [
  {
    id: "summary-bottom",
    account: "Static disclosure row",
    amount: 0,
    status: "review",
    region: "emea",
    owner: "Compliance",
    score: 0,
    segment: "midmarket",
    updatedAt: "2026-05-20",
  },
];

export const rowActions: RowAction<Row>[] = [
  {
    id: "review",
    label: "Review",
    scope: "row",
    tone: "info",
    onClick: (row, ctx) => {
      // eslint-disable-next-line no-console
      console.info(`Reviewing account ${row.account}`);
      ctx.closeMenu();
    },
  },
  {
    id: "escalate",
    label: "Escalate",
    scope: "row",
    tone: "warning",
    requiresConfirm: true,
    onClick: (row, ctx) => {
      // eslint-disable-next-line no-console
      console.info(`Escalating account ${row.account}`);
      ctx.closeMenu();
    },
  },
];

export const bulkActions: BulkAction<Row>[] = [
  {
    id: "writeOff",
    label: "Write off",
    scope: "bulk",
    tone: "warning",
    onClick: (selection, ctx) => {
      // Ticked ids are listed; a select-all or a ticked group would send `Sel.toFilter(selection)`
      // to a server bulk endpoint instead.
      if (!Sel.needsMaterialisation(selection)) {
        // eslint-disable-next-line no-console
        console.info(`Writing off ${selection.include.size} rows`);
      }
      ctx.refresh();
    },
  },
];

/** The bulk actions of the batteries demo: one of them asks before it runs. */
export const batteryBulkActions: BulkAction<Row>[] = [
  ...bulkActions,
  {
    id: "archive",
    label: "Archive",
    scope: "bulk",
    tone: "danger",
    requiresConfirm: true,
    onClick: (selection) => {
      // eslint-disable-next-line no-console
      console.info(`Archiving ${selection.include.size} rows`);
    },
  },
];

/** Data columns without the actions column — used by examples that do not surface row actions. */
export const dataColumns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string", header: "ID", width: 96, pinned: "start" },
  { id: "account", field: "account", type: "string", header: "Account", width: 280 },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "USD",
    header: "Amount",
    width: 140,
  },
  {
    id: "region",
    field: "region",
    type: "enum",
    values: ["amer", "emea", "apac"],
    header: "Region",
    width: 180,
  },
  { id: "owner", field: "owner", type: "string", header: "Owner", width: 240 },
  { id: "score", field: "score", type: "number", header: "Score", width: 160 },
  {
    id: "segment",
    field: "segment",
    type: "enum",
    values: ["enterprise", "midmarket", "smb"],
    header: "Segment",
    width: 240,
  },
  { id: "updatedAt", field: "updatedAt", type: "string", header: "Updated", width: 220 },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: ["ok", "review", "hold"],
    header: "Status",
    width: 120,
    pinned: "end",
  },
];

/** The actions column appended after the pinned status column. */
export const actionsColumn: ColumnDef<Row> = {
  id: "actions",
  type: "actions",
  header: "Actions",
  width: 200,
  pinned: "end",
  actions: rowActions,
};

/** Full column set including the actions column (matches the original kitchen-sink layout). */
export const columns: ColumnDef<Row>[] = [...dataColumns, actionsColumn];

/** Conditional-formatting overlays driving cell tone classes and inline styles. */
export const columnOverlays = [
  {
    id: "amount",
    cellClassRules: {
      "bmesh-cell-tone-danger": (value: unknown) => typeof value === "number" && value < 0,
    },
    cellStyle: (value: unknown) =>
      typeof value === "number" && value > 100_000 ? { fontWeight: 700 } : {},
  },
  {
    id: "score",
    cellClassRules: {
      "bmesh-cell-tone-warning": (value: unknown) => typeof value === "number" && value < 20,
    },
  },
] as const;

export const rowClassRules = {
  "bmesh-row-tone-danger": (row: Row) => row.status === "hold",
};

export const detailSlots = {
  renderDetail: ({ row, rowId }: { row: Row; rowId: string }) => {
    const reviewState = row.status === "ok" ? "Auto matched" : "Needs review";
    const reason =
      row.status === "hold"
        ? "Amount or owner requires compliance approval"
        : row.status === "review"
          ? "Score threshold routed this account to operations"
          : "Account, region, and owner signals are aligned";

    return (
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(180px, 1fr) minmax(220px, 2fr) minmax(140px, auto)",
          gap: 12,
          alignItems: "center",
          padding: "10px 14px",
          color: "var(--bmesh-color-text, #1d2433)",
          background: "var(--bmesh-color-surface-muted, #f6f8fb)",
          borderBlockStart: "1px solid var(--bmesh-color-border, #d8dee8)",
          borderBlockEnd: "1px solid var(--bmesh-color-border, #d8dee8)",
          fontSize: 13,
          lineHeight: 1.35,
        }}
      >
        <div>
          <strong>Audit</strong>
          <div>
            Row {rowId} updated {row.updatedAt}
          </div>
        </div>
        <div>
          <strong>Match reason</strong>
          <div>{reason}</div>
        </div>
        <div>
          <strong>{reviewState}</strong>
          <div>{row.owner}</div>
        </div>
      </div>
    );
  },
};

/** Immutably replace a row's fields, returning a fresh array (for adapter.setData re-publishes). */
export const replaceRow = (
  rows: readonly Row[],
  rowId: string,
  fieldUpdates: Partial<Row>,
): Row[] => {
  const next = rows.slice();
  const index = next.findIndex((row) => row.id === rowId);
  if (index === -1) throw new Error(`patchRow: row ${rowId} not found`);
  const current = next[index];
  if (!current) throw new Error(`patchRow: row ${rowId} not found`);
  next[index] = { ...current, ...fieldUpdates };
  return next;
};

export interface MakeAdapterOptions {
  rows?: readonly Row[];
  capabilities?: Partial<AdapterCapabilities>;
  columns?: readonly ColumnDef<Row>[];
}

/** Construct an InMemoryAdapter over a chosen dataset. Defaults to the sample dataset + columns. */
export const makeAdapter = (options: MakeAdapterOptions = {}): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows: options.rows ?? sampleRows,
    columns: options.columns ?? columns,
    getRowId,
    ...(options.capabilities ? { capabilities: options.capabilities } : {}),
  });

/**
 * Select-all-capable adapter over the large dataset. `selectAllAcrossPages` is already true in
 * the in-memory defaults; the large dataset is what makes `totalCount` exceed the loaded window
 * so the select-all banner appears.
 */
export const makeSelectAllAdapter = (): InMemoryAdapter<Row> =>
  makeAdapter({
    rows: largeRows,
    capabilities: { selectAllAcrossPages: true, totalCount: "exact" },
  });

/**
 * `total` rows that exist only when asked for, as a server holds them: each request builds its own
 * window. No sort or filter. For row counts too large to keep in memory (T-PF-08).
 */
export const makeWindowedAdapter = (total: number): InMemoryAdapter<Row> => {
  const adapter = makeAdapter({ rows: [], capabilities: { totalCount: "exact" } });
  adapter.getRows = async ({ range }) => {
    const offset = range.kind === "offset" ? range.offset : 0;
    const length = Math.max(0, Math.min(range.limit, total - offset));
    const rows = Array.from({ length }, (_, i) => makeRow(offset + i));
    return ok({ kind: "flat", rows, totalCount: total });
  };
  return adapter;
};

declare global {
  interface Window {
    gridApi?: GridApi<Row>;
    adapter?: InMemoryAdapter<Row>;
    queryLog?: Query<Row>[];
    patchRow?: (rowId: string, fieldUpdates: Partial<Row>) => void;
    /** The open-row host (`interactionOf(api)`): `setOpenRow` for the a11y and open-row specs. */
    interactionHost?: InteractionHost<Row>;
  }
}

/**
 * Expose the DEV globals (`window.gridApi`, `window.adapter`, `window.queryLog`, `window.patchRow`)
 * that several Playwright specs rely on. Wraps `adapter.getRows` to record queries and installs a
 * `patchRow` driven by the supplied mutable rows ref. Gate the call on `import.meta.env.DEV`.
 *
 * Returns a cleanup function for the effect.
 */
export const installDevGlobals = (
  api: GridApi<Row>,
  adapter: InMemoryAdapter<Row>,
  rowsRef: { current: readonly Row[] },
): (() => void) => {
  window.gridApi = api;
  window.interactionHost = interactionOf(api);
  window.adapter = adapter;
  window.queryLog = [];
  const originalGetRows = adapter.getRows.bind(adapter);
  adapter.getRows = (
    query: Parameters<typeof originalGetRows>[0],
    context: Parameters<typeof originalGetRows>[1],
  ) => {
    window.queryLog?.push(query);
    return originalGetRows(query, context);
  };
  window.patchRow = (rowId, fieldUpdates) => {
    const next = replaceRow(rowsRef.current, rowId, fieldUpdates);
    rowsRef.current = next;
    adapter.setData(next);
  };

  return () => {
    if (window.gridApi === api) delete window.gridApi;
    if (window.adapter === adapter) delete window.adapter;
    delete window.queryLog;
    delete window.patchRow;
    delete window.interactionHost;
  };
};

/** Test scaffolding: the DEV globals of `installDevGlobals`, for a page that owns its grid. */
export const useDevGlobals = (api: GridApi<Row>, adapter: InMemoryAdapter<Row>): void => {
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);
};

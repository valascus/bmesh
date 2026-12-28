import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import {
  Sel,
  createRequestScheduler,
  densityOf,
  ok,
  type Adapter,
  type ColumnDef,
  type GridApi,
  type GroupClause,
  type GroupRow,
  type GroupScopePart,
  type RequestScheduler,
} from "@bmesh/core";
import {
  createCallbackAdapter,
  createLatencyAdapter,
  type LatencyAdapter,
} from "@bmesh/adapter-kit";
import { BMesh, useGridApi, type CellRendererProps, type ReactColumnOverlay } from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";
import { exposeDiagnostics } from "./perf-diagnostics";

/**
 * `perf-finance-split`: the reference perf workload of master plan 10.1. Two grids side by side
 * (a finance "split" layout), each over 200,000 server rows from `createLatencyAdapter` (seed
 * 20261221, 120 ms +- 40 ms seeded jitter), 30 columns (12 main visible; a selection and a marker
 * column pinned start; an actions column pinned end; 15 more hidden), 5 custom-renderer columns
 * (marker, status, money with the row currency, score bar, flags) and 28 px rows.
 *
 * Today's closest equivalent of "block size 50" is `maxRowsPerRequest: 50`, paired with
 * `prefetchRows: 30`: with the default `prefetchRows` of 50 the initial window (visible + prefetch)
 * exceeds the request cap and today's grid never leaves "Loading rows" (observed in P0; a finding for
 * the fetch-policy work, not worked around further). The shared
 * `RequestScheduler` (maxConcurrent 5) of the plan does not exist yet, so each grid fetches alone.
 * Both grids and their adapters are exposed on `window.__bmeshPerfSplit` for perf specs, and each
 * grid's diagnostics stream on `window.__bmeshDiagnostics` (`left`, `right`; dev and perf builds).
 * `window.__bmeshPerfSplit.actions` drives the PF-FETCH-0 session of T-PF-10: parent re-renders,
 * callback/column identity churn, density, column ops, selection, locale and one same-frame
 * filter + sort change (PF-FETCH-QUERY).
 */

export const PERF_SPLIT_ROW_COUNT = 200_000;
export const PERF_SPLIT_SEED = 20261221;
export const PERF_SPLIT_BLOCK_SIZE = 50;
export const PERF_SPLIT_ROW_HEIGHT = 28;

const CURRENCIES = ["EUR", "USD", "GBP", "JPY", "CHF"] as const;
const STATUSES = ["matched", "review", "break", "pending"] as const;
const FLAGS = ["fx", "late", "manual", "dup", "hold"] as const;
const HIDDEN_COLUMN_COUNT = 15;

type Currency = (typeof CURRENCIES)[number];
type HiddenKey = `h${string}`;

export interface SplitRow {
  id: string;
  ref: string;
  account: string;
  counterparty: string;
  side: "debit" | "credit";
  status: (typeof STATUSES)[number];
  /** Decimal string at the currency's scale (JPY has 0 decimals). */
  amount: string;
  currency: Currency;
  score: number;
  flags: string;
  date: string;
  owner: string;
  age: number;
  [hidden: HiddenKey]: string | number;
}

const HIDDEN_IDS: readonly HiddenKey[] = Array.from(
  { length: HIDDEN_COLUMN_COUNT },
  (_, i) => `h${String(i + 1).padStart(2, "0")}` as HiddenKey,
);

/** Deterministic row from its index; `salt` keeps the two grids' data distinct. */
export const makeSplitRow = (index: number, salt: number): SplitRow => {
  const n = index + salt * 7_919;
  const currency = CURRENCIES[n % CURRENCIES.length]!;
  const minor = ((n * 7_919) % 9_000_000) + 100;
  const amount = currency === "JPY" ? String(Math.round(minor / 100)) : (minor / 100).toFixed(2);
  const flagCount = n % 3;
  const row: SplitRow = {
    id: `${salt}-${index}`,
    ref: `REF-${String(index).padStart(7, "0")}`,
    account: `ACC-${String(n % 1_000).padStart(4, "0")}`,
    counterparty: `Counterparty ${n % 313}`,
    side: n % 2 === 0 ? "debit" : "credit",
    status: STATUSES[n % STATUSES.length]!,
    amount,
    currency,
    score: (n * 13) % 101,
    flags: FLAGS.slice(0, flagCount)
      .map((_, k) => FLAGS[(n + k) % FLAGS.length]!)
      .join(","),
    date: `2026-${String((n % 12) + 1).padStart(2, "0")}-${String((n % 28) + 1).padStart(2, "0")}`,
    owner: `Owner ${n % 41}`,
    age: n % 365,
  };
  HIDDEN_IDS.forEach((key, k) => {
    row[key] = k % 2 === 0 ? `v${(n * (k + 3)) % 10_000}` : (n * (k + 5)) % 100_000;
  });
  return row;
};

export const getSplitRowId = (row: SplitRow): string => row.id;

// Columns are module-level and stable: a new array identity rebuilds the grid today.
const mainColumns: readonly ColumnDef<SplitRow>[] = [
  { id: "ref", field: "ref", type: "string", header: "Reference", width: 120 },
  { id: "account", field: "account", type: "string", header: "Account", width: 100 },
  { id: "counterparty", field: "counterparty", type: "string", header: "Counterparty", width: 150 },
  { id: "side", field: "side", type: "string", header: "Side", width: 70 },
  { id: "status", field: "status", type: "string", header: "Status", width: 100 },
  { id: "amount", field: "amount", type: "string", header: "Amount", width: 130 },
  { id: "currency", field: "currency", type: "string", header: "Ccy", width: 60 },
  { id: "score", field: "score", type: "number", header: "Score", width: 110 },
  { id: "flags", field: "flags", type: "string", header: "Flags", width: 120 },
  { id: "date", field: "date", type: "string", header: "Date", width: 100 },
  { id: "owner", field: "owner", type: "string", header: "Owner", width: 100 },
  { id: "age", field: "age", type: "number", header: "Age", width: 60 },
];

const hiddenColumns: readonly ColumnDef<SplitRow>[] = HIDDEN_IDS.map(
  (id, k): ColumnDef<SplitRow> => ({
    id,
    field: id,
    type: k % 2 === 0 ? "string" : "number",
    header: id.toUpperCase(),
    width: 90,
    hidden: true,
  }),
);

export const splitColumns: readonly ColumnDef<SplitRow>[] = [
  {
    id: "select",
    type: "custom",
    subtype: "select",
    header: "",
    width: 36,
    pinned: "start",
    valueGetter: (row) => row.id,
  },
  {
    id: "marker",
    type: "custom",
    subtype: "marker",
    header: "",
    width: 28,
    pinned: "start",
    valueGetter: (row) => row.status,
  },
  ...mainColumns,
  ...hiddenColumns,
  {
    id: "actions",
    type: "actions",
    header: "Actions",
    width: 90,
    pinned: "end",
    actions: [
      { id: "open", label: "Open", scope: "row", onClick: () => {} },
      { id: "match", label: "Match", scope: "row", onClick: () => {} },
    ],
  },
];

const moneyFormatters = new Map<string, Intl.NumberFormat>();
const formatMoney = (value: string, currency: string): string => {
  let formatter = moneyFormatters.get(currency);
  if (!formatter) {
    formatter = new Intl.NumberFormat("en", { style: "currency", currency });
    moneyFormatters.set(currency, formatter);
  }
  // Display only: the fixture's exact value stays the decimal string in the row.
  return formatter.format(Number(value));
};

const TONES: Record<SplitRow["status"], string> = {
  matched: "#1a7f37",
  review: "#9a6700",
  break: "#cf222e",
  pending: "#57606a",
};

const SelectCell = ({ ctx }: CellRendererProps<SplitRow>) => (
  <input type="checkbox" checked={ctx.isSelected} readOnly tabIndex={-1} aria-label="Select row" />
);

const MarkerCell = ({ row }: CellRendererProps<SplitRow>) => (
  <span
    aria-hidden="true"
    style={{
      display: "inline-block",
      width: 8,
      height: 8,
      borderRadius: 4,
      background: TONES[row.status],
    }}
  />
);

const StatusCell = ({ row }: CellRendererProps<SplitRow>) => (
  <span style={{ color: TONES[row.status], fontWeight: 600 }}>{row.status}</span>
);

const MoneyCell = ({ row }: CellRendererProps<SplitRow>) => (
  <span style={{ fontVariantNumeric: "tabular-nums", textAlign: "end", width: "100%" }}>
    {formatMoney(row.amount, row.currency)}
  </span>
);

const ScoreCell = ({ row }: CellRendererProps<SplitRow>) => (
  <span
    role="meter"
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={row.score}
    aria-label="Match score"
    style={{ display: "inline-block", width: "100%", height: 6, background: "#e5e7eb" }}
  >
    <span style={{ display: "block", width: `${row.score}%`, height: 6, background: "#2563eb" }} />
  </span>
);

const FlagsCell = ({ row }: CellRendererProps<SplitRow>) => (
  <span style={{ display: "inline-flex", gap: 4 }}>
    {row.flags === ""
      ? null
      : row.flags.split(",").map((flag) => (
          <span
            key={flag}
            style={{ padding: "0 4px", border: "1px solid #d0d7de", borderRadius: 3 }}
          >
            {flag}
          </span>
        ))}
  </span>
);

/** What `filterAndSort` asks for. The rows are made from their index: they come as they are. */
const ASKED = {
  sorting: { enabled: true, multi: false },
  filtering: { enabled: true, operators: ["eq"] as const },
};

const splitOverlays: readonly ReactColumnOverlay<SplitRow>[] = [
  { id: "select", renderCell: SelectCell },
  { id: "marker", renderCell: MarkerCell },
  { id: "status", renderCell: StatusCell },
  { id: "amount", renderCell: MoneyCell },
  { id: "score", renderCell: ScoreCell },
  { id: "flags", renderCell: FlagsCell },
];

export const createSplitAdapter = (salt: number): LatencyAdapter<SplitRow> =>
  createLatencyAdapter(
    createCallbackAdapter<SplitRow>({
      columns: splitColumns,
      capabilities: { pagination: "offset", totalCount: "exact", ...ASKED },
      getRows: async (query) => {
        const range =
          query.range.kind === "offset" ? query.range : { offset: 0, limit: query.range.limit };
        const end = Math.min(PERF_SPLIT_ROW_COUNT, range.offset + range.limit);
        const rows: SplitRow[] = [];
        for (let i = range.offset; i < end; i += 1) rows.push(makeSplitRow(i, salt));
        return ok({ kind: "flat", rows, totalCount: PERF_SPLIT_ROW_COUNT });
      },
    }),
    { seed: PERF_SPLIT_SEED, baseMs: 120, jitterMs: 40 },
  );

// ─── Grouped variant (`perf-finance-split-grouped`: 3 levels, one shared scheduler) ───────────────

/** Currency (5) x status (4) x owner (41): the three keys of a row repeat every 820 rows. */
const GROUP_PERIOD = 820;
const GROUPED_BY: readonly GroupClause<SplitRow>[] = [
  { field: "currency" },
  { field: "status" },
  { field: "owner" },
];
const rowsOfResidue = (residue: number): number =>
  Math.ceil((PERF_SPLIT_ROW_COUNT - residue) / GROUP_PERIOD);

export interface InFlight {
  now: number;
  max: number;
}

/** Server-side grouping computed from the index arithmetic: no request materialises 200k rows. */
export const createGroupedSplitAdapter = (
  salt: number,
  inFlight: InFlight,
): LatencyAdapter<SplitRow> => {
  const sample = Array.from({ length: GROUP_PERIOD }, (_, i) => makeSplitRow(i, salt));
  const page = (
    clauses: readonly GroupClause<SplitRow>[],
    path: readonly GroupScopePart<SplitRow>[],
    range: { offset: number; limit: number },
  ) => {
    const residues = sample.flatMap((row, i) =>
      path.every((part) => row[part.field as keyof SplitRow] === part.key) ? [i] : [],
    );
    const clause = clauses[path.length];
    const total = residues.reduce((sum, residue) => sum + rowsOfResidue(residue), 0);
    if (clause === undefined) {
      // All three keys fixed: exactly one residue.
      const rows: SplitRow[] = [];
      for (let i = range.offset; i < Math.min(total, range.offset + range.limit); i += 1) {
        rows.push(makeSplitRow(residues[0]! + i * GROUP_PERIOD, salt));
      }
      return ok({ kind: "flat" as const, rows, totalCount: total });
    }
    const byKey = new Map<string, number[]>();
    for (const residue of residues) {
      const key = String(sample[residue]![clause.field as keyof SplitRow]);
      byKey.set(key, [...(byKey.get(key) ?? []), residue]);
    }
    const keys = [...byKey.keys()].sort();
    const groups = keys.slice(range.offset, range.offset + range.limit).map((key) => {
      const own = byKey.get(key)!;
      const next = clauses[path.length + 1];
      const full = [...path, { field: clause.field, key }];
      return {
        kind: "group" as const,
        id: `group:${full.map((part) => `${String(part.field)}:string:${JSON.stringify(part.key)}`).join("|")}`,
        level: path.length,
        field: clause.field,
        key,
        path: full,
        rowCount: own.reduce((sum, residue) => sum + rowsOfResidue(residue), 0),
        ...(next === undefined
          ? {}
          : {
              childCount: new Set(own.map((i) => sample[i]![next.field as keyof SplitRow])).size,
            }),
        aggregations: { score: own.reduce((sum, i) => sum + sample[i]!.score, 0) },
      } satisfies GroupRow<SplitRow>;
    });
    return ok({
      kind: "grouped" as const,
      groups,
      groupCount: keys.length,
      totalCount: PERF_SPLIT_ROW_COUNT,
    });
  };
  const flat = createCallbackAdapter<SplitRow>({
    columns: splitColumns,
    capabilities: {
      pagination: "offset",
      totalCount: "exact",
      ...ASKED,
      grouping: { enabled: true, maxDepth: 3 },
      aggregations: { enabled: true, functions: ["sum"] },
    },
    getRows: async (query) =>
      page(
        query.groupBy ?? [],
        [],
        query.range.kind === "offset" ? query.range : { offset: 0, limit: query.range.limit },
      ),
  });
  const grouped: Adapter<SplitRow> = {
    capabilities: flat.capabilities,
    columns: flat.columns,
    getRows: (query, ctx) => flat.getRows(query, ctx),
    getGroupChildren: async ({ query, path, range }) => page(query.groupBy ?? [], path, range),
  };
  const slow = createLatencyAdapter(grouped, { seed: PERF_SPLIT_SEED, baseMs: 120, jitterMs: 40 });
  const track = async <T,>(request: () => Promise<T>): Promise<T> => {
    inFlight.now += 1;
    inFlight.max = Math.max(inFlight.max, inFlight.now);
    try {
      return await request();
    } finally {
      inFlight.now -= 1;
    }
  };
  // Counted outside the latency, so an in-flight request is one the browser would be waiting for.
  return new Proxy(slow, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (name !== "getRows" && name !== "getGroupChildren") return value;
      const call = value as (...args: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) => track(() => call.apply(target, args));
    },
  });
};

export interface PerfSplitHandle {
  api: GridApi<SplitRow>;
  adapter: LatencyAdapter<SplitRow>;
}

/** Scripted interactions for the T-PF-10 fetch-determinism session; each runs on both grids. */
export interface PerfSplitActions {
  /** Re-renders the parent `count` times (one synchronous commit each) with unchanged props. */
  rerender(count: number): void;
  /**
   * Re-renders the parent `count` times, handing each grid a fresh `columns` array (fresh
   * renderer components), fresh `announcer` and `getTestId` callbacks every time.
   */
  churn(count: number): void;
  /** `densityOf(api).setDensity`, cycling through `rowHeights`. */
  density(count: number, rowHeights: readonly number[]): void;
  /** `count` column operations, cycling resize, reorder, pin and hide/show. */
  columnOps(count: number): void;
  /** `count` explicit row selection toggles through `Sel.toggleRow` + `api.setSelection`. */
  selection(count: number): void;
  /** `setLocale` through `locales`. */
  locale(locales: readonly string[]): void;
  /** One `setFilter` and one `setSort` in the same synchronous turn on each grid. */
  filterAndSort(): void;
}

declare global {
  interface Window {
    __bmeshPerfSplit?: {
      left: PerfSplitHandle;
      right: PerfSplitHandle;
      actions: PerfSplitActions;
      /** Grouped variant: requests in flight across both grids. */
      inFlight: InFlight;
    };
  }
}

const SplitGrid = ({
  adapter,
  label,
  onApi,
  churn,
  requestScheduler,
}: {
  adapter: LatencyAdapter<SplitRow>;
  label: string;
  onApi: (api: GridApi<SplitRow>) => void;
  /** 0 = stable identities (the default workload); > 0 = fresh identities on every render. */
  churn: number;
  /** Grouped variant: the scheduler both grids share. */
  requestScheduler: RequestScheduler | undefined;
}) => {
  // Fresh identities on every render once churn is on (T-FD-01/02 as a browser session).
  const columns =
    churn > 0
      ? splitOverlays.map((overlay) => {
          const Render = overlay.renderCell;
          return Render === undefined
            ? { ...overlay }
            : {
                ...overlay,
                renderCell: (props: CellRendererProps<SplitRow>) => <Render {...props} />,
              };
        })
      : splitOverlays;
  const api = useGridApi<SplitRow>({
    adapter,
    getRowId: getSplitRowId,
    columns,
    rowHeight: PERF_SPLIT_ROW_HEIGHT,
    maxRowsPerRequest: PERF_SPLIT_BLOCK_SIZE,
    prefetchRows: 30,
    ...(requestScheduler
      ? {
          requestScheduler,
          initialState: {
            version: 3 as const,
            columns: { order: [], widths: {}, hidden: [...HIDDEN_IDS], pinned: {} },
            sort: [],
            groupBy: GROUPED_BY,
            expandedGroups: [],
            expandedDetail: [],
            selection: Sel.serialize(Sel.empty({}, [])),
          },
        }
      : {}),
    ...(churn > 0 ? { announcer: (_message: string) => {}, getTestId: () => undefined } : {}),
  });
  exposeDiagnostics(label === "Left grid" ? "left" : "right", api);
  useEffect(() => {
    onApi(api);
  }, [api, onApi]);
  return (
    <section aria-label={label} data-perf-grid={label} style={{ flex: 1, minWidth: 0 }}>
      <GridFrame>
        <BMesh api={api} aria-label={label} />
      </GridFrame>
    </section>
  );
};

const COLUMN_OPS = ["resize", "reorder", "pin", "hide"] as const;
const REORDERABLE = ["ref", "account", "counterparty", "side", "status", "amount"] as const;
const FILTER_SORT_FIELD = "status";

const makeActions = (
  getApis: () => readonly GridApi<SplitRow>[],
  bump: (kind: "tick" | "churn") => void,
): PerfSplitActions => ({
  rerender(count) {
    for (let i = 0; i < count; i += 1) flushSync(() => bump("tick"));
  },
  churn(count) {
    for (let i = 0; i < count; i += 1) flushSync(() => bump("churn"));
  },
  density(count, rowHeights) {
    for (let i = 0; i < count; i += 1) {
      const rowHeight = rowHeights[i % rowHeights.length]!;
      for (const api of getApis()) densityOf(api).setDensity({ rowHeight });
    }
  },
  columnOps(count) {
    for (let i = 0; i < count; i += 1) {
      const op = COLUMN_OPS[i % COLUMN_OPS.length]!;
      const round = Math.floor(i / COLUMN_OPS.length);
      for (const api of getApis()) {
        if (op === "resize") api.setColumnWidth("counterparty", 140 + (round % 2) * 20);
        else if (op === "reorder") {
          const order = [...REORDERABLE];
          if (round % 2 === 0) order.reverse();
          api.setColumnOrder(order);
        } else if (op === "pin") api.setColumnPinning("owner", round % 2 === 0 ? "start" : null);
        else api.setColumnVisibility("age", round % 2 === 1);
      }
    }
  },
  selection(count) {
    for (const api of getApis()) {
      const rowIds = api
        .getSnapshot()
        .rows.filter((row) => row.kind === "data")
        .map((row) => row.rowId);
      for (let i = 0; i < count; i += 1) {
        const picked = rowIds.slice(0, 1 + (i % 5));
        api.setSelection(Sel.fromIds(i % 2 === 0 ? picked : []));
      }
    }
  },
  locale(locales) {
    for (const locale of locales) for (const api of getApis()) api.setLocale(locale);
  },
  filterAndSort() {
    for (const api of getApis()) {
      api.setFilter({
        kind: "predicate",
        predicate: { field: FILTER_SORT_FIELD, op: "eq", value: "matched" },
      });
      api.setSort([{ field: "score", direction: "desc" }]);
    }
  },
});

export const PerfFinanceSplitExample = ({ grouped = false }: { grouped?: boolean }) => {
  const [inFlight] = useState<InFlight>(() => ({ now: 0, max: 0 }));
  const [requestScheduler] = useState(() =>
    grouped ? createRequestScheduler({ maxConcurrent: 5 }) : undefined,
  );
  const makeAdapter = (salt: number) =>
    grouped ? createGroupedSplitAdapter(salt, inFlight) : createSplitAdapter(salt);
  const [left] = useState(() => makeAdapter(0));
  const [right] = useState(() => makeAdapter(1));
  const [apis] = useState<{ left?: GridApi<SplitRow>; right?: GridApi<SplitRow> }>({});
  const [, setTick] = useState(0);
  const [churn, setChurn] = useState(0);
  const [actions] = useState(() =>
    makeActions(
      () => [apis.left, apis.right].filter((api): api is GridApi<SplitRow> => api !== undefined),
      (kind) => (kind === "tick" ? setTick((n) => n + 1) : setChurn((n) => n + 1)),
    ),
  );

  const publish = (): void => {
    if (apis.left && apis.right) {
      window.__bmeshPerfSplit = {
        left: { api: apis.left, adapter: left },
        right: { api: apis.right, adapter: right },
        actions,
        inFlight,
      };
    }
  };
  const [onLeftApi] = useState(() => (api: GridApi<SplitRow>) => {
    apis.left = api;
    publish();
  });
  const [onRightApi] = useState(() => (api: GridApi<SplitRow>) => {
    apis.right = api;
    publish();
  });

  return (
    <ExampleShell title="bmesh — perf finance split">
      <div
        style={{
          display: "flex",
          gap: 8,
        }}
      >
        <SplitGrid
          adapter={left}
          label="Left grid"
          onApi={onLeftApi}
          churn={churn}
          requestScheduler={requestScheduler}
        />
        <SplitGrid
          adapter={right}
          label="Right grid"
          onApi={onRightApi}
          churn={churn}
          requestScheduler={requestScheduler}
        />
      </div>
    </ExampleShell>
  );
};

/** `perf-finance-split-grouped` (master plan 10.1): the same two grids grouped at three levels. */
export const PerfFinanceSplitGroupedExample = () => <PerfFinanceSplitExample grouped />;

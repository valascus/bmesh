import { useEffect, useMemo, useRef, useState } from "react";
import {
  BGridBulkToolbar,
  BGridColumnFilterControl,
  BGridColumnHeaderControls,
  BGridConfirmDialog,
  BGridContextMenu,
  BGridSelectAllBanner,
  DefaultFilterChipBar,
} from "@bgrid/base-ui";
import {
  InMemoryAdapter,
  type BulkAction,
  type ColumnDef,
  type GridApi,
  type RowAction,
} from "@bgrid/core";
import type { Query } from "@bgrid/core";
import {
  BGrid,
  BGridToolbar,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
  useConfirmDialogState,
  useContextMenuState,
  useGridApi,
  useSelectionBanner,
  useUrlState,
} from "@bgrid/react";
import "@bgrid/react/styles.css";
import "@bgrid/themes/tokens.css";
import "@bgrid/themes/light.css";
import "@bgrid/themes/dark.css";
import "@bgrid/themes/density-compact.css";
import "@bgrid/themes/density-comfortable.css";
import "@bgrid/themes/print.css";
import "@bgrid/themes/conditional.css";

interface Row {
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

const rowCount = 100_000;

const getRowId = (row: Row): string => row.id;

const initialRows: Row[] = Array.from({ length: rowCount }, (_, index) => ({
  id: String(index),
  account: `Account ${index.toString().padStart(6, "0")}`,
  amount: index + 0.5,
  status: index % 17 === 0 ? "hold" : index % 7 === 0 ? "review" : "ok",
  region: index % 3 === 0 ? "amer" : index % 3 === 1 ? "emea" : "apac",
  owner: `Owner ${index % 97}`,
  score: (index * 13) % 100,
  segment: index % 5 === 0 ? "enterprise" : index % 2 === 0 ? "midmarket" : "smb",
  updatedAt: `2026-05-${String((index % 28) + 1).padStart(2, "0")}`,
}));

const totalAmount = ((rowCount - 1) * rowCount) / 2 + rowCount * 0.5;
const pinnedTopRows: readonly Row[] = [
  {
    id: "summary-top",
    account: "Static summary row",
    amount: totalAmount,
    status: "ok",
    region: "amer",
    owner: "Operations",
    score: 100,
    segment: "enterprise",
    updatedAt: "2026-05-20",
  },
];
const pinnedBottomRows: readonly Row[] = [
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

const rowActions: RowAction<Row>[] = [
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

const bulkActions: BulkAction<Row>[] = [
  {
    id: "writeOff",
    label: "Write off",
    scope: "bulk",
    tone: "warning",
    onClick: (selection, ctx) => {
      // Explicit selections iterate rowIds; an all-matching selection would hand
      // `selection.scope.filter` to a server bulk endpoint instead.
      if (selection.kind === "explicit") {
        // eslint-disable-next-line no-console
        console.info(`Writing off ${selection.rowIds.size} rows`);
      }
      ctx.refresh();
    },
  },
];

const columns: ColumnDef<Row>[] = [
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
  {
    id: "actions",
    type: "actions",
    header: "Actions",
    width: 200,
    pinned: "end",
    actions: rowActions,
  },
];

const columnOverlays = [
  {
    id: "amount",
    cellClassRules: {
      "bgrid-cell-tone-danger": (value: unknown) => typeof value === "number" && value < 0,
    },
    cellStyle: (value: unknown) =>
      typeof value === "number" && value > 100_000 ? { fontWeight: 700 } : {},
  },
  {
    id: "score",
    cellClassRules: {
      "bgrid-cell-tone-warning": (value: unknown) => typeof value === "number" && value < 20,
    },
  },
] as const;

const detailSlots = {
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
          color: "var(--bgrid-color-text, #1d2433)",
          background: "var(--bgrid-color-surface-muted, #f6f8fb)",
          borderBlockStart: "1px solid var(--bgrid-color-border, #d8dee8)",
          borderBlockEnd: "1px solid var(--bgrid-color-border, #d8dee8)",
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

const replaceRow = (rows: readonly Row[], rowId: string, fieldUpdates: Partial<Row>): Row[] => {
  const next = rows.slice();
  const index = next.findIndex((row) => row.id === rowId);
  if (index === -1) throw new Error(`patchRow: row ${rowId} not found`);
  const current = next[index];
  if (!current) throw new Error(`patchRow: row ${rowId} not found`);
  next[index] = { ...current, ...fieldUpdates };
  return next;
};

declare global {
  interface Window {
    gridApi?: GridApi<Row>;
    adapter?: InMemoryAdapter<Row>;
    queryLog?: Query<Row>[];
    patchRow?: (rowId: string, fieldUpdates: Partial<Row>) => void;
  }
}

export const BasicExample = () => {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [density, setDensity] = useState<"normal" | "compact" | "comfortable">("normal");
  const [direction, setDirection] = useState<"ltr" | "rtl">("ltr");
  const [adapter] = useState(
    () =>
      new InMemoryAdapter<Row>({
        rows: initialRows,
        columns,
        getRowId,
      }),
  );
  const rowsRef = useRef<readonly Row[]>(initialRows);
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    detailRows: true,
    pinnedTop: pinnedTopRows,
    pinnedBottom: pinnedBottomRows,
    rowClassRules: {
      "bgrid-row-tone-danger": (row: Row) => row.status === "hold",
    },
  });

  // Persist the grid view (sort/filter/columns/grouping) to the URL hash so the
  // example is shareable and survives reloads. `namespace: "demo"` is the hash key.
  useUrlState(api, { namespace: "demo" });

  const { menu, close } = useContextMenuState(api);
  // Pass `api` so the dialog auto-dismisses (and warns) if the target row is deleted while open.
  const confirm = useConfirmDialogState(api);
  const selectionBanner = useSelectionBanner(api);
  const [liveMessage, setLiveMessage] = useState("");
  const [ticking, setTicking] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  const resolveRowActions = useMemo(() => () => rowActions, []);

  useEffect(() => {
    api.setAggregations([{ function: "sum", field: "amount", as: "amount" }]);
  }, [api]);

  useEffect(() => {
    api.setColumnOverlays(columnOverlays as never);
  }, [api]);

  // Surface the core backpressure signal as a transient "Catching up…" indicator.
  useEffect(() => {
    const unsubscribe = api.events.liveBackpressure.subscribe(() => {
      setCatchingUp(true);
      window.setTimeout(() => setCatchingUp(false), 800);
    });
    return unsubscribe;
  }, [api]);

  // The ticker mutates a handful of visible rows' amounts on an interval and re-publishes via
  // the adapter's `setData`, which emits cell-update patches → direction-aware cell flashes.
  useEffect(() => {
    if (!ticking) return;
    const interval = window.setInterval(() => {
      const visibleIds = api.getSnapshot().rowIdByIndex.slice(0, 12);
      let next = rowsRef.current;
      for (const rowId of visibleIds) {
        const current = next.find((row) => row.id === rowId);
        if (!current) continue;
        const delta = Math.round((Math.random() - 0.5) * 200) / 100;
        next = replaceRow(next, current.id, {
          amount: Math.round((current.amount + delta) * 100) / 100,
        });
      }
      rowsRef.current = next;
      adapter.setData(next);
    }, 250);
    return () => window.clearInterval(interval);
  }, [ticking, api, adapter]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.gridApi = api;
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
    };
  }, [api, adapter]);

  return (
    <div
      className="examples-shell"
      data-bgrid-theme={theme}
      data-bgrid-density={density === "normal" ? undefined : density}
      dir={direction}
      style={{
        height: "100vh",
        display: "grid",
        gridTemplateRows: "auto auto auto minmax(0, 1fr)",
      }}
    >
      <div
        className="examples-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "8px 12px",
          borderBlockEnd: "1px solid var(--bgrid-color-border, #d8dee8)",
          background: "var(--bgrid-color-surface, #fff)",
          color: "var(--bgrid-color-text, #1d2433)",
        }}
      >
        <h1>bgrid examples</h1>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Theme
          <select
            value={theme}
            onChange={(event) => setTheme(event.currentTarget.value as "light" | "dark")}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Density
          <select
            value={density}
            onChange={(event) =>
              setDensity(event.currentTarget.value as "normal" | "compact" | "comfortable")
            }
          >
            <option value="normal">Normal</option>
            <option value="compact">Compact</option>
            <option value="comfortable">Comfortable</option>
          </select>
        </label>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          Direction
          <select
            value={direction}
            onChange={(event) => setDirection(event.currentTarget.value as "ltr" | "rtl")}
          >
            <option value="ltr">LTR</option>
            <option value="rtl">RTL</option>
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            const visibleIds = api.getSnapshot().rowIdByIndex;
            const rowId = visibleIds[Math.floor(Math.random() * visibleIds.length)];
            if (rowId === undefined) return;
            const current = rowsRef.current.find((row) => row.id === rowId);
            if (!current) return;
            const next = replaceRow(rowsRef.current, current.id, {
              amount: Math.round((current.amount + 1) * 100) / 100,
            });
            rowsRef.current = next;
            adapter.setData(next);
          }}
        >
          Patch random cell
        </button>
        <button type="button" onClick={() => setTicking((value) => !value)}>
          {ticking ? "Stop ticker" : "Start ticker"}
        </button>
        <span aria-live="polite" data-testid="catching-up">
          {catchingUp ? "Catching up…" : ""}
        </span>
      </div>
      <BGridToolbar
        api={api}
        bulkActions={bulkActions}
        onAnnounce={setLiveMessage}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
        renderEnd={(context) => <BGridBulkToolbar context={context} />}
      />
      <BGridSelectAllBanner context={selectionBanner} />
      <BGrid
        {...detailSlots}
        api={api}
        requestConfirm={confirm.request}
        renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
          <BGridColumnHeaderControls context={context} />
        )}
        renderColumnFilterControl={(context: ColumnFilterSlotContext<Row>) => (
          <BGridColumnFilterControl context={context} />
        )}
      />
      {menu ? (
        <BGridContextMenu
          api={api}
          menu={menu}
          close={close}
          resolveRowActions={resolveRowActions}
          requestConfirm={confirm.request}
        />
      ) : null}
      <BGridConfirmDialog state={confirm} />
      <div
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          margin: -1,
          padding: 0,
          overflow: "hidden",
          clip: "rect(0 0 0 0)",
          whiteSpace: "nowrap",
          border: 0,
        }}
      >
        {liveMessage}
      </div>
    </div>
  );
};

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import {
  BMeshBulkToolbar,
  BMeshColumnChooser,
  BMeshColumnHeaderControls,
  BMeshExportMenu,
  BMeshToolbarCustomise,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
} from "@bmesh/base-ui";
import {
  densityOf,
  materialiseSelection,
  querySurface,
  type BulkAction,
  type GridApi,
  type GridState,
  type Selection,
} from "@bmesh/core";
import {
  BMesh,
  BMeshToolbar,
  selectionColumn,
  useGridApi,
  useGridSelector,
  useToolbarModel,
  type ColumnHeaderSlotContext,
} from "@bmesh/react";
import {
  MatchBarLegend,
  msUntilNextMidnight,
  SignOffLegend,
  todayIso,
  type FinanceClock,
} from "@bmesh/finance";
import "../styles";
import "@bmesh/themes/finance.css";
import "./close-summary.css";
import { ExampleShell, GridFrame, visuallyHiddenLiveStyle } from "../example-shell";
import {
  closeColumns,
  closeOverlays,
  HIDDEN_COLUMNS,
  PERIOD,
  STATUS,
  STATUS_VALUES,
} from "./columns";
import type { CloseStatus, Account } from "./fixture";
import { getRowId, makeCloseServer, type CloseLog } from "./server";

/** The business time zone of the close: "today" is the day there, wherever the browser is. */
const clock: FinanceClock = { now: () => Date.now(), timeZone: "Europe/London" };

/** The most accounts one Close takes. */
const CLOSE_LIMIT = 10_000;

/** What the grid starts with, and what "Reset columns" goes back to. */
const firstColumns = { hidden: HIDDEN_COLUMNS };
const initialState = {
  columns: { order: [], widths: {}, pinned: {}, ...firstColumns },
} as unknown as GridState<Account>;

/** "Today", which moves on at the next midnight of the business time zone (E-136). */
const useToday = (): string => {
  const [today, setToday] = useState(() => todayIso(clock));
  // The grid declares `usesClock` but has no timer for it, so the page keeps one.
  useEffect(() => {
    const timer = setTimeout(() => setToday(todayIso(clock)), msUntilNextMidnight(clock));
    return () => clearTimeout(timer);
  }, [today]);
  return today;
};

const statusFilterOf = (api: GridApi<Account>) => api.getState().columnFilters?.["status"];

/** The Status chip: ticks write the column filter of the status column. */
const StatusChip = ({
  api,
  container,
}: {
  api: GridApi<Account>;
  container: HTMLElement | null;
}) => {
  const model = useGridSelector(api, () => statusFilterOf(api));
  const chosen = model?.op === "in" ? (model.values as readonly CloseStatus[]) : [];
  const toggle = (status: CloseStatus, isOn: boolean): void => {
    const values = STATUS_VALUES.filter((value) =>
      value === status ? isOn : chosen.includes(value),
    );
    api.setColumnFilter("status", values.length === 0 ? null : { op: "in", values });
  };
  return (
    <Popover.Root modal="trap-focus">
      <Popover.Trigger data-close-chip="">
        {chosen.length === 0 ? "Status" : `Status: ${chosen.length}`}
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner side="bottom" align="start" sideOffset={4}>
          <Popover.Popup data-bmesh-toolbar-popover="">
            <Popover.Title>Status</Popover.Title>
            {STATUS_VALUES.map((status) => (
              <label key={status}>
                <input
                  type="checkbox"
                  checked={chosen.includes(status)}
                  onChange={(event) => toggle(status, event.currentTarget.checked)}
                />{" "}
                {STATUS[status].label}
              </label>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** The toolbar of the page: parts over one model, with no "+" and no Filters chip (R-PRO-44). */
const Toolbar = ({
  api,
  container,
}: {
  api: GridApi<Account>;
  container: HTMLElement | null;
}) => {
  const model = useToolbarModel(api);
  return (
    <div className="close-toolbar">
      <StatusChip api={api} container={container} />
      {model.filters.isActive ? (
        // The part that has this button is the Filters chip, which this page does not show.
        <button type="button" onClick={model.filters.clearAll}>
          Clear filters
        </button>
      ) : null}
      <BMeshToolbarGroups api={api} model={model} />
      <span className="close-spacer" />
      <BMeshToolbarSearch api={api} model={model} />
      <BMeshToolbarCustomise api={api} model={model} />
      <BMeshColumnChooser api={api} defaults={firstColumns} />
      <BMeshExportMenu api={api} fileName="close-summary" />
    </div>
  );
};

/** What narrows the rows, in words, above the grid (the prototype had no such line). */
const ActiveFilters = ({ api }: { api: GridApi<Account> }) => {
  const model = useToolbarModel(api);
  const { items, isActive } = model.filters;
  if (!isActive) return null;
  const search = model.search.text.trim();
  return (
    <section className="close-active" aria-label="Active filters">
      <ul>
        {items.map(({ id, label, clear }) => (
          <li key={id}>
            {label}{" "}
            <button type="button" aria-label={`Remove filter: ${label}`} onClick={() => clear()}>
              ×
            </button>
          </li>
        ))}
        {search === "" ? null : (
          <li>
            Search “{search}”{" "}
            <button type="button" aria-label="Remove search" onClick={() => model.search.set("")}>
              ×
            </button>
          </li>
        )}
      </ul>
    </section>
  );
};

/**
 * Whether every selected account is approved, which is what Close needs. A selection can name
 * rows that are not loaded, so they are read; until the answer is there it is "no".
 */
const useReadyToClose = (api: GridApi<Account>): boolean => {
  const selection = useGridSelector(api, (state) => state.selection);
  const [checked, setChecked] = useState<{
    selection: Selection<Account>;
    ready: boolean;
  }>();
  useEffect(() => {
    const abort = new AbortController();
    void materialiseSelection(api, { limit: CLOSE_LIMIT, signal: abort.signal }).then((result) => {
      if (abort.signal.aborted || result.status !== "ready") return;
      const ready = result.rows.length > 0 && result.rows.every((row) => row.status === "approved");
      setChecked({ selection, ready });
    });
    return () => abort.abort();
  }, [api, selection]);
  return checked?.selection === selection && checked.ready;
};

const controls = (context: ColumnHeaderSlotContext<Account>) => (
  <BMeshColumnHeaderControls context={context} />
);

const plural = (count: number): string =>
  `${count.toLocaleString("en-GB")} ${count === 1 ? "account" : "accounts"}`;

/**
 * The Close summary of the prototype: an account per row, with how far its items are matched,
 * where its sign-off stands and when it is due. Approved ones can be closed together.
 */
export const CloseSummaryExample = () => {
  const [server] = useState(() => makeCloseServer(closeColumns(clock)));
  const today = useToday();
  const overlays = useMemo(
    () => [selectionColumn<Account>(), ...closeOverlays(today, clock)],
    [today],
  );
  const page = useRef<HTMLDivElement>(null);
  /**
   * Menus render in here, so that they have the theme of the page. It is made before the first render: an
   * element that came with a `ref` would render the whole page again before its first rows.
   */
  const [container] = useState(() => document.createElement("div"));
  const popups = useRef<HTMLDivElement>(null);
  // Once: to append it again would take the focus out of an open menu.
  useLayoutEffect(() => popups.current?.append(container), [container]);
  const [message, setMessage] = useState("");
  const api = useGridApi<Account>({
    adapter: server.adapter,
    getRowId,
    columns: overlays,
    initialState,
    clock,
    querySurface: querySurface(),
    // A click does not select, as in the prototype: the checkboxes and Space do.
    interaction: { rowClick: "none", rowName: (row: Account) => row.name },
    portalContainer: container,
  });
  const ready = useReadyToClose(api);

  // Until a look is set the theme stripes the rows while "Banded rows" says it does not.
  useLayoutEffect(() => {
    densityOf(api).setLook({ banded: false, lines: "horizontal" });
  }, [api]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const page = window as unknown as { gridApi?: unknown; closeLog?: CloseLog };
    page.gridApi = api;
    page.closeLog = server.log;
    return () => {
      delete page.gridApi;
      delete page.closeLog;
    };
  }, [api, server]);

  const bulkActions: readonly BulkAction<Account>[] = [
    {
      id: "close",
      label: "Close",
      scope: "bulk",
      disabled: () => !ready,
      onClick: async () => {
        setMessage("");
        const chosen = await materialiseSelection(api, { limit: CLOSE_LIMIT });
        if (chosen.status !== "ready") {
          setMessage("The selection could not be read. Nothing was closed.");
          return;
        }
        await server.close(chosen.rows.map(getRowId));
        api.clearSelection();
        // The bar goes with the selection, and the focus must not go with it. A filter may have
        // taken the row away: then the grid's tab stop has it.
        const first = chosen.rows[0];
        if (first !== undefined && !api.focusCell(getRowId(first), "name").ok) {
          page.current?.querySelector<HTMLElement>('[role="grid"] [tabindex="0"]')?.focus();
        }
        setMessage(`${plural(chosen.rows.length)} closed for ${PERIOD}`);
      },
    },
  ];

  return (
    <ExampleShell title="bmesh — close">
      <div ref={page} className="close-page">
        <div className="close-legends">
          <MatchBarLegend />
          <span className="close-legend-separator" aria-hidden="true" />
          <SignOffLegend />
        </div>
        <ActiveFilters api={api} />
        <GridFrame>
          <BMesh
            api={api}
            aria-label="Accounts"
            toolbar={
              <BMeshToolbar
                api={api}
                bulkActions={bulkActions}
                renderStart={() => <Toolbar api={api} container={container} />}
                renderEnd={(context) =>
                  context.selection.count === 0 && !context.selection.isAllMatching ? null : (
                    <div className="close-bulk">
                      <BMeshBulkToolbar context={context} />
                      <span>
                        {ready
                          ? `Ready to close for ${PERIOD}`
                          : "Only approved accounts can be closed"}
                      </span>
                    </div>
                  )
                }
              />
            }
            footer="count"
            renderColumnHeaderControls={controls}
          />
        </GridFrame>
        <p role="status" style={message === "" ? visuallyHiddenLiveStyle : undefined}>
          {message}
        </p>
        <div ref={popups} style={{ display: "contents" }} />
      </div>
    </ExampleShell>
  );
};

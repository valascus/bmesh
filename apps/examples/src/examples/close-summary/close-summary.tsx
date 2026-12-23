import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BMeshBulkToolbar,
  BMeshColumnChooser,
  BMeshColumnHeaderControls,
  BMeshExportMenu,
  BMeshToolbarClearFilters,
  BMeshToolbarColumnFilter,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
} from "@bmesh/base-ui";
import {
  materialiseSelection,
  querySurface,
  type BulkAction,
  type GridApi,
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
import { MatchBarLegend, SignOffLegend, type FinanceClock } from "@bmesh/finance";
import "../styles";
import "@bmesh/themes/finance.css";
import "./close-summary.css";
import { ExampleShell, GridFrame, visuallyHiddenLiveStyle } from "../example-shell";
import { Customise } from "../items-workbench/customise";
import { DENSITIES, useLook } from "../items-workbench/look";
import { PageSwitch } from "../items-workbench/page-switch";
import { closeColumns, closeOverlays, PERIOD, STATUS, STATUS_VALUES } from "./columns";
import type { Account } from "./fixture";
import { getRowId, makeCloseServer, type CloseLog } from "./server";

/** The business time zone of the close: "today" is the day there, wherever the browser is. */
const clock: FinanceClock = { now: () => Date.now(), timeZone: "Europe/London" };

/** The most accounts one Close takes. */
const CLOSE_LIMIT = 10_000;
const NOT_APPROVED = "Only approved accounts can be closed";

/** What the Status chip can tick. */
const STATUS_OPTIONS = STATUS_VALUES.map((value) => ({ value, label: STATUS[value].label }));

/** The toolbar of the page: parts over one model, with no "+" and no Filters chip (R-PRO-44). */
const Toolbar = ({ api }: { api: GridApi<Account> }) => {
  const model = useToolbarModel(api);
  return (
    <div className="close-toolbar">
      <BMeshToolbarColumnFilter api={api} columnId="status" values={STATUS_OPTIONS} />
      <BMeshToolbarClearFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
      <span className="close-spacer" />
      <BMeshToolbarSearch api={api} model={model} />
      <Customise api={api} />
      <BMeshColumnChooser api={api} />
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
  const [overlays] = useState(() => [selectionColumn<Account>(), ...closeOverlays(clock)]);
  const { density, banded, lines } = useLook();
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
    clock,
    density: DENSITIES[density],
    look: { banded, lines },
    querySurface: querySurface(),
    // A click does not select, as in the prototype: the checkboxes and Space do.
    interaction: { rowClick: "none", rowName: (row: Account) => row.name },
    portalContainer: container,
  });
  const ready = useReadyToClose(api);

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
      disabled: () => !ready && { disabled: true, reason: NOT_APPROVED },
      onClick: async () => {
        setMessage("");
        const chosen = await materialiseSelection(api, { limit: CLOSE_LIMIT });
        if (chosen.status !== "ready") {
          setMessage("The selection could not be read. Nothing was closed.");
          return;
        }
        await server.close(chosen.rows.map(getRowId));
        api.clearSelection();
        setMessage(`${plural(chosen.rows.length)} closed for ${PERIOD}`);
      },
    },
  ];

  return (
    <ExampleShell title="bmesh — close">
      <div className="close-page">
        <PageSwitch current="close-summary" />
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
                renderStart={() => <Toolbar api={api} />}
                renderEnd={(context) =>
                  context.selection.count === 0 && !context.selection.isAllMatching ? null : (
                    <div className="close-bulk">
                      <BMeshBulkToolbar context={context} />
                      <span>{ready ? `Ready to close for ${PERIOD}` : NOT_APPROVED}</span>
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

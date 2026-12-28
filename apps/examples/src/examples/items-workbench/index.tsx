import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRequestScheduler, type RequestScheduler } from "@bmesh/adapter-kit";
import {
  blockExport,
  childRows,
  deferredLive,
  diffViewState,
  interactionOf,
  keepOnTop,
  materialiseSelection,
  querySurface,
  Sel,
  totals,
  trackOpenRow,
  unionSelections,
  viewState,
  type CopyCellsResult,
  type GridApi,
  type RowAction,
  type ViewState,
} from "@bmesh/core";
import { createEditChannel } from "@bmesh/editing";
import { linkColumns, linkScrollX } from "@bmesh/multi-grid";
import {
  cellCopy,
  unlessRowLocked,
  useGridApi,
  useGridSelector,
  usePersistedViewState,
  useViewState,
} from "@bmesh/react";
import "../styles";
import "@bmesh/themes/finance.css";
import "./items-workbench.css";
import { BulkBar } from "./bulk-bar";
import { DEFAULTS, overlaysOf } from "./columns";
import { getItemId, PANES, type Item, type PaneKind } from "./data";
import { createDrafts, useEditing, type Editing } from "./editing";
import { DEFAULT_LOOK, DENSITIES, setLook, useLook } from "./look";
import {
  DEFAULT_VIEW,
  fromShareString,
  LAYOUTS,
  pageStorage,
  panesOf,
  readBook,
  toShareString,
  writeBook,
  type Layout,
  type PageView,
  type Shell,
  type ViewBook,
} from "./page-view";
import { PageSwitch } from "./page-switch";
import { Pane } from "./pane";
import { combine, useSelectionSummary } from "./selection-summary";
import { createItemsServer, type ActTarget, type ItemsServer, type ServerMode } from "./server";
import { SidePanel } from "./side-panel";
import { ShareMenu, ViewsMenu } from "./views-menu";

const NAMES = { standard: "Items", bank: "Bank items", ledger: "Ledger items" } as const;
const LAYOUT_NAMES = { standard: "Standard", split: "Split", stack: "Stack" } as const;
/** A list is marked as out of date after 90 seconds, looked at every 15, as in the prototype. */
const STALE_AFTER_MS = 90_000;
const OPEN_ITEM_GONE = "The open item is not in the list any more";
const STALE_CHECK_MS = 15_000;

const COPY_SAYS: Record<CopyCellsResult["outcome"], (result: CopyCellsResult) => string> = {
  copied: ({ cells }) =>
    `Copied ${cells.toLocaleString("en-GB")} ${cells === 1 ? "cell" : "cells"}`,
  blocked: () => "Copy was blocked by the browser",
  refused: () => "Copy up to 5,000 rows at a time",
  empty: () => "Select a cell first",
  failed: () => "Nothing was copied: the rows could not be read",
  aborted: () => "",
};

const interaction = {
  rowClick: "open" as const,
  rowName: (item: Item) => item.reference || "item without a reference",
  isRowLocked: (item: Item) => item.locked,
};

/** One list of the page: every option of the grid that the page needs. */
const useItemsGrid = ({
  pane,
  server,
  enabled,
  requestScheduler,
  actions,
  notify,
  initial,
  portalContainer,
}: {
  pane: PaneKind;
  server: ItemsServer;
  enabled: boolean;
  requestScheduler: RequestScheduler;
  actions: readonly RowAction<Item>[];
  notify: (message: string) => void;
  initial: ViewState | undefined;
  portalContainer: HTMLElement;
}): { readonly api: GridApi<Item>; readonly editing: Editing } => {
  const { density, banded, lines } = useLook();
  const [{ channel, adapter, drafts }] = useState(() => {
    const own = createEditChannel<Item>();
    return {
      channel: own,
      adapter: own.connect(server.adapters[pane]),
      drafts: createDrafts(pane),
    };
  });
  const [options] = useState(() => ({
    columns: overlaysOf(actions),
    querySurface: querySurface<Item>(),
    viewState: viewState({ initial, defaults: DEFAULTS }),
    live: deferredLive(),
    totals: totals({ columns: ["amount"], by: "currency" }),
    childRows: childRows(),
    openRow: trackOpenRow(),
    keepOnTop: keepOnTop(),
    exporter: blockExport(),
    copier: cellCopy({
      onCopy: (result) => {
        const said = COPY_SAYS[result.outcome](result);
        if (said !== "") notify(said);
      },
    }),
  }));
  const api = useGridApi<Item>({
    ...options,
    adapter,
    getRowId: getItemId,
    // How amounts and dates are typed and pasted: 03/12/2026 is in December.
    locale: "en-GB",
    requestScheduler,
    interaction,
    selectionPolicy: Sel.policies.itemsPage,
    density: DENSITIES[density],
    look: { banded, lines },
    portalContainer,
    enabled,
  });
  return { api, editing: useEditing(api, channel, drafts, server) };
};

interface Workbench {
  readonly server: ItemsServer;
  readonly apis: Readonly<Record<PaneKind, GridApi<Item>>>;
}
declare global {
  interface Window {
    /** For the specs: what the server was asked, and the grids. */
    itemsWorkbench?: Workbench;
  }
}

/**
 * The bulk bar over the selections of the lists on screen. A component of its own: a tick renders this
 * bar, and not the page.
 */
const Selected = ({
  apis,
  panes,
  opened,
  server,
  notify,
}: {
  apis: Workbench["apis"];
  panes: readonly PaneKind[];
  opened: ReadonlySet<PaneKind>;
  server: ItemsServer;
  notify: (message: string) => void;
}) => {
  const selections = {
    standard: useSelectionSummary(apis.standard),
    bank: useSelectionSummary(apis.bank),
    ledger: useSelectionSummary(apis.ledger),
  };
  const selection = combine(panes.map((pane) => selections[pane]));
  const [pending, setPending] = useState<"match" | "unmatch">();
  const clearSelection = (): void => {
    for (const pane of PANES) apis[pane].clearSelection();
  };
  /** The selected items of the lists on screen, for the server. */
  const targetOf = async (): Promise<ActTarget | string> => {
    const [first, second] = panes.map((pane) => apis[pane].getSelection());
    const union = unionSelections(first!, second ?? Sel.fromIds<Item>([]));
    if (union.kind === "ids") return { ids: union.ids };
    if (union.kind === "filter") return { filter: union.expr };
    const ids: string[] = [];
    if (union.kind === "requires-materialisation") {
      for (const pane of panes) {
        const rows = await materialiseSelection(apis[pane], { limit: 5_000 });
        if (rows.status !== "ready") return "The selection could not be read. Try again.";
        ids.push(...rows.rows.map(getItemId));
      }
    }
    return { ids };
  };
  const act = async (kind: "match" | "unmatch"): Promise<void> => {
    setPending(kind);
    const target = await targetOf();
    const result = typeof target === "string" ? target : await server.act(kind, target);
    if (typeof result === "string") notify(result);
    else if (!result.ok) notify("The server did not answer. Nothing has been changed.");
    else {
      // The user's own change waits for no banner.
      await Promise.all([...opened].map((pane) => apis[pane].applyPending()));
      clearSelection();
      const items = result.value === 1 ? "item" : "items";
      notify(`${result.value.toLocaleString("en-GB")} ${items} ${kind}ed`);
    }
    setPending(undefined);
  };
  return (
    <BulkBar
      selection={selection}
      pending={pending}
      onAct={(kind) => void act(kind)}
      onClear={clearSelection}
    />
  );
};

const params = () => new URLSearchParams(globalThis.location?.search);

/**
 * The reference page "Items" (master plan P9, R-PRO-01 to R-PRO-51): one list with the
 * items of both sides, or the bank and the ledger beside or above each other. The page owns the layout,
 * the bulk bar, the side panel and the views; everything else is the public API of the packages.
 */
export const ItemsWorkbenchExample = ({
  server: given,
}: {
  /** The perf page makes its own. */
  server?: ItemsServer;
}) => {
  const [server] = useState(
    () =>
      given ??
      createItemsServer({
        latencyMs: Number(params().get("latency") ?? 120),
        mode: (params().get("server") ?? "data") as ServerMode,
      }),
  );
  const [requestScheduler] = useState(() => createRequestScheduler({ maxConcurrent: 6 }));
  const [remembered] = useState(() => pageStorage.load());
  const [shell, setShell] = useState<Shell>(
    () => remembered?.shell ?? { layout: "standard", linked: false },
  );
  /** A grid asks for its rows when its layout is opened for the first time, and then keeps them. */
  const [opened, setOpened] = useState<ReadonlySet<PaneKind>>(() => new Set(panesOf(shell.layout)));
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [serverMode, setServerMode] = useState<ServerMode>(() => server.getMode());
  const look = useLook();

  const [toast, setToast] = useState("");
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [notify] = useState(() => (message: string): void => {
    clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(""), 4_000);
  });

  const [actions] = useState<readonly RowAction<Item>[]>(() => [
    {
      id: "details",
      label: "View details",
      scope: "row",
      onClick: (item, { gridApi, closeMenu }) => {
        closeMenu();
        interactionOf(gridApi).setOpenRow(gridApi.getRowId(item), "menu");
      },
    },
    unlessRowLocked<Item>(
      {
        id: "split",
        label: "Split",
        scope: "row",
        disabled: (item) => item.status !== "outstanding" || item.childCount > 0,
        disabledReason: (item) => (item.childCount > 0 ? "This item is split already" : undefined),
        onClick: async (item, { gridApi, closeMenu }) => {
          closeMenu();
          await server.split(item.id);
          gridApi.refresh();
          notify(`${item.reference || "The item"} split into 2 lines`);
        },
      },
      "A matched item cannot be split",
    ),
  ]);

  /**
   * Menus and dialogs open in here, so they have the theme of the page. It is made before the first render:
   * an element that came with a `ref` would render the whole page again before its first rows.
   */
  const [portalContainer] = useState(() => document.createElement("div"));
  const popups = useRef<HTMLDivElement>(null);
  // Once: to append it again would take the focus out of an open menu.
  useLayoutEffect(() => popups.current?.append(portalContainer), [portalContainer]);
  const shared = { server, requestScheduler, actions, notify, portalContainer };
  const standardGrid = useItemsGrid({
    ...shared,
    pane: "standard",
    enabled: opened.has("standard"),
    initial: remembered?.views.standard,
  });
  const bankGrid = useItemsGrid({
    ...shared,
    pane: "bank",
    enabled: opened.has("bank"),
    initial: remembered?.views.bank,
  });
  const ledgerGrid = useItemsGrid({
    ...shared,
    pane: "ledger",
    enabled: opened.has("ledger"),
    initial: remembered?.views.ledger,
  });
  const grids = { standard: standardGrid, bank: bankGrid, ledger: ledgerGrid };
  const standard = standardGrid.api;
  const bank = bankGrid.api;
  const ledger = ledgerGrid.api;
  const apis: Workbench["apis"] = { standard, bank, ledger };
  const panes = panesOf(shell.layout);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const own: Workbench = { server, apis: { standard, bank, ledger } };
    window.itemsWorkbench = own;
    return () => {
      if (window.itemsWorkbench === own) delete window.itemsWorkbench;
    };
  }, [server, standard, bank, ledger]);

  // ── Linked tables ──
  const isLinked = shell.linked && shell.layout !== "standard";
  useEffect(() => {
    if (!isLinked) return;
    const unlinkColumns = linkColumns([bank, ledger]);
    const unlinkScroll = linkScrollX([bank, ledger]);
    return () => {
      unlinkScroll();
      unlinkColumns();
    };
  }, [isLinked, bank, ledger]);

  // ── Views ──
  const views = {
    standard: useViewState(standard).viewState!,
    bank: useViewState(bank).viewState!,
    ledger: useViewState(ledger).viewState!,
  };
  usePersistedViewState(pageStorage, { shell, views });
  const view: PageView = { shell, look, views };
  const [book, setBook] = useState<ViewBook>(readBook);
  const keepBook = (next: ViewBook): void => {
    setBook(next);
    writeBook(next);
  };
  /** The name of a view that was applied: what the grids made of it is what a change is measured from. */
  const [applied, setApplied] = useState<{ readonly name: string }>();
  useEffect(() => {
    if (!applied) return;
    // After the effect above: linked tables have taken each other's columns by now.
    setBook((last) => {
      const next: ViewBook = {
        ...last,
        name: applied.name,
        baseline: {
          shell,
          look,
          views: {
            standard: standard.getViewState()!,
            bank: bank.getViewState()!,
            ledger: ledger.getViewState()!,
          },
        },
      };
      writeBook(next);
      return next;
    });
    setApplied(undefined);
  }, [applied, shell, look, standard, bank, ledger]);

  const defaultPage: PageView = {
    shell: { layout: "standard", linked: false },
    look: DEFAULT_LOOK,
    views: {
      standard: standard.getDefaultViewState()!,
      bank: bank.getDefaultViewState()!,
      ledger: ledger.getDefaultViewState()!,
    },
  };
  const baseline = book.baseline ?? defaultPage;
  const isDirty =
    // The default view has no layout of its own: another one shows other lists, and changes none.
    (book.name !== DEFAULT_VIEW && baseline.shell.layout !== shell.layout) ||
    baseline.shell.linked !== shell.linked ||
    baseline.look.density !== look.density ||
    baseline.look.banded !== look.banded ||
    baseline.look.lines !== look.lines ||
    panes.some((pane) => {
      const before = baseline.views[pane];
      return before === undefined || diffViewState(before, views[pane]).length > 0;
    });

  const changeShell = (next: Shell): void => {
    if (next.layout !== shell.layout) {
      setOpened(new Set([...opened, ...panesOf(next.layout)]));
      // The open row belongs to a list that may leave the screen.
      for (const pane of PANES) interactionOf(apis[pane]).setOpenRow(undefined);
    }
    setShell(next);
  };
  const applyView = (next: PageView, name: string): void => {
    for (const pane of PANES) {
      const state = next.views[pane];
      if (!state) continue;
      const result = apis[pane].applyViewState(state);
      if (!result.ok) return notify(result.error.message);
    }
    setLook(next.look);
    changeShell(next.shell);
    setApplied({ name });
  };
  const text = toShareString(view);

  // ── Updates that wait ──
  const updatedAt = useRef<Record<PaneKind, number>>({ standard: 0, bank: 0, ledger: 0 });
  useEffect(() => {
    const grids = { standard, bank, ledger };
    for (const pane of PANES) updatedAt.current[pane] = Date.now();
    const timer = setInterval(() => {
      for (const pane of PANES) {
        const isDue = Date.now() - updatedAt.current[pane] > STALE_AFTER_MS;
        if (isDue && grids[pane].status === "running" && !grids[pane].getSnapshot().live?.stale) {
          grids[pane].markStale("time");
        }
      }
    }, STALE_CHECK_MS);
    return () => clearInterval(timer);
  }, [standard, bank, ledger]);
  const applyUpdates = async (pane: PaneKind): Promise<void> => {
    const waited = apis[pane].getSnapshot().live?.pendingCount ?? 0;
    const { getOpenRow } = interactionOf(apis[pane]);
    const wasOpen = getOpenRow() !== undefined;
    const result = await apis[pane].applyPending();
    if (!result.ok) return;
    updatedAt.current[pane] = Date.now();
    // One toast for both: that the panel closed is the news.
    if (wasOpen && getOpenRow() === undefined) return notify(`Updated. ${OPEN_ITEM_GONE}`);
    const { length } = result.value.changedRowIds;
    notify(
      length === 0
        ? // The grid names the loaded rows that changed. Others may have.
          waited > 0
          ? "Updated."
          : "Updated. Nothing changed."
        : `Updated. ${length} ${length === 1 ? "item" : "items"} changed.`,
    );
  };

  // ── The open row: one for the page ──
  const openIds = {
    standard: useGridSelector(standard, (state) => state.openRowId),
    bank: useGridSelector(bank, (state) => state.openRowId),
    ledger: useGridSelector(ledger, (state) => state.openRowId),
  };
  useEffect(() => {
    const all = [standard, bank, ledger];
    const offs = all.flatMap((api) => {
      const { events, getOpenRow } = interactionOf(api);
      return [
        events.openRow.subscribe(() => {
          for (const other of all) if (other !== api) interactionOf(other).setOpenRow(undefined);
        }),
        api.events.rowRemoved.subscribe(({ rowIds }) => {
          if (!rowIds.includes(getOpenRow() ?? "")) return;
          interactionOf(api).setOpenRow(undefined);
          notify(OPEN_ITEM_GONE);
        }),
        events.editRejected.subscribe(({ reason }) => {
          if (reason === "row-locked") notify("A matched item cannot be edited");
        }),
      ];
    });
    return () => offs.forEach((off) => off());
  }, [standard, bank, ledger, notify]);
  const openPane = panes.find((pane) => openIds[pane] !== undefined);
  const headerRef = useRef<HTMLElement>(null);

  return (
    <>
      <div className="iw-page" data-bmesh-theme={theme}>
        <header ref={headerRef} className="iw-header">
          <h1>Items</h1>
          <PageSwitch current="items-workbench" />
          <ViewsMenu
            api={standard}
            book={book}
            isDirty={isDirty}
            canSave={text !== undefined}
            onDefault={() => applyView(defaultPage, DEFAULT_VIEW)}
            onApply={(name) => {
              const saved = book.saved.find((candidate) => candidate.name === name);
              const read = saved && fromShareString(saved.text);
              if (read?.ok) applyView(read.value.view, name);
              else notify("This is not a view of this page");
            }}
            onSave={(name) => {
              if (text === undefined) return;
              const others = book.saved.filter((saved) => saved.name !== name);
              keepBook({ saved: [...others, { name, text }], name, baseline: view });
            }}
            onDelete={(name) =>
              keepBook({ ...book, saved: book.saved.filter((saved) => saved.name !== name) })
            }
          />
          <ShareMenu
            api={standard}
            text={text}
            notify={notify}
            onApply={(received) => applyView(received, "Shared view")}
          />
          <span className="iw-spacer" />
          {shell.layout === "standard" ? null : (
            <label>
              <input
                type="checkbox"
                checked={shell.linked}
                onChange={(event) => changeShell({ ...shell, linked: event.currentTarget.checked })}
              />{" "}
              Link tables
            </label>
          )}
          <div role="radiogroup" aria-label="Layout">
            {LAYOUTS.map((layout: Layout) => (
              <label key={layout}>
                <input
                  type="radio"
                  name="iw-layout"
                  checked={shell.layout === layout}
                  onChange={() => changeShell({ ...shell, layout })}
                />{" "}
                {LAYOUT_NAMES[layout]}
              </label>
            ))}
          </div>
        </header>

        <div className={`iw-layout iw-layout-${shell.layout}`}>
          {panes.map((pane) => (
            <Pane
              key={pane}
              pane={pane}
              api={apis[pane]}
              editing={grids[pane].editing}
              name={NAMES[pane]}
              isLinked={isLinked}
              actions={actions}
              applyUpdates={applyUpdates}
              notify={notify}
            />
          ))}
        </div>
        <div className="iw-bulk-place">
          <Selected apis={apis} panes={panes} opened={opened} server={server} notify={notify} />
        </div>
        {openPane === undefined ? null : (
          <SidePanel api={apis[openPane]} rowId={openIds[openPane]!} header={headerRef} />
        )}
        <div role="status" className="iw-toast">
          {toast}
        </div>

        <section className="iw-demo" aria-label="Demo controls">
          <label>
            Theme{" "}
            <select
              value={theme}
              onChange={(event) => setTheme(event.currentTarget.value as "light" | "dark")}
            >
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label>
            Server{" "}
            <select
              value={serverMode}
              onChange={(event) => {
                const next = event.currentTarget.value as ServerMode;
                setServerMode(next);
                server.setMode(next);
                for (const pane of opened) {
                  // A failure keeps the rows that are there; the other states begin again.
                  apis[pane].refresh({ mode: next === "error" ? "revalidate" : "reset" });
                }
              }}
            >
              <option value="data">Has items</option>
              <option value="loading">Does not answer yet</option>
              <option value="empty">Has no items</option>
              <option value="error">Fails</option>
            </select>
          </label>
          <button type="button" onClick={() => server.autoMatch()}>
            Somebody matches items
          </button>
          <button
            type="button"
            disabled={openPane === undefined}
            onClick={() => server.remove(openIds[openPane!]!)}
          >
            Somebody removes the open item
          </button>
        </section>
      </div>
      <div ref={popups} className="iw-popups" data-bmesh-theme={theme} />
    </>
  );
};

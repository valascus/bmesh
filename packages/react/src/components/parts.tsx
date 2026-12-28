/**
 * Composition parts (master plan §7.8, D-14, D-35, R-NFR-02).
 *
 * - `Root`: context, stacking context, flex column, density and look data attributes, the live
 *   region and the geometry provider. **No ARIA role.** App chrome (toolbar, chips, bulk bar) and
 *   `Overlay` are its children, outside `Grid`.
 * - `Grid`: the only element with `role="grid" | "treegrid"`, the accessible name,
 *   `aria-rowcount`/`aria-colcount`/`aria-multiselectable`/`aria-busy`. Children: Header, Body,
 *   Footer only, so its DOM children are rows and rowgroups in every state (T-A11Y-08).
 * - `Body`: always mounted; state content renders inside a `row` > `gridcell` wrapper.
 * - `Overlay reserve`: its measured size becomes scroll padding on the Body (WCAG 2.4.11).
 */
import {
  Children,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { visibleColumnsOf } from "../columns/column-facts";
import { effectiveLayout } from "../columns/money-floor";
import { isWholeMatch, shownCount, takingLoaded } from "../selection/shown-count";
import {
  geometryOf,
  type FilterSlotName,
  type GridApi,
  type GridQueryState,
  type GridSnapshot,
} from "@bmesh/core";
import { formatGridMessage, rowsAboveOf, type InternalGridApi } from "@bmesh/core/internal";
import { ariaRowsOf, resolveGridRole } from "../aria/aria-attrs";
import { bodyScrollerOf, createDomGeometryProvider } from "../geometry/dom-geometry";
import { gridOptionsOf } from "../hooks/grid-options";
import { BMeshProvider, useGridApiContext } from "../hooks/use-grid-api-context";
import { useTestId } from "../hooks/use-grid-options";
import {
  shallowEqual,
  useGridSelector as useChromeSelector,
  useSnapshotSelector as useGridSelector,
} from "../hooks/use-grid-selector";
import { NOT_DEFERRED } from "../store/snapshot-source";
import { readMessage } from "../i18n/read-message";
import { coalescePerFrame } from "../interactions/delegated-events";
import { createLiveRegion, frameAnnouncerClock } from "../interactions/announcer";
import {
  createDebouncedAnnouncer,
  formatLiveAnnouncement,
  type LiveAnnouncement,
  formatLoadedRowsAnnouncement,
  formatLoadingAnnouncement,
  rangeCellCount,
} from "../interactions/live-announcements";
import { useLongPressContextMenu } from "../interactions/long-press";
import { useTruncationTooltip } from "../interactions/truncation-tooltip";
import { useGridInteractions } from "../interactions/use-grid-interactions";
import { getVisibleColumnIds } from "../interactions/visible-cell-navigation";
import { useRootDensityLook } from "../rendering/look";
import { usePendingIntents } from "../intent/pending-intents";
import { RowElementMapProvider, type RowElementMap } from "../intent/row-element-map";
import type {
  BMeshFooterMode,
  BMeshSlots,
  CustomRendererRegistry,
  FooterRenderContext,
} from "../types/bmesh-props";
import type { AnnouncementKind } from "../types/shell-contracts";
import { Header as HeaderRow } from "./header";
import { createScrollXController, ScrollXProvider } from "./horizontal-window";
import { PinnedRowPanel, type PinnedRowView } from "./pinned-row-panel";
import { isGridBusy, resolveGridState, StateRow } from "./slots";
import { Viewport } from "./viewport";
import { internalOf, useInternalApi } from "../internal-api";

// ─── Public prop types ────────────────────────────────────────────────────────

/** No ARIA role: context, stacking context, flex column, density and look data attributes. */
export interface BMeshRootProps<TRow> {
  readonly api: GridApi<TRow>;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly children: ReactNode;
}

/** The element with role="grid" | "treegrid". Children: Header, Body, Footer only. */
export interface BMeshGridProps {
  /** One is required; dev error otherwise (R-NFR-02). */
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly children: ReactNode;
}

export type BMeshHeaderProps<TRow> = Pick<
  BMeshSlots<TRow>,
  "renderColumnHeaderControls" | "renderColumnFilterControl"
>;

export interface BMeshBodyProps<TRow> extends Omit<
  BMeshSlots<TRow>,
  "renderColumnHeaderControls" | "renderColumnFilterControl"
> {
  readonly customRenderers?: CustomRendererRegistry<TRow>;
  readonly prefetchColumns?: number;
}

export interface BMeshFooterProps<TRow> {
  /** Default: how many rows match ("About N" for an estimate, nothing when it is not known). */
  readonly renderFooter?: (ctx: FooterRenderContext<TRow>) => ReactNode;
  readonly mode?: BMeshFooterMode;
}

export interface BMeshOverlayProps {
  readonly anchor?: "root" | "header" | "body"; // default "root"
  /** Edges covered; the measured size becomes scroll padding there (focused cell never hidden). */
  readonly reserve?: {
    readonly top?: boolean;
    readonly right?: boolean;
    readonly bottom?: boolean;
    readonly left?: boolean;
  };
  readonly children: ReactNode;
}

// ─── Internal runtime contexts ────────────────────────────────────────────────

type Edge = (typeof EDGES)[number];
type Reserve = Readonly<Record<Edge, number>>;

interface RootRuntime {
  readonly rowMap: RowElementMap;
  readonly announce: (message: string, kind?: AnnouncementKind) => void;
  readonly setReserve: (id: symbol, reserve: Reserve | undefined) => void;
}

interface GridRuntime {
  readonly interactions: ReturnType<typeof useGridInteractions>;
  readonly prefetchColumns: number;
  readonly colCount: number;
}

const RootRuntimeContext = /*#__PURE__*/ createContext<RootRuntime | null>(null);
const GridRuntimeContext = /*#__PURE__*/ createContext<GridRuntime | null>(null);

const useRootRuntime = (part: string): RootRuntime => {
  const runtime = useContext(RootRuntimeContext);
  if (runtime === null) throw new Error(`<BMesh.${part}> must be rendered inside <BMesh.Root>.`);
  return runtime;
};

/**
 * Says a message through the grid's announcer (its live region, or the `announcer` option). Does
 * nothing outside `<BMesh.Root>`.
 */
export const useGridAnnouncer = (): ((message: string) => void) => {
  const announce = useContext(RootRuntimeContext)?.announce;
  return useCallback((message) => announce?.(message), [announce]);
};

const useGridRuntime = (part: string): GridRuntime => {
  const runtime = useContext(GridRuntimeContext);
  if (runtime === null) throw new Error(`<BMesh.${part}> must be rendered inside <BMesh.Grid>.`);
  return runtime;
};

const EMPTY_CUSTOM_RENDERERS = /* @__PURE__ */ Object.freeze({}) as CustomRendererRegistry<never>;
const devErrored = /* @__PURE__ */ new WeakMap<object, Set<string>>();
const devErrorOnce = (api: object, code: string, message: string): void => {
  let codes = devErrored.get(api);
  if (codes === undefined) {
    codes = new Set();
    devErrored.set(api, codes);
  }
  if (codes.has(code)) return;
  codes.add(code);
  // DevWarning `missing-accessible-name` (core `fetch-reason.ts`): core exposes no emit path for
  // shell-originated warnings yet, so the shell reports it on the console.
  console.error(`[bmesh] ${code}: ${message}`);
};

// ─── Root ─────────────────────────────────────────────────────────────────────

const EDGES = ["top", "right", "bottom", "left"] as const;

const Root = <TRow,>({ api, className, style, children }: BMeshRootProps<TRow>): ReactElement => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rowMap] = useState<RowElementMap>(() => new Map());
  const [scrollX] = useState(createScrollXController);
  // Imperative live region (DV-00-8): announcements never commit React state.
  const [liveRegion] = useState(createLiveRegion);
  const [reserves] = useState(() => new Map<symbol, Reserve>());
  const densityLookAttributes = useRootDensityLook(api, rootRef);
  const rootTestId = useTestId(api, "root");
  const statusTestId = useTestId(api, "status");

  const announce = useCallback(
    (message: string, kind: AnnouncementKind = "action") => {
      const announcer = gridOptionsOf(api).get("announcer");
      if (announcer === false) return;
      if (typeof announcer === "function") {
        announcer(message, kind);
        return;
      }
      liveRegion.say(message);
    },
    [api, liveRegion],
  );

  const applyReserve = useCallback(() => {
    const root = rootRef.current;
    if (root === null) return;
    const scroller = bodyScrollerOf(root);
    for (const edge of EDGES) {
      let total = 0;
      for (const reserve of reserves.values()) total += reserve[edge];
      root.style.setProperty(`--bmesh-reserve-${edge}`, `${total}px`);
      scroller?.style.setProperty(`scroll-padding-${edge}`, total > 0 ? `${total}px` : "");
    }
  }, [reserves]);

  const setReserve = useCallback(
    (id: symbol, reserve: Reserve | undefined) => {
      if (reserve === undefined) reserves.delete(id);
      else reserves.set(id, reserve);
      applyReserve();
    },
    [reserves, applyReserve],
  );

  useEffect(() => () => liveRegion.dispose(), [liveRegion]);

  // Geometry: attach the DOM provider; notify at most once per frame after commits, resizes,
  // scrolls and grid publications — only while someone listens.
  useLayoutEffect(() => {
    const host = geometryOf<TRow, HTMLElement>(api);
    const detach = host.attach(
      createDomGeometryProvider(() => rootRef.current, rowMap, scrollX.set),
    );
    const notify = coalescePerFrame<void>(host.notifyLayout);
    const schedule = (): void => {
      if (host.listenerCount()) notify();
    };
    const root = rootRef.current;
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    if (root !== null) {
      resize?.observe(root);
      root.addEventListener("scroll", schedule, { capture: true, passive: true });
    }
    const unsubscribe = api.subscribe(schedule);
    host.notifyLayout();
    return () => {
      notify.cancel();
      resize?.disconnect();
      root?.removeEventListener("scroll", schedule, { capture: true });
      unsubscribe();
      detach();
    };
  }, [api, rowMap, scrollX]);

  useLayoutEffect(() => {
    applyReserve();
  });

  const context = useMemo(
    () => ({
      api,
      customRenderers: EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>,
    }),
    [api],
  );
  const runtime = useMemo<RootRuntime>(
    () => ({ rowMap, announce, setReserve }),
    [rowMap, announce, setReserve],
  );

  return (
    <BMeshProvider value={context as never}>
      <RootRuntimeContext.Provider value={runtime}>
        <RowElementMapProvider value={rowMap}>
          <ScrollXProvider value={scrollX}>
            <div
              ref={rootRef}
              className={className ? `bmesh-root ${className}` : "bmesh-root"}
              data-bmesh-part="root"
              data-testid={rootTestId}
              style={style}
              {...densityLookAttributes}
            >
              {children}
              <div
                ref={liveRegion.attach}
                className="bmesh-status"
                role="status"
                aria-live="polite"
                data-testid={statusTestId}
              />
            </div>
          </ScrollXProvider>
        </RowElementMapProvider>
      </RootRuntimeContext.Provider>
    </BMeshProvider>
  );
};

// ─── Grid ─────────────────────────────────────────────────────────────────────

/**
 * Query state without the per-frame churn: a new `success` object with the same kind/key/error is
 * treated as equal, so chrome does not re-render on every projection.
 */
const sameQueryState = <TRow,>(a: GridQueryState<TRow>, b: GridQueryState<TRow>): boolean => {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  const left = a as { viewQueryKey?: string; error?: unknown; blockError?: unknown };
  const right = b as { viewQueryKey?: string; error?: unknown; blockError?: unknown };
  return (
    left.viewQueryKey === right.viewQueryKey &&
    left.error === right.error &&
    left.blockError === right.blockError
  );
};

const selectChrome = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  queryState: snapshot.queryState,
  totalCount: snapshot.totalCount,
  ranging: snapshot.rangeResolving,
  // Nothing in this slice may move with the scroll offset (R-PRO-19, T-RN-03): the mounted window
  // length does (it grows and shrinks at the edges), so chrome reads emptiness and the loaded
  // count instead.
  hasRows: snapshot.rows.length > 0,
  rowCount: snapshot.totalCount ?? snapshot.rowIdByIndex.length,
  colCount: visibleColumnsOf(snapshot.columnLayout).length,
  pinnedTopCount: snapshot.pinnedTop.length,
  pinnedBottomCount: snapshot.pinnedBottom.length,
  messages: snapshot.messages,
  locale: snapshot.locale,
});

type ChromeSlice<TRow> = ReturnType<typeof selectChrome<TRow>>;

const sameChrome = <TRow,>(a: ChromeSlice<TRow>, b: ChromeSlice<TRow>): boolean =>
  sameQueryState(a.queryState, b.queryState) &&
  shallowEqual({ ...a, queryState: undefined }, { ...b, queryState: undefined });

const useChrome = <TRow,>(api: GridApi<TRow>): ChromeSlice<TRow> =>
  useGridSelector(api, selectChrome<TRow>, sameChrome);

const Header = <TRow,>(props: BMeshHeaderProps<TRow>): ReactElement => {
  const { prefetchColumns } = useGridRuntime("Header");
  const { announce } = useRootRuntime("Header");
  return <HeaderRow<TRow> prefetchColumns={prefetchColumns} slots={props} onAnnounce={announce} />;
};

/** The props of the Body, and how many footer rows there are: every other part but the Header is one. */
const partsOf = <TRow,>(children: ReactNode) => {
  let body: BMeshBodyProps<TRow> | undefined;
  let footerRows = 0;
  Children.forEach(children, (child) => {
    if (!isValidElement<BMeshFooterProps<TRow>>(child)) return;
    if (child.type === Body) body = child.props as BMeshBodyProps<TRow>;
    else if (child.type !== Header && child.props.mode !== "none") footerRows += 1;
  });
  return { body, footerRows };
};

/** `aria-rowcount` without the footer; -1 while it is not known. */
export const useAriaRows = <TRow,>(api: GridApi<TRow>): number =>
  useChromeSelector(
    api,
    useMemo(() => ariaRowsOf(internalOf(api)), [api]),
  );

const useAnnouncements = <TRow,>(
  api: InternalGridApi<TRow>,
  chrome: ChromeSlice<TRow>,
  announce: RootRuntime["announce"],
): void => {
  const announcedInitialLoad = useRef(false);
  useEffect(() => {
    if (announcedInitialLoad.current) return;
    if (chrome.queryState.kind === "loading") return;
    if (chrome.queryState.kind === "success") {
      announcedInitialLoad.current = true;
      announce(
        formatLoadedRowsAnnouncement(chrome.totalCount ?? chrome.rowCount, {
          messages: chrome.messages,
          locale: chrome.locale,
        }),
        "loaded",
      );
    }
  }, [
    announce,
    chrome.messages,
    chrome.locale,
    chrome.queryState.kind,
    chrome.rowCount,
    chrome.totalCount,
  ]);

  useEffect(() => {
    const debounced = createDebouncedAnnouncer(
      250,
      (message) => announce(message, "selection"),
      frameAnnouncerClock,
    );
    const { events } = api;
    const format = (announcement: LiveAnnouncement<TRow>): string =>
      formatLiveAnnouncement(announcement, api.getSnapshot());
    let selected = "";
    const subscriptions = [
      events.sortChange.subscribe(({ sort }) =>
        debounced.announce(format({ kind: "sortChanged", sort })),
      ),
      events.selectionChange.subscribe(({ selection }) => {
        const { count, precision } = shownCount(api);
        selected = format({
          kind: "selectedRows",
          rowCount: count,
          allMatching: isWholeMatch(selection),
          approximate: precision !== "exact",
        });
        if (takingLoaded.has(api)) selected += `. ${format({ kind: "selectLoadedOnly" })}`;
        debounced.announce(selected);
      }),
      // Together with the number of rows: the announcer says only the last message.
      events.selectionNarrowed.subscribe(({ ids, reason }) => {
        if (ids === undefined || reason === "new-id") return; // no filter hides those
        const hidden = format({ kind: "hiddenRowsDeselected", rowCount: ids.length });
        debounced.announce(selected ? `${selected}. ${hidden}` : hidden);
      }),
      events.rangeSelect.subscribe(({ result }) => {
        if (result.status === "error") debounced.announce(format({ kind: "rangeFailed" }));
        else if (result.status === "ok" && result.capped)
          debounced.announce(
            `${selected}. ${format({ kind: "rangeCapped", rowCount: result.count })}`,
          );
      }),
      events.cellRangesChange.subscribe(({ cellRanges: [range] }) => {
        if (range === undefined) return;
        const current = api.getSnapshot();
        const displayed = {
          indexOf: (id: string) => api._displayRows().indexOf(id) ?? -1,
        };
        const cellCount = rangeCellCount(range, displayed, getVisibleColumnIds(current));
        debounced.announce(format({ kind: "rangeSelected", cellCount }));
      }),
    ];
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
      debounced.cancel();
    };
  }, [api, announce]);
};

const Grid = <TRow,>({
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: BMeshGridProps): ReactElement => {
  // Reads `api.getState()` in render: compiled, the role would be that of the first grouping for ever.
  "use no memo";
  const api = useInternalApi<TRow>();
  const { rowMap, announce } = useRootRuntime("Grid");
  const chrome = useChrome(api);
  const gridTestId = useTestId(api, "grid");
  const { body, footerRows } = partsOf<TRow>(children);
  const hasDetailRows = body?.renderDetail !== undefined;
  const gridRef = useRef<HTMLDivElement | null>(null);
  useTruncationTooltip(api, gridRef); // delegated tooltip on the Grid element (P2 stream d)
  useLongPressContextMenu(gridRef); // coarse-pointer long-press -> contextmenu (P2 stream d)
  const interactions = useGridInteractions(api, {
    hasDetailRows,
    onAnnounce: (message: string) => announce(message),
  });
  // One Grid element ref for (d)'s tooltip/long-press and (c)'s delegated events; both are stable per api.
  const attachGrid = interactions.attachGrid;
  const setGridElement = useCallback(
    (element: HTMLDivElement | null) => {
      gridRef.current = element;
      attachGrid(element);
    },
    [attachGrid],
  );
  usePendingIntents(api, rowMap);
  useAnnouncements(api, chrome, announce);

  useEffect(() => {
    if (chrome.queryState.kind !== "loading" || chrome.hasRows) return;
    const timer = setTimeout(
      () =>
        announce(
          formatLoadingAnnouncement({ messages: chrome.messages, locale: chrome.locale }),
          "loading",
        ),
      1_000,
    );
    return () => clearTimeout(timer);
  }, [announce, chrome.queryState.kind, chrome.hasRows, chrome.messages, chrome.locale]);

  // Written out in place: a bundler drops this from a production build only when it can fold the
  // condition itself, not a call. `try`, and `process` not asked for first: a dev server may put the
  // value of `process.env.NODE_ENV` in place and define no `process`.
  try {
    if (process.env.NODE_ENV !== "production") {
      if (!ariaLabel && !ariaLabelledBy) {
        devErrorOnce(
          api,
          "missing-accessible-name",
          "<BMesh.Grid> needs aria-label or aria-labelledby (R-NFR-02).",
        );
      }
      Children.forEach(children, (child) => {
        if (child === null || child === undefined || typeof child === "boolean") return;
        if (
          isValidElement(child) &&
          (child.type === Header ||
            child.type === Body ||
            child.type === Footer ||
            (child.type as { readonly isFooter?: true }).isFooter)
        ) {
          return;
        }
        devErrorOnce(
          api,
          "grid-children",
          "<BMesh.Grid> children must be <BMesh.Header>, <BMesh.Body> and <BMesh.Footer>; app chrome belongs inside <BMesh.Root>, outside the Grid.",
        );
      });
    }
  } catch {
    // Neither a bundler nor Node: nothing to say.
  }

  const ariaRows = useAriaRows(api);
  const { colCount } = chrome;
  const prefetchColumns = body?.prefetchColumns ?? 3;
  const runtime = useMemo<GridRuntime>(
    () => ({ interactions, prefetchColumns, colCount }),
    [interactions, prefetchColumns, colCount],
  );
  // Role from the stable row model: grouping or detail rows make a treegrid.
  const role = resolveGridRole({
    // Child rows expand like detail rows.
    hasDetailRows: hasDetailRows || api._childRowCount?.() !== undefined,
    grouped: (api.getState().groupBy?.length ?? 0) > 0,
  });

  return (
    <GridRuntimeContext.Provider value={runtime}>
      <div
        ref={setGridElement}
        className="bmesh"
        role={role}
        data-bmesh-root=""
        data-bmesh-part="grid"
        data-bmesh-ranging={chrome.ranging}
        data-testid={gridTestId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-multiselectable={true}
        aria-colcount={colCount}
        aria-rowcount={ariaRows < 0 ? ariaRows : ariaRows + footerRows}
        aria-busy={chrome.ranging || isGridBusy(chrome.queryState) || undefined}
        // The rows are those of the query before this one (§8.10).
        data-bmesh-stale={chrome.queryState.kind === "refreshing" || undefined}
      >
        {children}
      </div>
    </GridRuntimeContext.Provider>
  );
};

// ─── Body ─────────────────────────────────────────────────────────────────────

const selectPinnedView = <TRow,>(
  snapshot: GridSnapshot<TRow>,
  api: GridApi<TRow>,
): PinnedRowView<TRow> & {
  pinnedBottom: readonly TRow[];
} => ({
  columnLayout: effectiveLayout(api, snapshot), // money floor (P2 stream d)
  viewport: snapshot.viewport,
  locale: snapshot.locale,
  messages: snapshot.messages,
  rowFormat: snapshot.rowFormat,
  totalCount: snapshot.totalCount,
  pinnedTop: snapshot.pinnedTop,
  firstAriaRow: 1 + rowsAboveOf(snapshot),
  pinnedBottom: snapshot.pinnedBottom,
});

/** Pinned rows are rare; when present they follow layout, formats, counts and h-scroll. */
const ConnectedPinnedRowPanel = <TRow,>({
  api,
  position,
  prefetchColumns,
}: {
  api: GridApi<TRow>;
  position: "top" | "bottom";
  prefetchColumns: number;
}) => {
  // What is new in functions only comes without a publication: the rows hear of it, and so does this.
  // Compiled, the selector would be the one of before, and keep its answer.
  "use no memo";
  const [, hear] = useReducer((n: number) => n + 1, 0);
  useEffect(() => api.subscribeRow("", hear), [api]);
  const view = useGridSelector(api, (s) => selectPinnedView(s, api), shallowEqual);
  return (
    <PinnedRowPanel
      api={api}
      position={position}
      rows={position === "top" ? view.pinnedTop : view.pinnedBottom}
      // A copy each time: the rules of a quiet change are in the object of before.
      view={{ ...view, rowFormat: view.rowFormat && { ...view.rowFormat } }}
      getRowId={(row) => api.getRowId(row)}
      prefetchColumns={prefetchColumns}
    />
  );
};

const selectFilterState = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  columnFilters: snapshot.columnFilters,
  viewQueryKey: (snapshot.queryState as { viewQueryKey?: string }).viewQueryKey,
});

/** On its own: the count of what waits changes often, and only this row shows it. */
const BannerRow = <TRow,>({
  render,
  colCount,
}: {
  readonly render: NonNullable<BMeshBodyProps<TRow>["renderBanner"]>;
  readonly colCount: number;
}): ReactElement | null => {
  // It renders when its content changes, and hardly ever otherwise: nothing to keep.
  "use no memo";
  const api = useGridApiContext<TRow>();
  const live = useGridSelector(api, (snapshot: GridSnapshot<TRow>) => snapshot.live);
  const banner = render({
    live: live ?? NOT_DEFERRED,
    applyPending: () => void (live ? api.applyPending() : api.refresh()),
  });
  return (banner ?? false) === false ? null : (
    <StateRow kind="banner" colCount={colCount}>
      {banner}
    </StateRow>
  );
};

const Body = <TRow,>(props: BMeshBodyProps<TRow>): ReactElement => {
  // Reads `api.getState()` in render: compiled, the empty state would keep the first filter for ever.
  "use no memo";
  const api = useGridApiContext<TRow>();
  const { interactions, colCount, prefetchColumns } = useGridRuntime("Body");
  const chrome = useChrome(api);
  // Filter facets only matter for the empty state; the key keeps them in sync with queries.
  const filters = useGridSelector(api, selectFilterState<TRow>, shallowEqual);
  const state = api.getState();
  const columnFilterIds = Object.keys(filters.columnFilters ?? {});
  // The app's `scope` is no filter of the user: it is not named, and stays (E-170).
  const slots = Object.keys(api.getFilterSlots()).filter((name) => name !== "scope");
  const activeSlots = [
    ...new Set([
      ...(state.filter !== undefined ? ["user"] : []),
      ...(columnFilterIds.length > 0 ? ["view"] : []),
      ...(api.getSearch() ? ["search"] : []),
      ...slots,
    ]),
  ];
  const resolved = resolveGridState<TRow>({
    queryState: chrome.queryState,
    rowCount: chrome.hasRows ? 1 : 0, // only emptiness matters to the state resolver
    slots: props,
    // INV-15: re-requests the errored window blocks only (grid error and inline block error).
    retry: () => void api.retry(),
    empty: {
      hasFilter: activeSlots.length > 0,
      activeSlots,
      clearFilters: () => {
        api.clearAllColumnFilters();
        api.setFilter();
        for (const name of slots) api.setFilterSlot(name as FilterSlotName, undefined);
        api.setSearch("");
        api.flushQuery();
      },
    },
  });
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  const context = useMemo(() => ({ api, customRenderers }), [api, customRenderers]);
  const bodyPrefetch = props.prefetchColumns ?? prefetchColumns;

  return (
    <BMeshProvider value={context as never}>
      {props.renderBanner ? (
        <BannerRow<TRow> render={props.renderBanner} colCount={colCount} />
      ) : null}
      {chrome.pinnedTopCount > 0 ? (
        <ConnectedPinnedRowPanel api={api} position="top" prefetchColumns={bodyPrefetch} />
      ) : null}
      {resolved !== undefined ? (
        <StateRow kind={resolved.kind} colCount={colCount}>
          {resolved.content}
        </StateRow>
      ) : null}
      {/* Always mounted (D-35): focus and the key handler survive empty and error states. */}
      <Viewport<TRow>
        interactions={interactions}
        prefetchColumns={bodyPrefetch}
        renderDetail={props.renderDetail}
        detailRowMinHeight={props.detailRowMinHeight}
        detailRowMaxHeight={props.detailRowMaxHeight}
        actionsDisplayMax={props.actionsDisplayMax}
        requestConfirm={props.requestConfirm}
        renderGroupRow={props.renderGroupRow}
        renderChildRowsStatus={props.renderChildRowsStatus}
      />
      {chrome.pinnedBottomCount > 0 ? (
        <ConnectedPinnedRowPanel api={api} position="bottom" prefetchColumns={bodyPrefetch} />
      ) : null}
    </BMeshProvider>
  );
};

// ─── Footer ───────────────────────────────────────────────────────────────────

const Footer = <TRow,>({ renderFooter, mode }: BMeshFooterProps<TRow>): ReactElement | null => {
  // Reads the capabilities in render: compiled, it would keep those of the first adapter for ever.
  "use no memo";
  const api = useGridApiContext<TRow>();
  const { colCount } = useGridRuntime("Footer");
  const { totalCount, rowCount, messages, locale } = useChrome(api);
  const ariaRows = useAriaRows(api);
  const testId = useTestId(api, "footer");
  // Without a count there is no number to show: that of the loaded rows is another one (INV-7).
  if (mode === "none" || (!renderFooter && !totalCount)) return null;
  const precision = api.getCapabilities().totalCount;
  const content = renderFooter
    ? renderFooter({
        api,
        totalCount,
        rowCount,
        precision,
        messages: (key, fallback) => readMessage(messages, key, fallback),
      })
    : formatGridMessage(
        messages,
        precision === "exact" ? "footer.count" : "footer.countApproximate",
        locale ?? "en-US",
        { count: totalCount!.toLocaleString(locale) },
        totalCount,
      );
  return (
    <div
      role="row"
      aria-rowindex={ariaRows < 0 ? undefined : ariaRows + 1}
      className="bmesh-footer"
      data-bmesh-part="footer"
      data-testid={testId}
    >
      <div role="gridcell" className="bmesh-footer-cell" aria-colspan={Math.max(1, colCount)}>
        {content}
      </div>
    </div>
  );
};

// ─── Overlay ──────────────────────────────────────────────────────────────────

const Overlay = ({ anchor = "root", reserve, children }: BMeshOverlayProps): ReactElement => {
  const api = useGridApiContext<unknown>();
  const { setReserve } = useRootRuntime("Overlay");
  const testId = useTestId(api, "overlay");
  const ref = useRef<HTMLDivElement | null>(null);
  const [id] = useState(() => Symbol("bmesh-overlay"));
  const edges = EDGES.filter((edge) => reserve?.[edge]).join();

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || !edges) {
      setReserve(id, undefined);
      return undefined;
    }
    const measure = (): void => {
      const { width, height } = element.getBoundingClientRect();
      const of = (edge: Edge, size: number): number => (edges.includes(edge) ? size : 0);
      setReserve(id, {
        top: of("top", height),
        bottom: of("bottom", height),
        left: of("left", width),
        right: of("right", width),
      });
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      setReserve(id, undefined);
    };
  }, [id, setReserve, edges]);

  return (
    <div
      ref={ref}
      className="bmesh-overlay-part"
      data-bmesh-part="overlay"
      data-anchor={anchor}
      data-testid={testId}
    >
      {children}
    </div>
  );
};

/** `BMesh.Root` … `BMesh.Overlay`. */
export const BMeshParts = { Root, Grid, Header, Body, Footer, Overlay } as const;

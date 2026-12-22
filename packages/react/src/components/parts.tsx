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
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { effectiveLayout } from "../columns/money-floor";
import { isWholeMatch, shownCount } from "../selection/shown-count";
import {
  formatGridMessage,
  geometryOf,
  type GridApi,
  type GridQueryState,
  type GridSnapshot,
} from "@bmesh/core";
import { computeAriaColCount, gridAriaAttrs, resolveGridRole } from "../aria/aria-attrs";
import { bodyScrollerOf, createDomGeometryProvider } from "../geometry/dom-geometry";
import { gridOptionsOf } from "../hooks/grid-options";
import { BMeshProvider, useGridApiContext } from "../hooks/use-grid-api-context";
import { useTestId } from "../hooks/use-grid-options";
import { shallowEqual, useSnapshotSelector as useGridSelector } from "../hooks/use-grid-selector";
import { readMessage } from "../i18n/read-message";
import { createLiveRegion } from "../interactions/announcer";
import {
  createDebouncedAnnouncer,
  formatLiveAnnouncement,
  formatLoadedRowsAnnouncement,
  formatLoadingAnnouncement,
  formatRangeSelectedAnnouncement,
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
  GridBannerRenderContext,
} from "../types/bmesh-props";
import type { AnnouncementKind } from "../types/v2-contracts";
import { Header as HeaderRow } from "./header";
import { createScrollXController, ScrollXProvider } from "./horizontal-window";
import { PinnedRowPanel, type PinnedRowView } from "./pinned-row-panel";
import { isGridBusy, resolveGridState, StateRow } from "./slots";
import { Viewport } from "./viewport";

// ─── Public prop types ────────────────────────────────────────────────────────

/** No ARIA role: context, stacking context, flex column, density and look data attributes. */
export interface BMeshRootProps<TRow> {
  readonly api: GridApi<TRow>;
  readonly className?: string;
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
  /** Default: Totals row when api totals are configured and visible, else Count footer. */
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

type Edge = "top" | "right" | "bottom" | "left";
type Reserve = Readonly<Record<Edge, number>>;

interface RootRuntime {
  readonly rootRef: { readonly current: HTMLDivElement | null };
  readonly rowMap: RowElementMap;
  readonly announce: (message: string, kind?: AnnouncementKind) => void;
  readonly setReserve: (id: symbol, reserve: Reserve | undefined) => void;
  readonly applyReserve: () => void;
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

const useGridRuntime = (part: string): GridRuntime => {
  const runtime = useContext(GridRuntimeContext);
  if (runtime === null) throw new Error(`<BMesh.${part}> must be rendered inside <BMesh.Grid>.`);
  return runtime;
};

const EMPTY_CUSTOM_RENDERERS = /* @__PURE__ */ Object.freeze({}) as CustomRendererRegistry<never>;
const devErrored = new WeakMap<object, Set<string>>();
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

const sumReserves = (reserves: ReadonlyMap<symbol, Reserve>): Reserve => {
  const total = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const reserve of reserves.values()) {
    total.top += reserve.top;
    total.right += reserve.right;
    total.bottom += reserve.bottom;
    total.left += reserve.left;
  }
  return total;
};

const Root = <TRow,>({ api, className, children }: BMeshRootProps<TRow>): ReactElement => {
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
    const total = sumReserves(reserves);
    for (const edge of ["top", "right", "bottom", "left"] as const) {
      root.style.setProperty(`--bmesh-reserve-${edge}`, `${total[edge]}px`);
    }
    const scroller = bodyScrollerOf(root);
    if (scroller === null) return;
    scroller.style.scrollPaddingTop = total.top > 0 ? `${total.top}px` : "";
    scroller.style.scrollPaddingRight = total.right > 0 ? `${total.right}px` : "";
    scroller.style.scrollPaddingBottom = total.bottom > 0 ? `${total.bottom}px` : "";
    scroller.style.scrollPaddingLeft = total.left > 0 ? `${total.left}px` : "";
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
    let frame: number | undefined;
    const schedule = (): void => {
      if (frame !== undefined || host.listenerCount() === 0) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        host.notifyLayout();
      });
    };
    const root = rootRef.current;
    const resize =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => schedule());
    if (root !== null) {
      resize?.observe(root);
      root.addEventListener("scroll", schedule, { capture: true, passive: true });
    }
    const unsubscribe = api.subscribe(schedule);
    host.notifyLayout();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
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
    () => ({ rootRef, rowMap, announce, setReserve, applyReserve }),
    [rowMap, announce, setReserve, applyReserve],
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
  startCount: snapshot.columnLayout.visibleStart.length,
  mainCount: snapshot.columnLayout.visibleMain.length,
  endCount: snapshot.columnLayout.visibleEnd.length,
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

const childProps = <P,>(children: ReactNode, type: unknown): P | undefined => {
  let found: P | undefined;
  Children.forEach(children, (child) => {
    if (found === undefined && isValidElement(child) && child.type === type) {
      found = child.props as P;
    }
  });
  return found;
};

const useAnnouncements = <TRow,>(
  api: GridApi<TRow>,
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
    const debounced = createDebouncedAnnouncer(250, (message) => announce(message, "selection"));
    const unsubscribeSort = api.events.sortChange.subscribe((event) => {
      const current = api.getSnapshot();
      debounced.announce(
        formatLiveAnnouncement(
          { kind: "sortChanged", sort: event.sort },
          { messages: current.messages, locale: current.locale },
        ),
      );
    });
    let selected = "";
    const unsubscribeSelection = api.events.selectionChange.subscribe(({ selection }) => {
      const current = api.getSnapshot();
      const { count, precision } = shownCount(api);
      selected = formatLiveAnnouncement(
        {
          kind: "selectedRows",
          rowCount: count,
          allMatching: isWholeMatch(selection),
          approximate: precision !== "exact",
        },
        { messages: current.messages, locale: current.locale },
      );
      debounced.announce(selected);
    });
    const unsubscribeNarrowed = api.events.selectionNarrowed.subscribe(({ ids }) => {
      if (ids === undefined) return;
      const current = api.getSnapshot();
      const hidden = formatLiveAnnouncement(
        { kind: "hiddenRowsDeselected", rowCount: ids.length },
        { messages: current.messages, locale: current.locale },
      );
      // Together: the announcer says only the last message.
      debounced.announce(selected ? `${selected}. ${hidden}` : hidden);
    });
    const unsubscribeRange = api.events.rangeSelect.subscribe(({ result }) => {
      const failed = result.status === "error";
      if (!failed && !(result.status === "ok" && result.capped)) return;
      const current = api.getSnapshot();
      const said = formatLiveAnnouncement(
        failed ? { kind: "rangeFailed" } : { kind: "rangeCapped", rowCount: result.count },
        { messages: current.messages, locale: current.locale },
      );
      debounced.announce(failed ? said : `${selected}. ${said}`);
    });
    const unsubscribeRanges = api.events.cellRangesChange.subscribe(({ cellRanges }) => {
      const range = cellRanges[0];
      if (range === undefined) return;
      const current = api.getSnapshot();
      debounced.announce(
        formatRangeSelectedAnnouncement(
          rangeCellCount(range, current.rowIdByIndex, getVisibleColumnIds(current)),
          { messages: current.messages, locale: current.locale },
        ),
      );
    });
    return () => {
      unsubscribeSort();
      unsubscribeSelection();
      unsubscribeNarrowed();
      unsubscribeRange();
      unsubscribeRanges();
      debounced.cancel();
    };
  }, [api, announce]);
};

const Grid = <TRow,>({
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: BMeshGridProps): ReactElement => {
  const api = useGridApiContext<TRow>();
  const { rowMap, announce } = useRootRuntime("Grid");
  const chrome = useChrome(api);
  const gridTestId = useTestId(api, "grid");
  const body = childProps<BMeshBodyProps<TRow>>(children, Body);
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
  // condition itself, not a call.
  if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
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
        (child.type === Header || child.type === Body || child.type === Footer)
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

  // INV-18: a grouped view counts its display rows, not its leaves; unknown (-1) while any group on
  // display has an unknown size.
  const selectAriaTotal = useCallback(
    (snapshot: GridSnapshot<TRow>): number | undefined => {
      if ((api.getState().groupBy?.length ?? 0) === 0) {
        const total = snapshot.totalCount;
        const lines = api._childRowCount?.() ?? 0;
        return lines < 0 || total === undefined ? undefined : total + lines;
      }
      const size = api._groupedRowCount();
      return size < 0 ? undefined : size;
    },
    [api],
  );
  const ariaTotal = useGridSelector(api, selectAriaTotal);

  const colCount = computeAriaColCount({
    start: chrome.startCount,
    main: chrome.mainCount,
    end: chrome.endCount,
  });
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
        {...gridAriaAttrs({
          totalCount: ariaTotal,
          colCount,
          busy: chrome.ranging || isGridBusy(chrome.queryState),
          pinnedTopCount: chrome.pinnedTopCount,
          pinnedBottomCount: chrome.pinnedBottomCount,
        })}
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
  const select = useCallback(
    (snapshot: GridSnapshot<TRow>) => selectPinnedView(snapshot, api),
    [api],
  );
  const view = useGridSelector(api, select, shallowEqual);
  return (
    <PinnedRowPanel
      position={position}
      rows={position === "top" ? view.pinnedTop : view.pinnedBottom}
      view={view}
      getRowId={(row) => api.getRowId(row)}
      prefetchColumns={prefetchColumns}
    />
  );
};

const selectFilterState = <TRow,>(snapshot: GridSnapshot<TRow>) => ({
  columnFilters: snapshot.columnFilters,
  viewQueryKey: (snapshot.queryState as { viewQueryKey?: string }).viewQueryKey,
});

const PLACEHOLDER_LIVE: GridBannerRenderContext["live"] = { mode: "auto", pending: 0 };

const Body = <TRow,>(props: BMeshBodyProps<TRow>): ReactElement => {
  const api = useGridApiContext<TRow>();
  const { interactions, colCount, prefetchColumns } = useGridRuntime("Body");
  const chrome = useChrome(api);
  // Filter facets only matter for the empty state; the key keeps them in sync with queries.
  const filters = useGridSelector(api, selectFilterState<TRow>, shallowEqual);
  const state = api.getState();
  const columnFilterIds = Object.keys(filters.columnFilters ?? {});
  const activeSlots = [
    ...(state.filter !== undefined ? ["user"] : []),
    ...(columnFilterIds.length > 0 ? ["column"] : []),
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
        api.setFilter(undefined);
      },
    },
  });
  const banner = props.renderBanner?.({
    live: PLACEHOLDER_LIVE,
    applyPending: () => void api.refresh(),
  });
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  const context = useMemo(() => ({ api, customRenderers }), [api, customRenderers]);
  const bodyPrefetch = props.prefetchColumns ?? prefetchColumns;

  return (
    <BMeshProvider value={context as never}>
      {banner !== undefined && banner !== null && banner !== false ? (
        <StateRow kind="banner" colCount={colCount}>
          {banner}
        </StateRow>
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
        detailRowEstimatedHeight={props.detailRowEstimatedHeight}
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

const Footer = <TRow,>({
  renderFooter,
  mode = "auto",
}: BMeshFooterProps<TRow>): ReactElement | null => {
  const api = useGridApiContext<TRow>();
  const { colCount } = useGridRuntime("Footer");
  const chrome = useChrome(api);
  const testId = useTestId(api, "footer");
  if (mode === "none") return null;
  const messages = (key: string, fallback: string) => readMessage(chrome.messages, key, fallback);
  const context: FooterRenderContext<TRow> = {
    api,
    totalCount: chrome.totalCount,
    rowCount: chrome.rowCount,
    messages,
  };
  // Totals arrive in P7; until then "auto" and "totals" fall back to the count footer.
  const count = chrome.totalCount ?? chrome.rowCount;
  const content =
    renderFooter?.(context) ??
    formatGridMessage(
      chrome.messages,
      "footer.count",
      chrome.locale ?? "en-US",
      { count: count.toLocaleString(chrome.locale) },
      count,
    );
  return (
    <div role="row" className="bmesh-footer" data-bmesh-part="footer" data-testid={testId}>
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
  const top = reserve?.top === true;
  const right = reserve?.right === true;
  const bottom = reserve?.bottom === true;
  const left = reserve?.left === true;

  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || !(top || right || bottom || left)) {
      setReserve(id, undefined);
      return undefined;
    }
    const measure = (): void => {
      const rect = element.getBoundingClientRect();
      setReserve(id, {
        top: top ? rect.height : 0,
        bottom: bottom ? rect.height : 0,
        left: left ? rect.width : 0,
        right: right ? rect.width : 0,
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
  }, [id, setReserve, top, right, bottom, left]);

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

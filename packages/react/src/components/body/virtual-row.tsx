import { createContext, memo, useCallback, useContext, useLayoutEffect, useRef } from "react";
import type {
  BMeshMessages,
  GridApi,
  NormalizedColumn,
  RowFormatConfig,
  TreeInfo,
} from "@bmesh/core";
import { shallowEqual } from "../../hooks/use-grid-selector";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import type { RowElementMap } from "../../intent/row-element-map";
import type { CellFit } from "../../rendering/cell-fit";
import { createRowComposer, type RowAria, type RowComposer } from "../../rendering/row-composer";
import { useRowFormatComposer } from "../../rendering/use-format-composer";
import type { GridSource } from "../../store/grid-source";
import type { BMeshSlots } from "../../types/bmesh-props";
import type { CustomRendererRegistry } from "../../types/react-column-overlay";
import { PinnedColumnPane } from "../pinned-column-pane";
import {
  createHostCellWriter,
  renderPaneCells,
  stripTemplateOf,
  type RowPane,
  type StripTemplate,
} from "./row-cells";

export interface BodyLayoutColumns<TRow> {
  readonly start: readonly NormalizedColumn<TRow>[];
  /** The mounted main-pane column window. */
  readonly main: readonly NormalizedColumn<TRow>[];
  readonly end: readonly NormalizedColumn<TRow>[];
  readonly totalMainCount: number;
  readonly mainFirstIndex: number;
}

/** Row-registry entry: BodyRows pushes structural aria (index, level, expanded) to mounted rows. */
export interface RowRegistration {
  readonly aria: (aria: RowAria) => void;
}

/**
 * Everything a row needs that is not per-row: provided by BodyRows, memoised on the column layout,
 * the column window and the environment (locale, formats). React state only — rows read nothing
 * external during render (RK-4).
 */
export interface BodyContextValue<TRow> {
  readonly api: GridApi<TRow>;
  readonly source: GridSource<TRow>;
  readonly layoutColumns: BodyLayoutColumns<TRow>;
  readonly offsets: Readonly<Record<string, number>>;
  readonly widths: Readonly<Record<string, number>>;
  readonly totalWidth: number;
  readonly interactions: GridInteractionHandlers;
  readonly rowMap: RowElementMap;
  readonly registry: CustomRendererRegistry<TRow>;
  readonly locale: string | undefined;
  readonly messages: BMeshMessages | undefined;
  readonly rowFormat: RowFormatConfig<TRow> | undefined;
  readonly actionsDisplayMax: number | undefined;
  readonly requestConfirm: BMeshSlots<TRow>["requestConfirm"] | undefined;
  readonly rowRegistry: Map<string, RowRegistration>;
  /** Pinned panes whose every column is a plain text cell: the row clones their cells. */
  readonly textPanes: Readonly<Record<"start" | "end", boolean>>;
  /** Text cell templates of those panes and of the main pane, per column slice. */
  readonly templates: Map<string, StripTemplate>;
  /** The column holding the chevrons; unset without child rows. */
  readonly treeColumnId: string | undefined;
  /** Decides which text cells need no overflow clip. */
  readonly fit: CellFit;
  /** Structural aria of a row id as of the current structure (undefined while unknown). */
  readonly ariaOf: (rowId: string) => RowAria | undefined;
}

export const BodyContext = /*#__PURE__*/ createContext<BodyContextValue<unknown> | null>(null);

const useBodyContext = <TRow,>(): BodyContextValue<TRow> => {
  const ctx = useContext(BodyContext);
  if (ctx === null) throw new Error("VirtualRow must render inside BodyRows.");
  return ctx as BodyContextValue<TRow>;
};

/** Plan §3 contract: the only props of a row. */
export interface VirtualRowProps {
  readonly rowId: string;
  readonly top: number;
  readonly height: number;
  readonly columnLayoutVersion: number;
  readonly columnWindow: readonly [number, number];
  /** Set on a parent row; `"line"` on a child row. */
  readonly tree?: TreeInfo | "line" | undefined;
}

/**
 * One data row. `React.memo` over `{ rowId, top, height, columnLayoutVersion, columnWindow }`:
 * a row that stays in the window never re-renders on scroll. Selection, focus, open row,
 * highlights and aria indices reach it through the row-state channel and the composer, which
 * write the DOM without a render (D-5). Default cells are host elements whose text is patched
 * from one row subscription.
 */
const VirtualRowImpl = ({
  rowId,
  top,
  height,
  columnLayoutVersion,
  columnWindow,
  tree,
}: VirtualRowProps) => {
  const ctx = useBodyContext<unknown>();
  const { api, source, layoutColumns, rowMap, textPanes } = ctx;
  const ref = useRef<HTMLDivElement>(null);
  const composerRef = useRef<RowComposer | undefined>(undefined);
  const ariaRef = useRef<RowAria | undefined>(undefined);
  const writerRef = useRef<ReturnType<typeof createHostCellWriter> | undefined>(undefined);

  // Row-level format rules (rowFormat). Highlights go through the composer (RowState.highlights).
  const rowFormatRef = useRowFormatComposer<unknown>({
    api,
    rowId,
    locale: ctx.locale,
    messages: ctx.messages,
    rowFormat: ctx.rowFormat,
  });
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      rowFormatRef(element);
    },
    [rowFormatRef],
  );

  // Element lifecycle: composer, text writer, row map, one row-state and one row-patch listener.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Only an element that lives on is cleared: a row that leaves the window takes its own with it.
    composerRef.current?.dispose();
    const composer = createRowComposer(element, ctx.fit.clipsSelection);
    const writer = createHostCellWriter(api, rowId, element, ctx.fit);
    composerRef.current = composer;
    writerRef.current = writer;
    rowMap.set(rowId, element);
    const applyState = () => {
      const aria = (ariaRef.current ??= ctx.ariaOf(rowId));
      if (aria !== undefined) composer.apply(source.getRowState(rowId), aria);
    };
    const registration: RowRegistration = {
      aria(aria) {
        // Every new window calls this for every row; a scroll changes nothing in the rows that stay.
        if (ariaRef.current !== undefined && shallowEqual(ariaRef.current, aria)) return;
        ariaRef.current = aria;
        composer.apply(source.getRowState(rowId), aria);
      },
    };
    const { rowRegistry } = ctx;
    rowRegistry.set(rowId, registration);
    applyState();
    const offState = source.subscribeRowState(rowId, applyState);
    const offPatch = api.subscribeRow(rowId, () => writer.update());
    return () => {
      offState();
      offPatch();
      if (rowRegistry.get(rowId) === registration) rowRegistry.delete(rowId);
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
      writer.dispose();
      writerRef.current = undefined;
    };
    // The context identity changes with the column window; the element and its channels do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, source, rowId, rowMap]);

  // Visible-first (§4.2): a row may mount a slice of the main window (`columnWindow` narrower than
  // the context's window); BodyRows widens it in a later non-urgent commit.
  const [windowFirst, windowLast] = columnWindow;
  const sliceFrom = Math.max(0, windowFirst - layoutColumns.mainFirstIndex);
  const sliceTo = windowLast - layoutColumns.mainFirstIndex + 1;
  const isSlice = sliceFrom > 0 || sliceTo < layoutColumns.main.length;
  const mainColumns = isSlice ? layoutColumns.main.slice(sliceFrom, sliceTo) : layoutColumns.main;
  const mainFirst = layoutColumns.mainFirstIndex + sliceFrom;

  // Runs right after the effect above on mount (and whenever that one re-runs).
  // Cells React created for a new column window / layout: fill their text, apply the state.
  useLayoutEffect(() => {
    const [start, main, end] = ref.current!.children;
    const pane = (
      side: "start" | "main" | "end",
      element: Element,
      columns: typeof mainColumns,
    ): RowPane => ({
      side,
      element,
      template:
        side === "main" || textPanes[side]
          ? stripTemplateOf(ctx, side, columns, mainFirst, height)
          : undefined,
    });
    writerRef.current?.sync({ widths: ctx.widths, height }, [
      pane("start", start!, layoutColumns.start),
      pane("main", main!.firstElementChild!, mainColumns),
      pane("end", end!, layoutColumns.end),
    ]);
    composerRef.current?.refreshCells();
  }, [api, rowId, height, columnLayoutVersion, columnWindow, ctx, tree]);

  // Pointer, click, context-menu and focus handling are delegated on the Grid element
  // (P2 stream (c), `interactions/delegated-events.ts`).

  return (
    // Placed without a transform: see .bmesh-row-placed in styles.css.
    <div className="bmesh-row-positioner bmesh-row-placed" style={{ height, insetBlockStart: top }}>
      <div
        ref={setRef}
        role="row"
        tabIndex={-1}
        data-bmesh-row-id={rowId}
        data-bmesh-row-format={ctx.rowFormat === undefined ? undefined : ""}
        className={tree === "line" ? "bmesh-row bmesh-child-row" : "bmesh-row"}
      >
        {/* A pane that changes kind gets a new element: React and the writer never share one. */}
        <PinnedColumnPane key={`s${textPanes.start}`} side="start" height={height}>
          {textPanes.start
            ? null
            : renderPaneCells(ctx, rowId, "start", layoutColumns.start, 0, tree)}
        </PinnedColumnPane>
        <div className="bmesh-row-main">
          <div className="bmesh-row-inner" style={{ width: ctx.totalWidth }}>
            {renderPaneCells(ctx, rowId, "main", mainColumns, mainFirst, tree)}
          </div>
        </div>
        <PinnedColumnPane key={`e${textPanes.end}`} side="end" height={height}>
          {textPanes.end ? null : renderPaneCells(ctx, rowId, "end", layoutColumns.end, 0, tree)}
        </PinnedColumnPane>
      </div>
    </div>
  );
};

export const VirtualRow = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(VirtualRowImpl, { displayName: "VirtualRow" }),
);

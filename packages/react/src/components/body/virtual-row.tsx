import type { MouseEvent, PointerEvent } from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import type { BMeshMessages, GridApi, NormalizedColumn, RowFormatConfig } from "@bmesh/core";
import {
  handleCellContextMenu,
  handleRowContextMenu,
} from "../../interactions/context-menu-events";
import type { GridInteractionHandlers } from "../../interactions/use-grid-interactions";
import type { RowElementMap } from "../../intent/row-element-map";
import { createRowComposer, type RowAria, type RowComposer } from "../../rendering/row-composer";
import { useRowFormatComposer } from "../../rendering/use-format-composer";
import type { GridSource } from "../../store/grid-source";
import type { BMeshSlots } from "../../types/bmesh-props";
import type { CustomRendererRegistry } from "../../types/react-column-overlay";
import { PinnedColumnPane } from "../pinned-column-pane";
import { createHostCellWriter, renderPaneCells } from "./row-cells";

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
  /** Structural aria of a row id as of the current structure (undefined while unknown). */
  readonly ariaOf: (rowId: string) => RowAria | undefined;
}

export const BodyContext = createContext<BodyContextValue<unknown> | null>(null);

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
}

const CELL_SELECTOR = "[data-bmesh-column-id]";

/** The cell of THIS row that contains the event target (skips grids nested inside a cell). */
const cellElementOf = (event: {
  target: EventTarget;
  currentTarget: Element;
}): { element: Element; columnId: string } | undefined => {
  const row = event.currentTarget;
  let element = event.target instanceof Element ? event.target.closest(CELL_SELECTOR) : null;
  while (element !== null) {
    if (element.closest("[data-bmesh-row-id]") === row) {
      const columnId = element.getAttribute("data-bmesh-column-id");
      return columnId === null ? undefined : { element, columnId };
    }
    element = element.parentElement?.closest(CELL_SELECTOR) ?? null;
  }
  return undefined;
};

const NO_HIGHLIGHTS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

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
}: VirtualRowProps) => {
  const ctx = useBodyContext<unknown>();
  const { api, source, layoutColumns, rowMap, interactions } = ctx;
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
    highlights: NO_HIGHLIGHTS,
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
    const composer = createRowComposer(element);
    const writer = createHostCellWriter(api, rowId, element);
    composerRef.current = composer;
    writerRef.current = writer;
    rowMap.set(rowId, element);
    const applyState = () => {
      const aria = ariaRef.current ?? ctx.ariaOf(rowId);
      if (aria !== undefined) composer.apply(source.getRowState(rowId), aria);
    };
    const registration: RowRegistration = {
      aria(aria) {
        ariaRef.current = aria;
        composer.apply(source.getRowState(rowId), aria);
      },
    };
    const { rowRegistry } = ctx;
    rowRegistry.set(rowId, registration);
    writer.sync();
    applyState();
    const offState = source.subscribeRowState(rowId, applyState);
    const offPatch = api.subscribeRow(rowId, () => writer.update());
    return () => {
      offState();
      offPatch();
      if (rowRegistry.get(rowId) === registration) rowRegistry.delete(rowId);
      if (rowMap.get(rowId) === element) rowMap.delete(rowId);
      writer.dispose();
      composer.dispose();
      composerRef.current = undefined;
      writerRef.current = undefined;
    };
    // The context identity changes with the column window; the element and its channels do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, source, rowId, rowMap]);

  // Cells React created for a new column window / layout: fill their text, apply the state.
  useLayoutEffect(() => {
    writerRef.current?.sync();
    composerRef.current?.refreshCells();
  }, [columnLayoutVersion, columnWindow, ctx]);

  const onClick = useCallback(
    (event: Parameters<GridInteractionHandlers["onRowClick"]>[1]) =>
      interactions.onRowClick(rowId, event),
    [interactions, rowId],
  );
  // Pointer and context-menu handling delegated per row (stream (c) moves it to the Grid element).
  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) interactions.onCellPointerDown({ rowId, columnId: cell.columnId }, event);
    },
    [interactions, rowId],
  );
  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) interactions.onCellPointerMove({ rowId, columnId: cell.columnId }, event);
    },
    [interactions, rowId],
  );
  const onPointerUp = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) interactions.onCellPointerUp({ rowId, columnId: cell.columnId }, event);
    },
    [interactions, rowId],
  );
  const onPointerCancel = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (cellElementOf(event)) interactions.onCellPointerCancel();
    },
    [interactions],
  );
  const onContextMenu = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const cell = cellElementOf(event);
      if (cell) handleCellContextMenu(api, rowId, cell.columnId, event, cell.element);
      else handleRowContextMenu(api, rowId, event);
    },
    [api, rowId],
  );
  const onFocus = useCallback(() => {
    api._notifyRowFocus(rowId, "mouse");
  }, [api, rowId]);

  return (
    <div className="bmesh-row-positioner" style={{ height, transform: `translateY(${top}px)` }}>
      <div
        ref={setRef}
        role="row"
        tabIndex={-1}
        data-bmesh-row-id={rowId}
        className="bmesh-row"
        onClick={onClick}
        onContextMenu={onContextMenu}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onFocus={onFocus}
      >
        <PinnedColumnPane side="start">
          {renderPaneCells(ctx, rowId, "start", layoutColumns.start)}
        </PinnedColumnPane>
        <div className="bmesh-row-main">
          <div className="bmesh-row-inner bmesh-row-strip" style={{ width: ctx.totalWidth }}>
            {renderPaneCells(ctx, rowId, "main", layoutColumns.main)}
          </div>
        </div>
        <PinnedColumnPane side="end">
          {renderPaneCells(ctx, rowId, "end", layoutColumns.end)}
        </PinnedColumnPane>
      </div>
    </div>
  );
};

(VirtualRowImpl as { displayName?: string }).displayName = "VirtualRow";
export const VirtualRow = memo(VirtualRowImpl);

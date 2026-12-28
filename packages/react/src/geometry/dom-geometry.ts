/**
 * DOM geometry provider (master plan §7.8). Measures the parts under one Root element at query
 * time: elements are looked up on every call and never cached (RK-5).
 */
import type { GeometryMeasurements, GeometryProvider, GridRect } from "@bmesh/core";
import { cssEscape } from "../interactions/css-escape";
import type { RowElementMap } from "../intent/row-element-map";

const ZERO: GridRect = { x: 0, y: 0, width: 0, height: 0 };

const relativeRect = (element: Element | null, origin: DOMRect): GridRect | undefined => {
  if (element === null) return undefined;
  const rect = element.getBoundingClientRect();
  return {
    x: rect.left - origin.left,
    y: rect.top - origin.top,
    width: rect.width,
    height: rect.height,
  };
};

/** The Body scroller of a Root (the always-mounted viewport). */
export const bodyScrollerOf = (root: Element): HTMLElement | null =>
  root.querySelector<HTMLElement>(".bmesh-viewport");

export const createDomGeometryProvider = (
  getRoot: () => HTMLElement | null,
  rowMap: RowElementMap,
  /** Called with the offset the browser accepted, so the header moves in the same frame. */
  onScrollLeft?: (scrollLeft: number) => void,
): GeometryProvider<HTMLElement> => ({
  measure(): GeometryMeasurements {
    const root = getRoot();
    if (root === null) {
      return {
        header: ZERO,
        body: ZERO,
        footer: undefined,
        topBand: undefined,
        scrollbar: { vertical: 0, horizontal: 0 },
      };
    }
    const origin = root.getBoundingClientRect();
    const scroller = bodyScrollerOf(root);
    const topBand = root.querySelector(".bmesh-top-band");
    return {
      header: relativeRect(root.querySelector(".bmesh-header"), origin) ?? ZERO,
      body: relativeRect(scroller, origin) ?? ZERO,
      footer: relativeRect(root.querySelector(".bmesh-footer"), origin),
      topBand:
        topBand !== null && topBand.childElementCount > 0
          ? relativeRect(topBand, origin)
          : undefined,
      scrollbar: {
        vertical: scroller ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0,
        horizontal: scroller ? Math.max(0, scroller.offsetHeight - scroller.clientHeight) : 0,
      },
    };
  },
  rootElement: getRoot,
  rowElement: (rowId) => {
    const element = rowMap.get(rowId);
    return element !== undefined && element.isConnected ? element : null;
  },
  cellElement: (rowId, columnId) => {
    const row = rowMap.get(rowId);
    if (row === undefined || !row.isConnected) return null;
    return row.querySelector<HTMLElement>(`[data-bmesh-column-id="${cssEscape(columnId)}"]`);
  },
  setScrollLeft(px, origin) {
    const root = getRoot();
    const scroller = root ? bodyScrollerOf(root) : null;
    if (scroller === null) return;
    scroller.dataset.bmeshScrollOrigin = origin;
    scroller.scrollLeft = px;
    onScrollLeft?.(scroller.scrollLeft);
  },
  scrollLeft() {
    const root = getRoot();
    return (root ? bodyScrollerOf(root)?.scrollLeft : undefined) ?? 0;
  },
});

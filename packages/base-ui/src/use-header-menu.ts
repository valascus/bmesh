import { geometryOf, type GridApi } from "@bmesh/core";
import { useLayoutEffect, useRef, useState } from "react";

export type Direction = "ltr" | "rtl";

/** The reading direction where an element stands: a popup is rendered elsewhere in the page. */
export const directionOf = (element: Element | null): Direction =>
  element !== null && getComputedStyle(element).direction === "rtl" ? "rtl" : "ltr";

/** The direction of a grid, for what has no button of its own; `undefined` for a grid that is not mounted. */
export const directionOfGrid = <TRow>(
  api: GridApi<TRow>,
  rowId?: string,
): Direction | undefined => {
  const { getRootElement, getRowElement } = geometryOf<TRow, HTMLElement>(api);
  const element =
    (rowId === undefined ? null : getRowElement(rowId)) ??
    getRootElement() ??
    // A renderer of its own may say where its rows are and not where the grid is.
    api.getSnapshot().rowIdByIndex.map(getRowElement).find(Boolean);
  return element ? directionOf(element) : undefined;
};

/** For `Portal`, whose element holds all of a popup: backdrop, box and submenus. */
export interface PopupTheme {
  "data-bmesh-theme"?: string;
  "data-bmesh-density"?: string;
}

/**
 * The theme and density of a grid, for a popup that is rendered elsewhere in the page: read when it opens.
 * Nothing where the popup stands in the same themed element already: naming the theme again would undo
 * the variables that the app set there. `button` stands for a grid that is not mounted.
 */
export const themeOfGrid = <TRow>(
  api: GridApi<TRow>,
  container: HTMLElement | null | undefined,
  button: Element | null = null,
): PopupTheme => {
  const grid = geometryOf<TRow, HTMLElement>(api).getRootElement() ?? button;
  const theme: PopupTheme = {};
  for (const name of ["data-bmesh-theme", "data-bmesh-density"] as const) {
    const themed = grid?.closest(`[${name}]`);
    if (themed && themed !== (container ?? document.body).closest(`[${name}]`)) {
      theme[name] = themed.getAttribute(name)!;
    }
  }
  return theme;
};

/**
 * What the menus of a header cell share: the reading direction, the theme, and where the focus goes when one
 * closes. That is the header cell, unless an act takes the focus to another cell (`leave`).
 */
export const useHeaderMenu = <TRow>({
  api,
  container,
  isOpen,
}: {
  api: GridApi<TRow>;
  container: HTMLElement | null | undefined;
  /** Open from the start. */
  isOpen: boolean;
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const hasLeft = useRef(false);
  const [direction, setDirection] = useState<Direction>("ltr");
  const [theme, setTheme] = useState<PopupTheme>({});
  const onOpenChange = (open: boolean): void => {
    if (!open) return;
    hasLeft.current = false;
    setDirection(directionOf(triggerRef.current));
    setTheme(themeOfGrid(api, container, triggerRef.current));
  };
  useLayoutEffect(() => {
    onOpenChange(isOpen);
    // Only as it is mounted: from then on the popup says when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {
    triggerRef,
    direction,
    theme,
    onOpenChange,
    /** The act looks after the focus itself. Returns the grid, before the act takes the menu away. */
    leave: (): Element | null => {
      hasLeft.current = true;
      return triggerRef.current?.closest(".bmesh-root") ?? null;
    },
    finalFocus: (): HTMLElement | false =>
      (!hasLeft.current && triggerRef.current?.closest<HTMLElement>('[role="columnheader"]')) ||
      false,
  };
};

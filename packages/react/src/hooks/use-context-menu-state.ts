import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  CellContextMenuEvent,
  ContextMenuAnchor,
  GridApi,
  HeaderContextMenuEvent,
  RowContextMenuEvent,
} from "@bmesh/core";

export type OpenContextMenu =
  | { target: "cell"; rowId: string; columnId: string; anchor: ContextMenuAnchor }
  | { target: "row"; rowId: string; anchor: ContextMenuAnchor }
  /** `rowId` is the group id (`api.toggleGroup(rowId)`). */
  | { target: "group"; rowId: string; anchor: ContextMenuAnchor }
  | { target: "header"; columnId: string; anchor: ContextMenuAnchor };

export interface ContextMenuState {
  menu: OpenContextMenu | undefined;
  close: () => void;
}

export interface ContextMenuStateOptions {
  /**
   * Whether there is something to show for a cell, a row or a group. When it says no, no menu opens and
   * the browser shows its own. Not asked for a header. Default: always.
   */
  readonly offers?: (rowId: string, target: "cell" | "row" | "group") => boolean;
}

export const useContextMenuState = <TRow>(
  api: GridApi<TRow>,
  { offers }: ContextMenuStateOptions = {},
): ContextMenuState => {
  // With the grid it was opened on: a menu never acts on another one.
  const [open, setOpen] = useState<{ api: GridApi<TRow>; menu: OpenContextMenu }>();
  const menu = open?.api === api ? open.menu : undefined;
  // The latest one, so that an inline function subscribes nothing again.
  const offersRef = useRef(offers);
  useLayoutEffect(() => {
    offersRef.current = offers;
  });

  useEffect(() => {
    const setMenu = (next: OpenContextMenu): void => setOpen({ api, menu: next });
    const offered = (rowId: string, target: "cell" | "row" | "group"): boolean =>
      offersRef.current?.(rowId, target) !== false;
    const onCell = (event: CellContextMenuEvent) => {
      if (!offered(event.rowId, "cell")) return;
      event.preventDefault = true;
      setMenu({
        target: "cell",
        rowId: event.rowId,
        columnId: event.columnId,
        anchor: event.anchor,
      });
    };
    const onRow = (event: RowContextMenuEvent) => {
      if (!offered(event.rowId, "row")) return;
      event.preventDefault = true;
      setMenu({ target: "row", rowId: event.rowId, anchor: event.anchor });
    };
    const onGroup = (event: RowContextMenuEvent) => {
      if (!offered(event.rowId, "group")) return;
      event.preventDefault = true;
      setMenu({ target: "group", rowId: event.rowId, anchor: event.anchor });
    };
    const onHeader = (event: HeaderContextMenuEvent) => {
      // The headless BaseUI context menu does not render a header surface yet (the Phase 5 column
      // menu is uncontrolled/trigger-anchored). Suppressing the native menu here would leave the
      // user with nothing, so we record the target but leave `preventDefault` false so the browser's
      // own menu still appears. Reusing the column menu for the header is a documented follow-up.
      setMenu({ target: "header", columnId: event.columnId, anchor: event.anchor });
    };
    const unsubs = [
      api.events.cellContextMenu.subscribe(onCell),
      api.events.rowContextMenu.subscribe(onRow),
      api.events.groupContextMenu.subscribe(onGroup),
      api.events.headerContextMenu.subscribe(onHeader),
    ];
    return () => unsubs.forEach((u) => u());
  }, [api]);

  return { menu, close: () => setOpen(undefined) };
};

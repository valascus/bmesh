import { useEffect, useState } from "react";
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

export const useContextMenuState = <TRow>(api: GridApi<TRow>): ContextMenuState => {
  const [menu, setMenu] = useState<OpenContextMenu | undefined>(undefined);

  useEffect(() => {
    const onCell = (event: CellContextMenuEvent) => {
      event.preventDefault = true;
      setMenu({
        target: "cell",
        rowId: event.rowId,
        columnId: event.columnId,
        anchor: event.anchor,
      });
    };
    const onRow = (event: RowContextMenuEvent) => {
      event.preventDefault = true;
      setMenu({ target: "row", rowId: event.rowId, anchor: event.anchor });
    };
    const onGroup = (event: RowContextMenuEvent) => {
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

  return { menu, close: () => setMenu(undefined) };
};

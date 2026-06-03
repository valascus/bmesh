import { Menu } from "@base-ui/react/menu";
import type { GridApi, RowAction } from "@hbfs-grid/core";
import {
  createActionRunner,
  runRowActionWithConfirm,
  type OpenContextMenu,
  type RequestConfirm,
} from "@hbfs-grid/react";
import { useMemo, useRef } from "react";

export interface HBFSGridContextMenuProps<TRow> {
  api: GridApi<TRow>;
  menu: OpenContextMenu;
  close: () => void;
  /** Resolve the row actions to show for the menu target (typically the actions column's actions). */
  resolveRowActions: (rowId: string) => readonly RowAction<TRow>[];
  /**
   * When supplied, a `requiresConfirm` action triggered from the menu awaits this before running
   * (ADR-0007). Typically wired to `useConfirmDialogState().request`.
   */
  requestConfirm?: RequestConfirm<TRow>;
}

export const HBFSGridContextMenu = <TRow,>({
  api,
  menu,
  close,
  resolveRowActions,
  requestConfirm,
}: HBFSGridContextMenuProps<TRow>) => {
  const runner = useMemo(() => createActionRunner<TRow>({ api, onPendingChange: () => {} }), [api]);
  const confirmingRef = useRef<Set<string>>(new Set());
  if (menu.target !== "row" && menu.target !== "cell") return null;
  const rowId = menu.rowId;
  const row = api.getRow(rowId);
  if (row === undefined) return null;
  const actions = resolveRowActions(rowId);

  return (
    <Menu.Root open onOpenChange={(next) => !next && close()} modal={false}>
      <Menu.Portal>
        <Menu.Positioner
          side="bottom"
          align="start"
          anchor={{
            getBoundingClientRect: () =>
              ({
                x: menu.anchor.x,
                y: menu.anchor.y,
                width: menu.anchor.width,
                height: menu.anchor.height,
                top: menu.anchor.y,
                left: menu.anchor.x,
                right: menu.anchor.x + menu.anchor.width,
                bottom: menu.anchor.y + menu.anchor.height,
                toJSON: () => ({}),
              }) as DOMRect,
          }}
        >
          <Menu.Popup data-hbfs-grid-context-menu="">
            {actions.map((action) => (
              <Menu.Item
                key={action.id}
                data-hbfs-grid-action-id={action.id}
                onClick={() => {
                  runRowActionWithConfirm({
                    runner,
                    action,
                    row,
                    rowId,
                    closeMenu: close,
                    requestConfirm,
                    confirming: confirmingRef.current,
                  });
                }}
              >
                {action.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

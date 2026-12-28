import { Menu } from "@base-ui/react/menu";
import {
  formatShellMessage,
  resolveRowActionState,
  type ShellMessageKey,
  type GridApi,
  type RowAction,
} from "@bmesh/core";
import {
  createActionRunner,
  runRowActionWithConfirm,
  usePortalContainer,
  type OpenContextMenu,
  type RequestConfirm,
} from "@bmesh/react";
import { useMemo, useRef } from "react";

export interface BMeshContextMenuProps<TRow> {
  api: GridApi<TRow>;
  menu: OpenContextMenu;
  close: () => void;
  /** Resolve the row actions to show for the menu target (typically the actions column's actions). */
  resolveRowActions: (rowId: string) => readonly RowAction<TRow>[];
  /**
   * A `requiresConfirm` action triggered from the menu awaits this, and does not run without it
   * (ADR-0007). Typically wired to `useConfirmDialogState().request`.
   */
  requestConfirm?: RequestConfirm<TRow>;
}

export const BMeshContextMenu = <TRow,>({
  api,
  menu,
  close,
  resolveRowActions,
  requestConfirm,
}: BMeshContextMenuProps<TRow>) => {
  const runner = useMemo(() => createActionRunner<TRow>({ api, onPendingChange: () => {} }), [api]);
  const confirmingRef = useRef<Set<string>>(new Set());
  const portalContainer = usePortalContainer(api);
  if (menu.target === "header") return null;
  const rowId = menu.rowId;
  const group = menu.target === "group" ? api.getRenderRow(rowId) : undefined;
  const row = api.getRow(rowId);
  if (row === undefined && group?.kind !== "group") return null;
  const ctx = { gridApi: api, refresh: () => void api.refresh(), closeMenu: close };
  const actions =
    row === undefined
      ? []
      : resolveRowActions(rowId)
          .map((action) => ({ action, ...resolveRowActionState(action, row, ctx) }))
          .filter(({ visible }) => visible);
  if (group === undefined && actions.length === 0) return null;
  const text = (key: ShellMessageKey, label?: string): string => {
    const { messages, locale } = api.getSnapshot();
    return formatShellMessage(
      messages,
      key,
      locale ?? "en-US",
      label === undefined ? {} : { label },
    );
  };

  return (
    <Menu.Root open onOpenChange={(next) => !next && close()} modal={false}>
      <Menu.Portal container={portalContainer}>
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
          <Menu.Popup data-bmesh-context-menu="">
            {group?.kind === "group" ? (
              <Menu.Item
                data-bmesh-action-id="toggle-group"
                disabled={group.canExpand === false}
                title={group.canExpand === false ? text("bmesh.group.locked") : undefined}
                onClick={() => {
                  api.toggleGroup(rowId);
                  close();
                }}
              >
                {text(
                  group.expanded ? "bmesh.group.collapse" : "bmesh.group.expand",
                  String(group.group.key ?? text("bmesh.group.empty")),
                )}
              </Menu.Item>
            ) : null}
            {actions.map(({ action, disabled }) => (
              <Menu.Item
                key={action.id}
                disabled={disabled}
                // The tooltip, and what a screen reader says after the name.
                title={disabled ? action.disabledReason?.(row as TRow, ctx) : undefined}
                data-bmesh-action-id={action.id}
                onClick={() => {
                  runRowActionWithConfirm({
                    runner,
                    action,
                    row: row as TRow,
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

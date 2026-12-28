import { DirectionProvider } from "@base-ui/react/direction-provider";
import { Menu } from "@base-ui/react/menu";
import { geometryOf, resolveRowActionState, type GridApi, type RowAction } from "@bmesh/core";
import { formatShellMessage, type ShellMessageKey } from "@bmesh/core/internal";
import {
  createActionRunner,
  runRowActionWithConfirm,
  usePortalContainer,
  type OpenContextMenu,
  type RequestConfirm,
} from "@bmesh/react";
import { useMemo, useRef } from "react";
import { directionOf, themeOfGrid } from "./use-header-menu";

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

  // The menu stands elsewhere in the page: it reads the direction where its row is.
  const direction = directionOf(geometryOf<TRow, HTMLElement>(api).getRowElement(rowId));
  // Right to left it opens to the left of the pointer: the anchor must end there, not a cell further.
  const width = direction === "rtl" ? 0 : menu.anchor.width;

  return (
    <DirectionProvider direction={direction}>
      <Menu.Root open onOpenChange={(next) => !next && close()} modal={false}>
        <Menu.Portal container={portalContainer} {...themeOfGrid(api, portalContainer)}>
          <Menu.Positioner
            side="bottom"
            align="start"
            dir={direction}
            anchor={{
              getBoundingClientRect: () =>
                ({
                  x: menu.anchor.x,
                  y: menu.anchor.y,
                  width,
                  height: menu.anchor.height,
                  top: menu.anchor.y,
                  left: menu.anchor.x,
                  right: menu.anchor.x + width,
                  bottom: menu.anchor.y + menu.anchor.height,
                  toJSON: () => ({}),
                }) as DOMRect,
            }}
          >
            <Menu.Popup data-bmesh-context-menu="" dir={direction}>
              {group?.kind === "group" ? (
                <Menu.Item
                  data-bmesh-action-id="toggle-group"
                  disabled={!!group.whyClosed}
                  title={group.whyClosed && `${text("bmesh.group.locked")}. ${group.whyClosed}`}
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
                      api,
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
    </DirectionProvider>
  );
};

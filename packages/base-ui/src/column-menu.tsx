import { Menu } from "@base-ui/react/menu";
import type { ColumnHeaderSlotContext } from "@bgrid/react";
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";

export interface BGridColumnMenuProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  defaultOpen?: boolean;
}

export const columnMenuMessageFallbacks = {
  open: "Column menu",
  sortAsc: "Sort ascending",
  sortDesc: "Sort descending",
  clearSort: "Clear column sort",
  clearAllSorts: "Clear all sorts",
  pinStart: "Pin start",
  pinEnd: "Pin end",
  unpin: "Unpin",
  hide: "Hide column",
  autosize: "Autosize column",
} as const;

const readLabel = <TRow,>(
  context: ColumnHeaderSlotContext<TRow>,
  key: keyof typeof columnMenuMessageFallbacks,
): string => context.messages(`bgrid.columnMenu.${key}`, columnMenuMessageFallbacks[key]);

const MenuActionItem = ({
  children,
  disabled,
  onAction,
}: {
  children: ReactNode;
  disabled?: boolean;
  onAction: () => void;
}) => {
  const invoke = () => {
    if (!disabled) onAction();
  };
  const handlePointerUp = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    invoke();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    invoke();
  };
  const itemProps = disabled === undefined ? {} : { disabled };
  return (
    <Menu.Item
      {...itemProps}
      onClick={invoke}
      onPointerUp={handlePointerUp}
      onKeyDown={handleKeyDown}
    >
      {children}
    </Menu.Item>
  );
};

export const BGridColumnMenu = <TRow,>({ context, defaultOpen }: BGridColumnMenuProps<TRow>) => {
  const rootProps = defaultOpen === undefined ? { modal: false } : { defaultOpen, modal: false };

  return (
    <Menu.Root {...rootProps}>
      <Menu.Trigger
        type="button"
        aria-label={`${readLabel(context, "open")}: ${context.label}`}
        data-bgrid-column-menu-trigger=""
      >
        {readLabel(context, "open")}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start">
          <Menu.Popup data-bgrid-column-menu="">
            {context.canSort ? (
              <>
                <MenuActionItem onAction={() => context.actions.setSort("asc")}>
                  {readLabel(context, "sortAsc")}
                </MenuActionItem>
                <MenuActionItem onAction={() => context.actions.setSort("desc")}>
                  {readLabel(context, "sortDesc")}
                </MenuActionItem>
                <MenuActionItem onAction={context.actions.clearSort}>
                  {readLabel(context, "clearSort")}
                </MenuActionItem>
              </>
            ) : null}
            <MenuActionItem onAction={context.actions.clearAllSorts}>
              {readLabel(context, "clearAllSorts")}
            </MenuActionItem>
            <Menu.Separator />
            <MenuActionItem onAction={context.actions.pinStart}>
              {readLabel(context, "pinStart")}
            </MenuActionItem>
            <MenuActionItem onAction={context.actions.pinEnd}>
              {readLabel(context, "pinEnd")}
            </MenuActionItem>
            <MenuActionItem onAction={context.actions.unpin}>
              {readLabel(context, "unpin")}
            </MenuActionItem>
            <Menu.Separator />
            <MenuActionItem onAction={context.actions.autosize}>
              {readLabel(context, "autosize")}
            </MenuActionItem>
            <MenuActionItem disabled={!context.canHide} onAction={context.actions.hide}>
              {readLabel(context, "hide")}
            </MenuActionItem>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

import { Menu } from "@base-ui/react/menu";
import { defaultMessages } from "@bmesh/core";
import type { ColumnHeaderSlotContext } from "@bmesh/react";
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from "react";
import { catalogText } from "./catalog-text";
import { defaultFilterMessages } from "./filter-messages";

export interface BMeshColumnMenuProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  defaultOpen?: boolean;
}

const COLUMN_MENU_KEYS = [
  "open",
  "sortAsc",
  "sortDesc",
  "clearSort",
  "clearAllSorts",
  "pinStart",
  "pinEnd",
  "unpin",
  "hide",
  "autosize",
] as const;

type ColumnMenuKey = (typeof COLUMN_MENU_KEYS)[number];

export const columnMenuMessageFallbacks = Object.fromEntries(
  COLUMN_MENU_KEYS.map((key) => {
    const value = defaultMessages[`bmesh.columnMenu.${key}`];
    if (typeof value !== "string") throw new Error(`Expected string message for ${key}`);
    return [key, value] as const;
  }),
) as Record<ColumnMenuKey, string>;

const readLabel = <TRow,>(
  context: ColumnHeaderSlotContext<TRow>,
  key: keyof typeof columnMenuMessageFallbacks,
): string => context.messages(`bmesh.columnMenu.${key}`, columnMenuMessageFallbacks[key]);

const interpolateLabel = (template: string, label: string): string =>
  template.replaceAll("{label}", label);

const readColumnActionLabel = <TRow,>(
  context: ColumnHeaderSlotContext<TRow>,
  key: "column.groupBy" | "column.ungroup",
): string => interpolateLabel(context.messages(key, defaultFilterMessages[key]), context.label);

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
    if (event.button !== 0 && event.button !== -1) return;
    invoke();
  };
  const handleMouseDown = (event: MouseEvent<HTMLElement>) => {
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
      onMouseDown={handleMouseDown}
      onPointerUp={handlePointerUp}
      onKeyDown={handleKeyDown}
    >
      {children}
    </Menu.Item>
  );
};

export const BMeshColumnMenu = <TRow,>({ context, defaultOpen }: BMeshColumnMenuProps<TRow>) => {
  const rootProps = defaultOpen === undefined ? { modal: false } : { defaultOpen, modal: false };

  return (
    <Menu.Root {...rootProps}>
      <Menu.Trigger
        type="button"
        aria-label={catalogText(context.messages, "bmesh.columnMenu.ariaLabel", {
          menu: readLabel(context, "open"),
          label: context.label,
        })}
        data-bmesh-column-menu-trigger=""
      >
        {readLabel(context, "open")}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start">
          <Menu.Popup data-bmesh-column-menu="">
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
            {context.canGroup ? (
              <>
                <Menu.Separator />
                {context.grouped ? (
                  <MenuActionItem onAction={context.actions.ungroup}>
                    {readColumnActionLabel(context, "column.ungroup")}
                  </MenuActionItem>
                ) : (
                  <MenuActionItem onAction={context.actions.groupBy}>
                    {readColumnActionLabel(context, "column.groupBy")}
                  </MenuActionItem>
                )}
              </>
            ) : null}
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

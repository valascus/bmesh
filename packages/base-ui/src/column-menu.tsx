import { DirectionProvider } from "@base-ui/react/direction-provider";
import { Menu } from "@base-ui/react/menu";
import { defaultMessages, type AdapterResult } from "@bmesh/core";
import {
  canMoveColumn,
  columnWidthFacts,
  focusColumnHeader,
  isSystemColumn,
  listColumns,
  moveColumn,
  neighbourOf,
  resizeColumn,
  showColumn,
  useGridAnnouncer,
  type ColumnHeaderSlotContext,
  type ColumnWidthOptions,
  useGridSelector,
} from "@bmesh/react";
import type { ReactNode } from "react";
import { catalogText } from "./catalog-text";
import { HiddenColumnItems } from "./column-insert";
import { LateTrigger } from "./late-trigger";
import { useHeaderMenu, type Direction } from "./use-header-menu";

export interface BMeshColumnMenuProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  defaultOpen?: boolean;
  /** Limits and step of Narrower and Wider. Default 40 to 1,000 px, 20 px a step. */
  width?: ColumnWidthOptions;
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

/** For an app that reads the messages itself. */
export const columnMenuMessageFallbacks = /* @__PURE__ */ Object.fromEntries(
  /* @__PURE__ */ COLUMN_MENU_KEYS.map((key) => {
    const value = defaultMessages[`bmesh.columnMenu.${key}`];
    if (typeof value !== "string") throw new Error(`Expected string message for ${key}`);
    return [key, value] as const;
  }),
) as Record<ColumnMenuKey, string>;

const readLabel = <TRow,>(context: ColumnHeaderSlotContext<TRow>, key: ColumnMenuKey): string =>
  catalogText(context.messages, `bmesh.columnMenu.${key}`);

const MenuActionItem = ({
  children,
  disabled = false,
  closeOnClick = true,
  onAction,
}: {
  children: ReactNode;
  disabled?: boolean;
  closeOnClick?: boolean;
  onAction: () => void;
}) => (
  <Menu.Item disabled={disabled} closeOnClick={closeOnClick} onClick={onAction}>
    {children}
  </Menu.Item>
);

/** The items: mounted, and computed, only while the menu is open. */
const ColumnMenuItems = <TRow,>({
  context,
  width: widthOptions,
  direction,
  leave,
}: Pick<BMeshColumnMenuProps<TRow>, "context" | "width"> & {
  direction: Direction;
  leave: () => Element | null;
}) => {
  // Reads the api in render; the header renders this again with every change of the columns.
  "use no memo";
  const { api, column, label } = context;
  const { id } = column;
  const announce = useGridAnnouncer();
  const entry = listColumns(api).find((candidate) => candidate.id === id);
  const { width, narrower, wider } = columnWidthFacts(api, id, widthOptions);
  const text = (
    key: Parameters<typeof catalogText>[1],
    params?: Readonly<Record<string, string | number>>,
  ) => catalogText(context.messages, key, params);

  /** An act that closes the menu: says what it did, and focuses the header cell it leaves. */
  const act = (
    run: () => AdapterResult<void>,
    said: Parameters<typeof catalogText>[1] | (() => string),
    focusId: string | undefined = id,
  ) => {
    const root = leave();
    const result = run();
    if (!result.ok) announce(result.error.message);
    else announce(typeof said === "string" ? text(said, { label }) : said());
    if (focusId !== undefined) focusColumnHeader(api, root, focusId);
  };
  /** Left and right are those of the screen. */
  const move = (side: "left" | "right") => {
    const step = (side === "left") === (direction === "ltr") ? -1 : 1;
    return {
      disabled: !canMoveColumn(api, id, step),
      onAction: () =>
        act(
          () => moveColumn(api, id, step),
          () => {
            // Here a column moves among the visible ones; the chooser counts all of its list.
            const shown = listColumns(api).filter((candidate) => candidate.visible);
            return text("bmesh.columnMenu.moved", {
              label,
              position: shown.findIndex((candidate) => candidate.id === id) + 1,
              count: shown.length,
            });
          },
        ),
    };
  };
  const resize = (step: -1 | 1) => () => {
    const result = resizeColumn(api, id, step, widthOptions);
    announce(
      result.ok
        ? text("bmesh.columns.width", { label, width: columnWidthFacts(api, id).width })
        : result.error.message,
    );
  };

  return (
    <>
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
              {catalogText(context.messages, "column.ungroup", { label: context.label })}
            </MenuActionItem>
          ) : (
            <MenuActionItem onAction={context.actions.groupBy}>
              {catalogText(context.messages, "column.groupBy", { label: context.label })}
            </MenuActionItem>
          )}
        </>
      ) : null}
      <Menu.Separator />
      <MenuActionItem {...move("left")}>{text("bmesh.columnMenu.moveLeft")}</MenuActionItem>
      <MenuActionItem {...move("right")}>{text("bmesh.columnMenu.moveRight")}</MenuActionItem>
      <MenuActionItem
        disabled={entry?.zone === "start"}
        onAction={() => act(context.actions.pinStart, "bmesh.columns.pinnedStart")}
      >
        {readLabel(context, "pinStart")}
      </MenuActionItem>
      <MenuActionItem
        disabled={entry?.zone === "end"}
        onAction={() => act(context.actions.pinEnd, "bmesh.columns.pinnedEnd")}
      >
        {readLabel(context, "pinEnd")}
      </MenuActionItem>
      <MenuActionItem
        disabled={entry?.zone === "main" || entry?.pinnedByDefinition === true}
        onAction={() => act(context.actions.unpin, "bmesh.columns.unpinned")}
      >
        {entry?.pinnedByDefinition && entry.zone !== "main"
          ? text("bmesh.columnMenu.unpinFixed")
          : readLabel(context, "unpin")}
      </MenuActionItem>
      <Menu.Separator />
      <MenuActionItem disabled={narrower === width} closeOnClick={false} onAction={resize(-1)}>
        {text("bmesh.columnMenu.narrower")}
      </MenuActionItem>
      <MenuActionItem disabled={wider === width} closeOnClick={false} onAction={resize(1)}>
        {text("bmesh.columnMenu.wider")}
      </MenuActionItem>
      <div data-bmesh-column-width="" role="presentation">
        {text("bmesh.columnMenu.width", { width })}
      </div>
      <MenuActionItem onAction={context.actions.autosize}>
        {readLabel(context, "autosize")}
      </MenuActionItem>
      <Menu.Separator />
      <Menu.SubmenuRoot>
        <Menu.SubmenuTrigger>{text("bmesh.columns.insert", { label })}</Menu.SubmenuTrigger>
        <Menu.Portal container={context.portalContainer}>
          <Menu.Positioner>
            <Menu.Popup data-bmesh-column-menu="" dir={direction} finalFocus={false}>
              <HiddenColumnItems context={context} leave={leave} />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.SubmenuRoot>
      <MenuActionItem
        disabled={!context.canHide || entry?.alwaysShown === true}
        onAction={() =>
          act(() => showColumn(api, id, false), "bmesh.columns.hidden", neighbourOf(api, id))
        }
      >
        {entry?.shownForItems
          ? text("bmesh.columnMenu.shownForItems")
          : column.kind === "schema" && column.column.lockVisible
            ? text("bmesh.columnMenu.alwaysShown")
            : readLabel(context, "hide")}
      </MenuActionItem>
    </>
  );
};

/**
 * The menu of a column header (R-PRO-25 to R-PRO-27). Alt+ArrowDown on the header cell opens it, and
 * the focus goes back to the header cell. A system column has none.
 */
export const BMeshColumnMenu = <TRow,>({
  context,
  defaultOpen = false,
  width,
}: BMeshColumnMenuProps<TRow>) => {
  const { triggerRef, direction, onOpenChange, leave, finalFocus } = useHeaderMenu();
  const { api, column } = context;
  const isFiltered = useGridSelector(
    api,
    () => api.getSnapshot().columnFilters?.[column.id] !== undefined,
  );
  if (isSystemColumn(column)) return null;

  return (
    <LateTrigger
      ref={triggerRef}
      popup="menu"
      isOpen={defaultOpen}
      aria-label={catalogText(
        context.messages,
        isFiltered ? "bmesh.columnMenu.filtered" : "bmesh.columnMenu.ariaLabel",
        { menu: readLabel(context, "open"), label: context.label },
      )}
      data-bmesh-column-menu-trigger=""
      data-bmesh-filtered={isFiltered ? "" : undefined}
      root={(trigger) => (
        <DirectionProvider direction={direction}>
          <Menu.Root defaultOpen={defaultOpen} modal={false} onOpenChange={onOpenChange}>
            <Menu.Trigger {...trigger} />
            <Menu.Portal container={context.portalContainer}>
              <Menu.Positioner side="bottom" align="start">
                <Menu.Popup data-bmesh-column-menu="" dir={direction} finalFocus={finalFocus}>
                  <ColumnMenuItems
                    context={context}
                    direction={direction}
                    leave={leave}
                    {...(width && { width })}
                  />
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </DirectionProvider>
      )}
    >
      {readLabel(context, "open")}
    </LateTrigger>
  );
};

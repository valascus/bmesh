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
} from "@bmesh/react";
import { useRef, useState, type ReactNode } from "react";
import { catalogText } from "./catalog-text";
import { HiddenColumnItems } from "./column-insert";
import { directionOf, type Direction } from "./direction";
import { defaultFilterMessages } from "./filter-messages";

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
  rootOf,
}: Pick<BMeshColumnMenuProps<TRow>, "context" | "width"> & {
  direction: Direction;
  rootOf: () => Element | null;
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
    const root = rootOf();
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
            const shown = listColumns(api).filter((candidate) => candidate.visible);
            return text("bmesh.columns.moved", {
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
        {readLabel(context, "unpin")}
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
              <HiddenColumnItems context={context} rootOf={rootOf} />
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
        {column.kind === "schema" && column.column.lockVisible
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
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [direction, setDirection] = useState<Direction>("ltr");
  if (isSystemColumn(context.column)) return null;

  return (
    <DirectionProvider direction={direction}>
      <Menu.Root
        defaultOpen={defaultOpen}
        modal={false}
        onOpenChange={(open) => {
          if (open) setDirection(directionOf(triggerRef.current));
        }}
      >
        <Menu.Trigger
          ref={triggerRef}
          type="button"
          aria-label={catalogText(context.messages, "bmesh.columnMenu.ariaLabel", {
            menu: readLabel(context, "open"),
            label: context.label,
          })}
          data-bmesh-column-menu-trigger=""
        >
          {readLabel(context, "open")}
        </Menu.Trigger>
        <Menu.Portal container={context.portalContainer}>
          <Menu.Positioner side="bottom" align="start">
            <Menu.Popup
              data-bmesh-column-menu=""
              dir={direction}
              finalFocus={() => triggerRef.current?.closest<HTMLElement>('[role="columnheader"]')}
            >
              <ColumnMenuItems
                context={context}
                direction={direction}
                rootOf={() => triggerRef.current?.closest(".bmesh-root") ?? null}
                {...(width && { width })}
              />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </DirectionProvider>
  );
};

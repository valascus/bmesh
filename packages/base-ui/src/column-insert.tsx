import { Menu } from "@base-ui/react/menu";
import {
  focusColumnHeader,
  insertColumnAfter,
  isSystemColumn,
  listColumns,
  useGridAnnouncer,
  type ColumnHeaderSlotContext,
} from "@bmesh/react";
import { useRef, useState } from "react";
import { catalogText } from "./catalog-text";
import { directionOf, type Direction } from "./direction";

/** The hidden columns as menu items; one that is chosen appears after the column of the header. */
export const HiddenColumnItems = <TRow,>({
  context,
  rootOf,
}: {
  context: ColumnHeaderSlotContext<TRow>;
  rootOf: () => Element | null;
}) => {
  // Reads the api in render; it is mounted while its menu is open.
  "use no memo";
  const { api, column, messages } = context;
  const announce = useGridAnnouncer();
  const hidden = listColumns(api).filter((entry) => !entry.visible);
  if (hidden.length === 0) {
    return <Menu.Item disabled>{catalogText(messages, "bmesh.columns.allShown")}</Menu.Item>;
  }
  return hidden.map(({ id, label }) => (
    <Menu.Item
      key={id}
      onClick={() => {
        const root = rootOf();
        const result = insertColumnAfter(api, column.id, id);
        announce(
          result.ok
            ? catalogText(messages, "bmesh.columns.shown", { label })
            : result.error.message,
        );
        focusColumnHeader(api, root, result.ok ? id : column.id);
      }}
    >
      {label}
    </Menu.Item>
  ));
};

export interface BMeshColumnInsertProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
}

/**
 * The "+" at the edge of a header (R-PRO-25): the hidden columns, inserted after this one. With the
 * keyboard the same list is in the column menu.
 */
export const BMeshColumnInsert = <TRow,>({ context }: BMeshColumnInsertProps<TRow>) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [direction, setDirection] = useState<Direction>("ltr");
  if (isSystemColumn(context.column)) return null;
  return (
    <Menu.Root
      modal={false}
      onOpenChange={(open) => {
        if (open) setDirection(directionOf(triggerRef.current));
      }}
    >
      <Menu.Trigger
        ref={triggerRef}
        type="button"
        aria-label={catalogText(context.messages, "bmesh.columns.insert", { label: context.label })}
        data-bmesh-column-insert-trigger=""
      >
        +
      </Menu.Trigger>
      <Menu.Portal container={context.portalContainer}>
        <Menu.Positioner side="bottom" align="end">
          <Menu.Popup
            data-bmesh-column-menu=""
            dir={direction}
            finalFocus={() => triggerRef.current?.closest<HTMLElement>('[role="columnheader"]')}
          >
            <HiddenColumnItems
              context={context}
              rootOf={() => triggerRef.current?.closest(".bmesh-root") ?? null}
            />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};

import { resolveRowActionState } from "@bmesh/core";
import { formatGridMessage } from "@bmesh/core/internal";
import { useContext, useState, type ReactNode } from "react";
import { gridOptionsOf } from "../hooks/grid-options";
import { readMessage } from "../i18n/read-message";
import type { CellRendererProps } from "../types/react-column-overlay";
import { actionKeys, RowActions, type ActionsCellProps } from "./actions-cell";
import { actionsOf } from "../columns/column-facts";
import { BodyContext, type BodyContextValue } from "./body/virtual-row";

type Slot<TRow> = Parameters<NonNullable<ActionsCellProps<TRow>["renderKebab"]>>[0];

/** The buttons, or with more than `displayMax` a menu of them. A function: all of it is new each time. */
const drawActions = <TRow,>(
  { actions, run, isPending }: Slot<TRow>,
  { row, ctx: { gridApi, messages, locale } }: CellRendererProps<TRow>,
  rowName: string,
  displayMax: number,
  open: boolean,
  setOpen: (open: boolean) => void,
): ReactNode => {
  const isMenu = actions.length > displayMax;
  const closeMenu = () => setOpen(false);
  const asked = { gridApi, refresh: () => void gridApi.refresh(), closeMenu };
  const onKeyDown = actionKeys(closeMenu);
  const buttons = actions.map((action) => {
    const { disabled } = resolveRowActionState(action, row, asked);
    const reason = disabled ? action.disabledReason?.(row, asked) : undefined;
    const isBusy = isPending(action.id);
    const tone = action.tone ? ` bmesh-cell-tone-${action.tone}` : "";
    return (
      <button
        key={action.id}
        type="button"
        role={isMenu ? "menuitem" : undefined}
        className={isMenu ? undefined : `bmesh-action-button${tone}`}
        data-bmesh-action-id={action.id}
        // With a reason it can still be focused: `title` is its tooltip and its description.
        disabled={isBusy || (disabled && !reason)}
        aria-disabled={reason ? true : undefined}
        aria-busy={isBusy || undefined}
        aria-label={isMenu ? undefined : `${action.label}: ${rowName}`}
        title={reason}
        onKeyDown={onKeyDown}
        onClick={() => {
          // What the option says can change without a change of the row: then this is still grey.
          if (disabled && resolveRowActionState(action, row, asked).disabled) return;
          closeMenu();
          run(action);
        }}
      >
        {action.label}
      </button>
    );
  });
  if (!isMenu) return buttons;
  const label = formatGridMessage(messages, "bmesh.actions.moreFor", locale, { rowName });
  return (
    <>
      <button
        type="button"
        className="bmesh-actions-kebab"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={onKeyDown}
        onClick={() => setOpen(!open)}
      >
        &#8942;
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={label}
          className="bmesh-actions-kebab-menu"
          popover="auto"
          onToggle={(event) => setOpen(event.newState === "open")}
        >
          {buttons}
        </div>
      ) : null}
    </>
  );
};

/** `RowActions` asks for a text only when it draws the menu itself, and here it never does. */
const noText = (): string => "";

const ActionsWithReasons = <TRow,>(props: CellRendererProps<TRow>) => {
  const { row, rowId, column, ctx } = props;
  const body = useContext(BodyContext) as BodyContextValue<TRow> | null;
  const [open, setOpen] = useState(false);
  const rowName =
    gridOptionsOf(ctx.gridApi).get("interaction")?.rowName?.(row) ??
    readMessage(ctx.messages, "grid.rowNameFallback", "item without a reference");
  return (
    <RowActions
      api={ctx.gridApi}
      row={row}
      rowId={rowId}
      actions={actionsOf(column) ?? []}
      displayMax={-1} // so that it always asks `renderKebab`
      renderKebab={(slot) =>
        drawActions(slot, props, rowName, body?.actionsDisplayMax ?? 2, open, setOpen)
      }
      format={noText}
      {...(body?.requestConfirm ? { requestConfirm: body.requestConfirm } : {})}
    />
  );
};

/**
 * `renderCell` of an actions column: the same buttons and row menu, and one that is not available says
 * why (`RowAction.disabledReason`). It can be focused; a click asks once more, and does nothing if the answer
 * is the same. The arrow keys move between them.
 */
export const renderRowActions = <TRow,>(props: CellRendererProps<TRow>): ReactNode => (
  <ActionsWithReasons {...props} />
);

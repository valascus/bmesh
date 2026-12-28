import { useMemo, useReducer, useRef, useState, type KeyboardEvent } from "react";
import type { ActionContext, GridApi, MessageParams, RowAction } from "@bmesh/core";
import type { GridMessageKey } from "@bmesh/core/internal";
import { resolveRowActionState } from "@bmesh/core";
import { useOwnMessages } from "../i18n/use-grid-messages";
import { createActionRunner } from "../interactions/action-runner";
import { runRowActionWithConfirm, type RequestConfirm } from "../interactions/run-row-action";

export interface ActionsCellProps<TRow> {
  api: GridApi<TRow>;
  row: TRow;
  rowId: string;
  actions: readonly RowAction<TRow>[];
  displayMax: number;
  /**
   * Optional neutral kebab slot. When omitted, a bare disclosure button is rendered so the
   * headless shell works with zero optional packages.
   */
  renderKebab?: (props: {
    actions: readonly RowAction<TRow>[];
    run: (action: RowAction<TRow>) => void;
    isPending: (actionId: string) => boolean;
  }) => React.ReactNode;
  /** `requiresConfirm` actions await this, and do not run without it. Returns the user's choice. */
  requestConfirm?: RequestConfirm<TRow>;
  /**
   * The row's accessible name (R-PRO-14): inline buttons are labelled "{Label}: {rowName}" and the
   * kebab trigger "More actions: {rowName}", so a screen-reader user can tell the rows' identical
   * buttons apart. Omitted: the bare label.
   */
  rowName?: string | undefined;
}

/**
 * The keys of an action: the arrows go round those of the cell (the grid gives them to the focused control),
 * and Escape closes the menu, whose focus the grid takes back to the cell.
 */
export const actionKeys =
  (closeMenu: () => void) =>
  (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape") closeMenu();
    // With another key they belong to the browser: Alt+Left and Cmd+Left go back.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    const button = event.currentTarget;
    const forward = getComputedStyle(button).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
    const step = event.key === "ArrowDown" || event.key === forward ? 1 : -1;
    const all = [
      ...button
        .closest(".bmesh-actions-cell")!
        .querySelectorAll<HTMLElement>("button:not([disabled])"),
    ];
    all.at((all.indexOf(button) + step) % all.length)!.focus();
  };

/** The cell of a grid: its row knows the words already, and one listener per row is one per scroll frame. */
export const RowActions = <TRow,>({
  api,
  row,
  rowId,
  actions,
  displayMax,
  renderKebab,
  requestConfirm,
  rowName,
  format,
  menuRef,
}: ActionsCellProps<TRow> & {
  menuRef?: (menu: HTMLElement | null) => void;
  format: (key: GridMessageKey, params?: MessageParams) => string;
}) => {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [open, setOpen] = useState(false);
  // Actions whose confirm dialog is currently open but not yet resolved. The runner only tracks
  // pending state once onClick is invoked (after confirm), so a separate guard is needed to stop a
  // second click from opening a second dialog.
  const confirmingRef = useRef<Set<string>>(new Set());
  const runner = useMemo(() => createActionRunner<TRow>({ api, onPendingChange: bump }), [api]);
  const closeMenu = () => setOpen(false);
  const onKeyDown = actionKeys(closeMenu);
  const ctx: ActionContext<TRow> = { gridApi: api, refresh: () => api.refresh(), closeMenu };
  const visible = actions.filter((action) => resolveRowActionState(action, row, ctx).visible);
  const run = (action: RowAction<TRow>, from?: Element) => {
    runRowActionWithConfirm({
      runner,
      action,
      row,
      rowId,
      closeMenu,
      requestConfirm,
      confirming: confirmingRef.current,
      from,
      // A row that is not of the grid, as `ActionsCell` may show one, is not looked up.
      ...(api.getRow?.(rowId) === undefined ? {} : { api }),
    });
  };

  /** A button of the row, or with `isItem` one of the kebab menu. */
  const renderButton = (action: RowAction<TRow>, isItem?: boolean) => {
    const { disabled } = resolveRowActionState(action, row, ctx);
    const pending = runner.isPending(action.id);
    return (
      <button
        key={action.id}
        type="button"
        role={isItem ? "menuitem" : undefined}
        className={
          isItem
            ? undefined
            : `bmesh-action-button${action.tone ? ` bmesh-cell-tone-${action.tone}` : ""}`
        }
        data-bmesh-action-id={action.id}
        disabled={disabled || pending}
        aria-busy={pending || undefined}
        aria-label={isItem || rowName === undefined ? undefined : `${action.label}: ${rowName}`}
        onKeyDown={onKeyDown}
        onClick={({ currentTarget }) => run(action, currentTarget)}
      >
        {action.label}
      </button>
    );
  };

  if (visible.length <= displayMax) {
    return (
      <div className="bmesh-actions-cell">{visible.map((action) => renderButton(action))}</div>
    );
  }

  if (renderKebab) {
    return (
      <div className="bmesh-actions-cell">
        {renderKebab({
          actions: visible,
          run: (action) => run(action),
          isPending: runner.isPending,
        })}
      </div>
    );
  }

  const label = format(rowName === undefined ? "bmesh.actions.more" : "bmesh.actions.moreFor", {
    rowName: rowName!,
  });
  return (
    <div className="bmesh-actions-cell">
      <button
        type="button"
        className="bmesh-actions-kebab"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onKeyDown={onKeyDown}
        onClick={() => setOpen((value) => !value)}
      >
        &#8942;
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          className="bmesh-actions-kebab-menu"
          popover="auto" // the grid shows it (focus-controller.ts), the browser closes it
          onToggle={(event) => setOpen(event.newState === "open")}
        >
          {visible.map((action) => renderButton(action, true))}
        </div>
      )}
    </div>
  );
};

/** Outside of a grid too, where nothing else shows the menu. */
const showMenu = (menu: HTMLElement | null): void => menu?.showPopover?.();

export const ActionsCell = <TRow,>(props: ActionsCellProps<TRow>) => (
  <RowActions {...props} format={useOwnMessages<TRow>(props.api)} menuRef={showMenu} />
);

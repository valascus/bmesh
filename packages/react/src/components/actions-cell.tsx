import { useMemo, useReducer, useRef, useState } from "react";
import type { ActionContext, GridApi, GridMessageKey, MessageParams, RowAction } from "@bmesh/core";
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
  /** When supplied, `requiresConfirm` actions await this before running. Returns user's choice. */
  requestConfirm?: RequestConfirm<TRow>;
  /**
   * The row's accessible name (R-PRO-14): inline buttons are labelled "{Label}: {rowName}" and the
   * kebab trigger "More actions: {rowName}", so a screen-reader user can tell the rows' identical
   * buttons apart. Omitted: the bare label.
   */
  rowName?: string | undefined;
}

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
}: ActionsCellProps<TRow> & {
  format: (key: GridMessageKey, params?: MessageParams) => string;
}) => {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [open, setOpen] = useState(false);
  // Actions whose confirm dialog is currently open but not yet resolved. The runner only tracks
  // pending state once onClick is invoked (after confirm), so a separate guard is needed to stop a
  // second click from opening a second dialog.
  const confirmingRef = useRef<Set<string>>(new Set());
  const runner = useMemo(
    () => createActionRunner<TRow>({ api, onPendingChange: () => bump() }),
    [api],
  );
  const ctx: ActionContext<TRow> = useMemo(
    () => ({ gridApi: api, refresh: () => api.refresh(), closeMenu: () => setOpen(false) }),
    [api],
  );
  const visible = actions.filter((action) => resolveRowActionState(action, row, ctx).visible);
  const run = (action: RowAction<TRow>) => {
    runRowActionWithConfirm({
      runner,
      action,
      row,
      rowId,
      closeMenu: () => setOpen(false),
      requestConfirm,
      confirming: confirmingRef.current,
    });
  };

  const renderButton = (action: RowAction<TRow>) => {
    const { disabled } = resolveRowActionState(action, row, ctx);
    const pending = runner.isPending(action.id);
    return (
      <button
        key={action.id}
        type="button"
        className={`bmesh-action-button${action.tone ? ` bmesh-cell-tone-${action.tone}` : ""}`}
        data-bmesh-action-id={action.id}
        disabled={disabled || pending}
        aria-busy={pending ? "true" : undefined}
        aria-label={rowName === undefined ? undefined : `${action.label}: ${rowName}`}
        onClick={() => run(action)}
      >
        {action.label}
      </button>
    );
  };

  if (visible.length <= displayMax) {
    return <div className="bmesh-actions-cell">{visible.map(renderButton)}</div>;
  }

  if (renderKebab) {
    return (
      <div className="bmesh-actions-cell">
        {renderKebab({ actions: visible, run, isPending: (id) => runner.isPending(id) })}
      </div>
    );
  }

  return (
    <div className="bmesh-actions-cell">
      <button
        type="button"
        className="bmesh-actions-kebab"
        aria-label={
          rowName === undefined
            ? format("bmesh.actions.more")
            : format("bmesh.actions.moreFor", { rowName })
        }
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        &#8942;
      </button>
      {open ? (
        <div role="menu" className="bmesh-actions-kebab-menu">
          {visible.map((action) => {
            const { disabled } = resolveRowActionState(action, row, ctx);
            return (
              <button
                key={action.id}
                type="button"
                role="menuitem"
                data-bmesh-action-id={action.id}
                disabled={disabled || runner.isPending(action.id)}
                aria-busy={runner.isPending(action.id) ? "true" : undefined}
                onClick={() => run(action)}
              >
                {action.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};

export const ActionsCell = <TRow,>(props: ActionsCellProps<TRow>) => (
  <RowActions {...props} format={useOwnMessages<TRow>(props.api)} />
);

/**
 * Child (tree) rows (master plan §8.7, R-PRO-28): the chevron cell of the tree column and the one
 * status row standing for lines that are loading, failed or absent.
 */
import type { CSSProperties, ReactNode } from "react";
import type { BMeshMessages, ChildRenderRow, GridApi, TreeInfo } from "@bmesh/core";
import { formatGridMessage } from "@bmesh/core/internal";
import { gridOptionsOf } from "../../hooks/grid-options";
import type { BMeshSlots } from "../../types/bmesh-props";

export interface TreeCellInput<TRow> {
  readonly api: GridApi<TRow>;
  readonly rowId: string;
  /** Set on a parent row; `"line"` on a child row, `"none"` on a row without lines. */
  readonly tree: TreeInfo | "line" | "none";
  readonly locale: string | undefined;
  readonly messages: BMeshMessages | undefined;
}

export const renderChevron = <TRow,>({
  api,
  rowId,
  tree,
  locale,
  messages,
}: TreeCellInput<TRow>): ReactNode => {
  if (tree === "line") return null;
  if (tree === "none") return <span className="bmesh-tree-spacer" />;
  return (
    <button
      type="button"
      tabIndex={-1}
      className="bmesh-tree-toggle"
      data-bmesh-group-toggle=""
      data-bmesh-tree-toggle=""
      aria-expanded={tree.expanded}
      aria-label={formatGridMessage(
        messages,
        tree.expanded ? "bmesh.tree.hide" : "bmesh.tree.show",
        locale ?? "en-US",
        {
          count: tree.count,
          label:
            gridOptionsOf(api)
              .get("interaction")
              ?.rowName?.(api.getRow(rowId) as TRow) ?? rowId,
        },
      )}
      onClick={() => void api.toggleChildren(rowId)}
    >
      <span aria-hidden="true">{tree.expanded ? "▾" : "▸"}</span>
    </button>
  );
};

export interface ChildStatusRowProps<TRow> {
  readonly api: GridApi<TRow>;
  /** With `status` set. */
  readonly row: ChildRenderRow<TRow>;
  readonly ariaRowIndex: number;
  readonly columnId: string | undefined;
  readonly colSpan: number;
  readonly style: CSSProperties;
  readonly locale: string | undefined;
  readonly messages: BMeshMessages | undefined;
  readonly render: BMeshSlots<TRow>["renderChildRowsStatus"] | undefined;
}

export const ChildStatusRow = <TRow,>({
  api,
  row: { rowId, parentRowId: parentId, status, level },
  ariaRowIndex,
  columnId,
  colSpan,
  style,
  locale,
  messages,
  render,
}: ChildStatusRowProps<TRow>) => {
  const text = (key: Parameters<typeof formatGridMessage>[1]) =>
    formatGridMessage(messages, key, locale ?? "en-US");
  const retry = () => void api.retryChildren(parentId);
  return (
    <div className="bmesh-row-positioner" style={style}>
      <div
        role="row"
        tabIndex={-1}
        aria-rowindex={ariaRowIndex}
        aria-level={level + 1}
        aria-busy={status === "loading" ? true : undefined}
        data-bmesh-row-id={rowId}
        data-bmesh-child-status={status}
        className="bmesh-row bmesh-child-row"
      >
        <div
          role="gridcell"
          tabIndex={-1}
          aria-colindex={1}
          aria-colspan={colSpan}
          className="bmesh-cell bmesh-child-status"
          data-bmesh-group-cell=""
          data-bmesh-column-id={columnId}
        >
          {render !== undefined && (status === "loading" || status === "error") ? (
            render({ parentId, status, retry })
          ) : status === "error" ? (
            <>
              <span role="alert">{text("bmesh.tree.error")}</span>
              <button type="button" tabIndex={-1} onClick={retry}>
                {text("bmesh.state.retry")}
              </button>
            </>
          ) : (
            text(status === "loading" ? "bmesh.tree.loading" : "bmesh.tree.empty")
          )}
        </div>
      </div>
    </div>
  );
};

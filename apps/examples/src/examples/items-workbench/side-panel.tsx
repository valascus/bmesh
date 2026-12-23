import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { interactionOf, type GridApi } from "@bmesh/core";
import { StatusCell } from "@bmesh/finance";
import { formatAmount, formatDay, STATUS } from "./columns";
import type { Item } from "./data";

/**
 * The height of the page header, also after it wraps: the panel starts below it. Only the open panel asks: in
 * the page, the height that came after the mount rendered every list once more before its first rows.
 */
const useHeightOf = (ref: RefObject<HTMLElement | null>): number => {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // Now too, so that the panel is painted at its place.
    setHeight(element.offsetHeight);
    const observer = new ResizeObserver(() => setHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return height;
};

const fieldsOf = (item: Item): readonly (readonly [string, string | null | undefined])[] => [
  ["Side", item.side],
  ["Amount", `${formatAmount(item)} ${item.currency}`],
  ["Transaction Date", formatDay(item.transactionDate)],
  ["Value Date", formatDay(item.valueDate)],
  ["Account", item.account],
  ["Item Type", item.itemType],
  ["Created On", formatDay(item.createdOn)],
  ["Case ID", item.caseId],
  ["Matching Rule", item.matchingRule],
  ["Matched By", item.matchedBy],
  ...(item.side === "Bank"
    ? ([
        ["Counterparty", item.counterparty],
        ["Bank Reference", item.bankReference],
      ] as const)
    : ([
        ["GL Code", item.glCode],
        ["Journal", item.journal],
      ] as const)),
  ["Notes", item.noteText || "No notes"],
];

/**
 * The open row of a grid. Its data is the grid's, so an update of the row shows here too. Close and
 * Escape give the focus back to the row.
 *
 * TODO(P8 `trackOpenRow`): close it when the row is gone. The grid has no event for that yet, so the
 * panel keeps the last state of a row that left the list.
 */
export const SidePanel = ({
  api,
  rowId,
  header,
}: {
  api: GridApi<Item>;
  rowId: string;
  /** The header of the page. */
  header: RefObject<HTMLElement | null>;
}) => {
  const top = useHeightOf(header);
  const host = interactionOf(api);
  const item = useSyncExternalStore(api.subscribe, () => host.getOpenRowData());
  const ref = useRef<HTMLElement>(null);
  if (!item) return null;
  const close = (): void => {
    host.setOpenRow(undefined);
    if (ref.current?.contains(document.activeElement)) api.focusCell(rowId);
  };
  return (
    <aside
      ref={ref}
      className="iw-panel"
      aria-label="Item details"
      style={{ insetBlockStart: top }}
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
      }}
    >
      <header>
        <h2>{item.reference || "Item without a reference"}</h2>
        <button type="button" onClick={close}>
          Close
        </button>
      </header>
      <p>{item.description}</p>
      <StatusCell value={item.status} values={STATUS} />
      <dl>
        {fieldsOf(item).map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>{value || "–"}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
};

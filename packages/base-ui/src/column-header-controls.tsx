import type { ColumnFilterSlotContext, ColumnHeaderSlotContext } from "@hbfs-grid/react";
import { BGridColumnFilterControl } from "./column-filter-control";
import { BGridColumnMenu } from "./column-menu";

export interface BGridColumnHeaderControlsProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  filterContext?: ColumnFilterSlotContext<TRow>;
}

export const BGridColumnHeaderControls = <TRow,>({
  context,
  filterContext,
}: BGridColumnHeaderControlsProps<TRow>) => (
  <>
    <BGridColumnMenu context={context} />
    {filterContext ? <BGridColumnFilterControl context={filterContext} /> : null}
  </>
);

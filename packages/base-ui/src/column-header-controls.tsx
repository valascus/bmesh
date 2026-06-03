import type { ColumnFilterSlotContext, ColumnHeaderSlotContext } from "@hbfs-grid/react";
import { HBFSGridColumnFilterControl } from "./column-filter-control";
import { HBFSGridColumnMenu } from "./column-menu";

export interface HBFSGridColumnHeaderControlsProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  filterContext?: ColumnFilterSlotContext<TRow>;
}

export const HBFSGridColumnHeaderControls = <TRow,>({
  context,
  filterContext,
}: HBFSGridColumnHeaderControlsProps<TRow>) => (
  <>
    <HBFSGridColumnMenu context={context} />
    {filterContext ? <HBFSGridColumnFilterControl context={filterContext} /> : null}
  </>
);

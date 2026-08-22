import type { ColumnFilterSlotContext, ColumnHeaderSlotContext } from "@bmesh/react";
import { BMeshColumnFilterControl } from "./column-filter-control";
import { BMeshColumnMenu } from "./column-menu";

export interface BMeshColumnHeaderControlsProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  filterContext?: ColumnFilterSlotContext<TRow>;
}

export const BMeshColumnHeaderControls = <TRow,>({
  context,
  filterContext,
}: BMeshColumnHeaderControlsProps<TRow>) => (
  <>
    <BMeshColumnMenu context={context} />
    {filterContext ? <BMeshColumnFilterControl context={filterContext} /> : null}
  </>
);

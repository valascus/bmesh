import type { ColumnFilterSlotContext, ColumnHeaderSlotContext } from "@bmesh/react";
import { BMeshColumnFilterControl } from "./column-filter-control";
import { BMeshColumnInsert } from "./column-insert";
import { BMeshColumnMenu } from "./column-menu";

export interface BMeshColumnHeaderControlsProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
  filterContext?: ColumnFilterSlotContext<TRow>;
  /** Adds the "+" that inserts a hidden column after this one. Default: no "+". */
  insert?: boolean;
}

export const BMeshColumnHeaderControls = <TRow,>({
  context,
  filterContext,
  insert = false,
}: BMeshColumnHeaderControlsProps<TRow>) => (
  <>
    <BMeshColumnMenu context={context} />
    {filterContext ? <BMeshColumnFilterControl context={filterContext} /> : null}
    {insert ? <BMeshColumnInsert context={context} /> : null}
  </>
);

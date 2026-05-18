import type { ColumnHeaderSlotContext } from "@bgrid/react";
import { BGridColumnMenu } from "./column-menu";

export interface BGridColumnHeaderControlsProps<TRow> {
  context: ColumnHeaderSlotContext<TRow>;
}

export const BGridColumnHeaderControls = <TRow,>({
  context,
}: BGridColumnHeaderControlsProps<TRow>) => <BGridColumnMenu context={context} />;

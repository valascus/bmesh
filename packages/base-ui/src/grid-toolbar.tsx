import { BGridToolbar, type BGridToolbarProps } from "@hbfs-grid/react";
import { DefaultFilterChipBar } from "./filter-chip-bar";

export type DefaultBGridToolbarProps<TRow> = Pick<BGridToolbarProps<TRow>, "api" | "renderEnd">;

export const DefaultBGridToolbar = <TRow,>({ api, renderEnd }: DefaultBGridToolbarProps<TRow>) => {
  const props: BGridToolbarProps<TRow> = {
    api,
    renderStart: (context) => <DefaultFilterChipBar context={context} />,
  };
  if (renderEnd) props.renderEnd = renderEnd;
  return <BGridToolbar {...props} />;
};

import { HBFSGridToolbar, type HBFSGridToolbarProps } from "@hbfs-grid/react";
import { DefaultFilterChipBar } from "./filter-chip-bar";

export type DefaultHBFSGridToolbarProps<TRow> = Pick<
  HBFSGridToolbarProps<TRow>,
  "api" | "renderEnd"
>;

export const DefaultHBFSGridToolbar = <TRow,>({
  api,
  renderEnd,
}: DefaultHBFSGridToolbarProps<TRow>) => {
  const props: HBFSGridToolbarProps<TRow> = {
    api,
    renderStart: (context) => <DefaultFilterChipBar context={context} />,
  };
  if (renderEnd) props.renderEnd = renderEnd;
  return <HBFSGridToolbar {...props} />;
};

import { BMeshToolbar, type BMeshToolbarProps } from "@bmesh/react";
import { DefaultFilterChipBar } from "./filter-chip-bar";

export type DefaultBMeshToolbarProps<TRow> = Pick<BMeshToolbarProps<TRow>, "api" | "renderEnd">;

export const DefaultBMeshToolbar = <TRow,>({ api, renderEnd }: DefaultBMeshToolbarProps<TRow>) => {
  const props: BMeshToolbarProps<TRow> = {
    api,
    renderStart: (context) => <DefaultFilterChipBar context={context} />,
  };
  if (renderEnd) props.renderEnd = renderEnd;
  return <BMeshToolbar {...props} />;
};

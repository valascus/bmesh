import type { GridApi } from "@bgrid/core";
import { BGridProvider } from "../hooks/use-grid-api-context";
import { useGridApi } from "../hooks/use-grid-api";
import type { BGridProps } from "../types/bgrid-props";
import { GridView } from "./grid-view";

export const BGrid = <TRow,>(props: BGridProps<TRow>) => {
  if ("api" in props && props.api) {
    return <BGridControlled {...props} />;
  }
  return <BGridInline {...(props as Extract<BGridProps<TRow>, { adapter: unknown }>)} />;
};

const BGridControlled = <TRow,>(props: Extract<BGridProps<TRow>, { api: GridApi<TRow> }>) => {
  const customRenderers = props.customRenderers ?? {};
  return (
    <BGridProvider value={{ api: props.api, customRenderers } as never}>
      <GridView api={props.api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BGridProvider>
  );
};

const BGridInline = <TRow,>(props: Extract<BGridProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>(props);
  const customRenderers = props.customRenderers ?? {};
  return (
    <BGridProvider value={{ api, customRenderers } as never}>
      <GridView api={api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BGridProvider>
  );
};

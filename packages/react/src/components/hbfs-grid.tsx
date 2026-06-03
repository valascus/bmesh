import type { GridApi } from "@hbfs-grid/core";
import { BGridProvider } from "../hooks/use-grid-api-context";
import { useGridApi } from "../hooks/use-grid-api";
import type { BGridProps, CustomRendererRegistry } from "../types/hbfs-grid-props";
import { GridView } from "./grid-view";

const EMPTY_CUSTOM_RENDERERS = Object.freeze({}) as CustomRendererRegistry<never>;

export const BGrid = <TRow,>(props: BGridProps<TRow>) => {
  if ("api" in props && props.api) {
    return <BGridControlled {...props} />;
  }
  return <BGridInline {...(props as Extract<BGridProps<TRow>, { adapter: unknown }>)} />;
};

const BGridControlled = <TRow,>(props: Extract<BGridProps<TRow>, { api: GridApi<TRow> }>) => {
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  return (
    <BGridProvider value={{ api: props.api, customRenderers } as never}>
      <GridView api={props.api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BGridProvider>
  );
};

const BGridInline = <TRow,>(props: Extract<BGridProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>({ ...props, detailRows: props.renderDetail !== undefined });
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  return (
    <BGridProvider value={{ api, customRenderers } as never}>
      <GridView api={api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BGridProvider>
  );
};

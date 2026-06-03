import type { GridApi } from "@hbfs-grid/core";
import { HBFSGridProvider } from "../hooks/use-grid-api-context";
import { useGridApi } from "../hooks/use-grid-api";
import type { HBFSGridProps, CustomRendererRegistry } from "../types/hbfs-grid-props";
import { GridView } from "./grid-view";

const EMPTY_CUSTOM_RENDERERS = Object.freeze({}) as CustomRendererRegistry<never>;

export const HBFSGrid = <TRow,>(props: HBFSGridProps<TRow>) => {
  if ("api" in props && props.api) {
    return <HBFSGridControlled {...props} />;
  }
  return <HBFSGridInline {...(props as Extract<HBFSGridProps<TRow>, { adapter: unknown }>)} />;
};

const HBFSGridControlled = <TRow,>(props: Extract<HBFSGridProps<TRow>, { api: GridApi<TRow> }>) => {
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  return (
    <HBFSGridProvider value={{ api: props.api, customRenderers } as never}>
      <GridView api={props.api} slots={props} prefetchColumns={props.prefetchColumns} />
    </HBFSGridProvider>
  );
};

const HBFSGridInline = <TRow,>(props: Extract<HBFSGridProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>({ ...props, detailRows: props.renderDetail !== undefined });
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  return (
    <HBFSGridProvider value={{ api, customRenderers } as never}>
      <GridView api={api} slots={props} prefetchColumns={props.prefetchColumns} />
    </HBFSGridProvider>
  );
};

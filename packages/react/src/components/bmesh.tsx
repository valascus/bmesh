import type { GridApi } from "@bmesh/core";
import { BMeshProvider } from "../hooks/use-grid-api-context";
import { useGridApi } from "../hooks/use-grid-api";
import type { BMeshProps, CustomRendererRegistry } from "../types/bmesh-props";
import { GridView } from "./grid-view";

const EMPTY_CUSTOM_RENDERERS = Object.freeze({}) as CustomRendererRegistry<never>;

export const BMesh = <TRow,>(props: BMeshProps<TRow>) => {
  if ("api" in props && props.api) {
    return <BMeshControlled {...props} />;
  }
  return <BMeshInline {...(props as Extract<BMeshProps<TRow>, { adapter: unknown }>)} />;
};

const BMeshControlled = <TRow,>(props: Extract<BMeshProps<TRow>, { api: GridApi<TRow> }>) => {
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  return (
    <BMeshProvider value={{ api: props.api, customRenderers } as never}>
      <GridView api={props.api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BMeshProvider>
  );
};

const BMeshInline = <TRow,>(props: Extract<BMeshProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>({ ...props, detailRows: props.renderDetail !== undefined });
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  return (
    <BMeshProvider value={{ api, customRenderers } as never}>
      <GridView api={api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BMeshProvider>
  );
};

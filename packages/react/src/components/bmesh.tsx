import { useMemo } from "react";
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
  // A stable context value: a parent re-render must not re-render every context consumer.
  const context = useMemo(
    () => ({ api: props.api, customRenderers }),
    [props.api, customRenderers],
  );
  return (
    <BMeshProvider value={context as never}>
      <GridView api={props.api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BMeshProvider>
  );
};

const BMeshInline = <TRow,>(props: Extract<BMeshProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>({ ...props, detailRows: props.renderDetail !== undefined });
  const customRenderers =
    props.customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  const context = useMemo(() => ({ api, customRenderers }), [api, customRenderers]);
  return (
    <BMeshProvider value={context as never}>
      <GridView api={api} slots={props} prefetchColumns={props.prefetchColumns} />
    </BMeshProvider>
  );
};

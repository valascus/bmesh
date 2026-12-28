/**
 * The one-piece `<BMesh>` (master plan §7.8, D-14): built on the parts as
 * Root > [toolbar] > Grid > Header/Body/[Footer] > [Overlay]. `aria-*` go to Grid.
 */
import type { ReactElement } from "react";
import type { GridApi } from "@bmesh/core";
import { useGridApi } from "../hooks/use-grid-api";
import { useGridEvent } from "../hooks/use-grid-event";
import type { BMeshChromeProps, BMeshProps } from "../types/bmesh-props";
import { BMeshParts, type BMeshGridProps, type BMeshHeaderProps } from "./parts";

const BMeshComposed = <TRow,>({
  api,
  props,
}: {
  api: GridApi<TRow>;
  props: BMeshChromeProps<TRow>;
}): ReactElement => {
  // What is left are the slots of the Body, and options of `useGridApi` that it does not read.
  const {
    toolbar,
    footer,
    overlay,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    renderColumnHeaderControls,
    renderColumnFilterControl,
    onRowClick,
    onSelectionChange,
    className,
    style,
    ...body
  } = props;
  useGridEvent(api, "rowClick", onRowClick);
  useGridEvent(api, "selectionChange", onSelectionChange);
  const gridAria = { "aria-label": ariaLabel, "aria-labelledby": ariaLabelledBy };
  const header = { renderColumnHeaderControls, renderColumnFilterControl };
  return (
    <BMeshParts.Root api={api} className={className} style={style}>
      {toolbar}
      <BMeshParts.Grid {...(gridAria as Omit<BMeshGridProps, "children">)}>
        <BMeshParts.Header<TRow> {...(header as BMeshHeaderProps<TRow>)} />
        <BMeshParts.Body<TRow> {...body} />
        {typeof footer === "string" ? (
          <BMeshParts.Footer<TRow> mode={footer} />
        ) : typeof footer === "function" ? (
          <BMeshParts.Footer<TRow> renderFooter={footer} />
        ) : (
          footer
        )}
      </BMeshParts.Grid>
      {overlay === undefined ? null : <BMeshParts.Overlay>{overlay}</BMeshParts.Overlay>}
    </BMeshParts.Root>
  );
};

const BMeshInline = <TRow,>(props: Extract<BMeshProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>({ ...props, detailRows: props.renderDetail !== undefined });
  return <BMeshComposed api={api} props={props} />;
};

const BMeshOnePiece = <TRow,>(props: BMeshProps<TRow>): ReactElement => {
  if ("api" in props && props.api) return <BMeshComposed api={props.api} props={props} />;
  return <BMeshInline {...(props as Extract<BMeshProps<TRow>, { adapter: unknown }>)} />;
};

/** `<BMesh>` plus the compound parts `BMesh.Root` … `BMesh.Overlay`. */
export const BMesh = /*#__PURE__*/ Object.assign(BMeshOnePiece, BMeshParts);

/**
 * The one-piece `<BMesh>` (master plan §7.8, D-14): built on the parts as
 * Root > [toolbar] > Grid > Header/Body/[Footer] > [Overlay]. `aria-*` go to Grid.
 */
import type { ReactElement } from "react";
import type { GridApi } from "@bmesh/core";
import { useGridApi } from "../hooks/use-grid-api";
import type { BMeshChromeProps, BMeshProps } from "../types/bmesh-props";
import { BMeshParts } from "./parts";

const BMeshComposed = <TRow,>({
  api,
  props,
}: {
  api: GridApi<TRow>;
  props: BMeshChromeProps<TRow>;
}): ReactElement => {
  const {
    toolbar,
    footer,
    overlay,
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    renderColumnHeaderControls,
    renderColumnFilterControl,
    customRenderers,
    prefetchColumns,
    renderLoading,
    renderError,
    renderEmpty,
    renderBanner,
    renderGroupRow,
    renderChildRowsStatus,
    renderDetail,
    detailRowEstimatedHeight,
    detailRowMinHeight,
    detailRowMaxHeight,
    actionsDisplayMax,
    requestConfirm,
  } = props;
  const gridAria = {
    ...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {}),
    ...(ariaLabelledBy !== undefined ? { "aria-labelledby": ariaLabelledBy } : {}),
  };
  const bodyProps = {
    customRenderers,
    prefetchColumns,
    renderLoading,
    renderError,
    renderEmpty,
    renderBanner,
    renderGroupRow,
    renderChildRowsStatus,
    renderDetail,
    detailRowEstimatedHeight,
    detailRowMinHeight,
    detailRowMaxHeight,
    actionsDisplayMax,
    requestConfirm,
  };
  // Drop undefined slots so `exactOptionalPropertyTypes` holds and Body sees only what was given.
  const definedBodyProps = Object.fromEntries(
    Object.entries(bodyProps).filter(([, value]) => value !== undefined),
  );
  const headerProps = {
    ...(renderColumnHeaderControls ? { renderColumnHeaderControls } : {}),
    ...(renderColumnFilterControl ? { renderColumnFilterControl } : {}),
  };
  return (
    <BMeshParts.Root api={api}>
      {toolbar}
      <BMeshParts.Grid {...gridAria}>
        <BMeshParts.Header<TRow> {...headerProps} />
        <BMeshParts.Body<TRow> {...definedBodyProps} />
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

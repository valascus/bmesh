import { useEffect, useMemo, useRef, useState } from "react";
import {
  BMeshBulkToolbar,
  BMeshColumnFilterControl,
  BMeshColumnHeaderControls,
  BMeshConfirmDialog,
  BMeshContextMenu,
  BMeshExportMenu,
  BMeshSelectAllBanner,
  DefaultFilterChipBar,
} from "@bmesh/base-ui";
import {
  BMesh,
  BMeshToolbar,
  useConfirmDialogState,
  useContextMenuState,
  useGridApi,
  useSelectionBanner,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
} from "@bmesh/react";
import "./styles";
import {
  bulkActions,
  columns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  rowActions,
  sampleRows,
  type Row,
} from "./fixtures";
import { ExampleShell, GridFrame, visuallyHiddenLiveStyle } from "./example-shell";

/**
 * Batteries-included: the finished-product demo that mounts the full `@bmesh/base-ui` control
 * suite on top of the `@bmesh/themes` stylesheets. Unlike the deliberately minimal `basic`
 * (the themes visual-regression target), this is the entry the manifest's `batteries-basic` id
 * points at, so the default route ("/") shows a grid with every battery wired:
 *
 *  - `BMeshToolbar` with the filter chip bar (`renderStart`) and bulk toolbar (`renderEnd`),
 *  - a top-level `BMeshExportMenu` (CSV + Print),
 *  - the `BMeshSelectAllBanner` (escalate the loaded selection to all-matching),
 *  - per-column header controls (`BMeshColumnHeaderControls` — the ⋮ column menu) plus the
 *    per-column filter popover (`BMeshColumnFilterControl`),
 *  - the right-click / keyboard `BMeshContextMenu` and the `BMeshConfirmDialog` wired to
 *    `useConfirmDialogState().request` so the confirm flow works for destructive actions.
 */
export const BatteriesExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({ adapter, getRowId });

  const { menu, close } = useContextMenuState(api);
  // Pass `api` so the dialog auto-dismisses (and warns) if the target row is deleted while open.
  const confirm = useConfirmDialogState(api);
  const selectionBanner = useSelectionBanner(api);
  const [liveMessage, setLiveMessage] = useState("");
  const resolveRowActions = useMemo(() => () => rowActions, []);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell
      title="bmesh — batteries-included"
      toolbarExtras={<BMeshExportMenu api={api} fileName="rows" />}
    >
      <BMeshToolbar
        api={api}
        bulkActions={bulkActions}
        requestConfirm={confirm.request}
        onAnnounce={setLiveMessage}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
        renderEnd={(context) => <BMeshBulkToolbar context={context} />}
      />
      <BMeshSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <BMesh
          api={api}
          requestConfirm={confirm.request}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <BMeshColumnHeaderControls context={context} />
          )}
          renderColumnFilterControl={(context: ColumnFilterSlotContext<Row>) => (
            <BMeshColumnFilterControl context={context} />
          )}
        />
      </GridFrame>
      {menu ? (
        <BMeshContextMenu
          api={api}
          menu={menu}
          close={close}
          resolveRowActions={resolveRowActions}
          requestConfirm={confirm.request}
        />
      ) : null}
      <BMeshConfirmDialog state={confirm} />
      <div aria-live="polite" style={visuallyHiddenLiveStyle}>
        {liveMessage}
      </div>
    </ExampleShell>
  );
};

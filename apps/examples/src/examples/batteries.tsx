import { useEffect, useMemo, useRef, useState } from "react";
import {
  HBFSGridBulkToolbar,
  HBFSGridColumnFilterControl,
  HBFSGridColumnHeaderControls,
  HBFSGridConfirmDialog,
  HBFSGridContextMenu,
  HBFSGridExportMenu,
  HBFSGridSelectAllBanner,
  DefaultFilterChipBar,
} from "@hbfs-grid/base-ui";
import {
  HBFSGrid,
  HBFSGridToolbar,
  useConfirmDialogState,
  useContextMenuState,
  useGridApi,
  useSelectionBanner,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
} from "@hbfs-grid/react";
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
 * Batteries-included: the finished-product demo that mounts the full `@hbfs-grid/base-ui` control
 * suite on top of the `@hbfs-grid/themes` stylesheets. Unlike the deliberately minimal `basic`
 * (the themes visual-regression target), this is the entry the manifest's `batteries-basic` id
 * points at, so the default route ("/") shows a grid with every battery wired:
 *
 *  - `HBFSGridToolbar` with the filter chip bar (`renderStart`) and bulk toolbar (`renderEnd`),
 *  - a top-level `HBFSGridExportMenu` (CSV + Print),
 *  - the `HBFSGridSelectAllBanner` (escalate the loaded selection to all-matching),
 *  - per-column header controls (`HBFSGridColumnHeaderControls` — the ⋮ column menu) plus the
 *    per-column filter popover (`HBFSGridColumnFilterControl`),
 *  - the right-click / keyboard `HBFSGridContextMenu` and the `HBFSGridConfirmDialog` wired to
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
      title="hbfs-grid — batteries-included"
      toolbarExtras={<HBFSGridExportMenu api={api} fileName="rows" />}
    >
      <HBFSGridToolbar
        api={api}
        bulkActions={bulkActions}
        onAnnounce={setLiveMessage}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
        renderEnd={(context) => <HBFSGridBulkToolbar context={context} />}
      />
      <HBFSGridSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <HBFSGrid
          api={api}
          requestConfirm={confirm.request}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <HBFSGridColumnHeaderControls context={context} />
          )}
          renderColumnFilterControl={(context: ColumnFilterSlotContext<Row>) => (
            <HBFSGridColumnFilterControl context={context} />
          )}
        />
      </GridFrame>
      {menu ? (
        <HBFSGridContextMenu
          api={api}
          menu={menu}
          close={close}
          resolveRowActions={resolveRowActions}
          requestConfirm={confirm.request}
        />
      ) : null}
      <HBFSGridConfirmDialog state={confirm} />
      <div aria-live="polite" style={visuallyHiddenLiveStyle}>
        {liveMessage}
      </div>
    </ExampleShell>
  );
};

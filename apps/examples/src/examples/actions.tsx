import { useEffect, useMemo, useRef, useState } from "react";
import {
  BGridBulkToolbar,
  BGridConfirmDialog,
  BGridContextMenu,
  BGridSelectAllBanner,
  DefaultFilterChipBar,
} from "@hbfs-grid/base-ui";
import {
  BGrid,
  BGridToolbar,
  useConfirmDialogState,
  useContextMenuState,
  useGridApi,
  useSelectionBanner,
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
 * Actions: the actions column + right-click/keyboard context menu + bulk toolbar + a confirm
 * dialog wired to `useConfirmDialogState().request`, plus the GridToolbar. Selecting a row and
 * running a bulk action, and the requiresConfirm flow, are exercised by hbfs-grid-actions.spec.
 */
export const ActionsExample = () => {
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
    <ExampleShell title="hbfs-grid — actions, context menu & bulk">
      <BGridToolbar
        api={api}
        bulkActions={bulkActions}
        onAnnounce={setLiveMessage}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
        renderEnd={(context) => <BGridBulkToolbar context={context} />}
      />
      <BGridSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <BGrid api={api} requestConfirm={confirm.request} />
      </GridFrame>
      {menu ? (
        <BGridContextMenu
          api={api}
          menu={menu}
          close={close}
          resolveRowActions={resolveRowActions}
          requestConfirm={confirm.request}
        />
      ) : null}
      <BGridConfirmDialog state={confirm} />
      <div aria-live="polite" style={visuallyHiddenLiveStyle}>
        {liveMessage}
      </div>
    </ExampleShell>
  );
};

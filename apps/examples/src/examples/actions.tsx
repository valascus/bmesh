import { useEffect, useMemo, useRef, useState } from "react";
import {
  BMeshBulkToolbar,
  BMeshConfirmDialog,
  BMeshContextMenu,
  BMeshSelectAllBanner,
  DefaultFilterChipBar,
} from "@bmesh/base-ui";
import type { BulkAction } from "@bmesh/core";
import {
  BMesh,
  BMeshToolbar,
  useConfirmDialogState,
  useContextMenuState,
  useGridApi,
  useSelectionBanner,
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

const allBulkActions: readonly BulkAction<Row>[] = [
  ...bulkActions,
  {
    id: "archive",
    label: "Archive",
    scope: "bulk",
    tone: "danger",
    requiresConfirm: true,
    onClick: (selection) => {
      // eslint-disable-next-line no-console
      console.info(`Archiving ${selection.include.size} rows`);
    },
  },
];

/**
 * Actions: the actions column + right-click/keyboard context menu + bulk toolbar + a confirm
 * dialog wired to `useConfirmDialogState().request`, plus the GridToolbar. Selecting a row and
 * running a bulk action, and the requiresConfirm flow, are exercised by bmesh-actions.spec.
 */
export const ActionsExample = () => {
  // The account column ellipsises (`truncate`), so the delegated tooltip has something to show.
  const [adapter] = useState(() =>
    makeAdapter({
      rows: sampleRows,
      columns: columns.map((column) =>
        column.id === "account" ? { ...column, truncate: true } : column,
      ),
    }),
  );
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  // `rowName` labels the row actions "{Label}: {rowName}" (R-PRO-14, T-A11Y-05).
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    interaction: { rowName: (row: Row) => row.account },
  });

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
    <ExampleShell title="bmesh — actions, context menu & bulk">
      <BMeshToolbar
        api={api}
        bulkActions={allBulkActions}
        requestConfirm={confirm.request}
        onAnnounce={setLiveMessage}
        renderStart={(context) => <DefaultFilterChipBar context={context} />}
        renderEnd={(context) => <BMeshBulkToolbar context={context} />}
      />
      <BMeshSelectAllBanner context={selectionBanner} />
      <GridFrame>
        <BMesh aria-label="Accounts" api={api} requestConfirm={confirm.request} />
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

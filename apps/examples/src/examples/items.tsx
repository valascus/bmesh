import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  BMeshBulkToolbar,
  BMeshColumnHeaderControls,
  BMeshContextMenu,
  DefaultFilterChipBar,
} from "@bmesh/base-ui";
import { interactionOf, type DensityValue, type LookLines, type LookValue } from "@bmesh/core";
import {
  BMesh,
  BMeshToolbar,
  useContextMenuState,
  useGridApi,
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
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

const itemColumns = columns.map((column) =>
  column.id === "account" ? { ...column, truncate: true } : column,
);

/**
 * The Items page skeleton (master plan P2): a `BMesh.Root` composed from its parts, with a toolbar,
 * filter chips and a bulk bar outside the Grid, a banner row under the header, runtime density and
 * look, and an app-owned panel for the open row. The T-PX reference specs and T-A11Y-08 run on it.
 */
export const ItemsExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns: itemColumns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const [density, setDensity] = useState<DensityValue>();
  // What a grid looks like without the option.
  const [look, setLook] = useState<LookValue>({ banded: true, lines: "all" });
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    interaction: { rowClick: "open", rowName: (row: Row) => row.account },
    ...(density === undefined ? {} : { density }),
    look,
  });

  const { menu, close } = useContextMenuState(api);

  // The panel is app UI (§8.17.4): Close and Escape give the focus back to the row.
  const host = interactionOf(api);
  const openRowId = useSyncExternalStore(
    (listener) => host.subscribeOpenRow(listener),
    () => host.getOpenRow(),
  );
  const closePanel = () => {
    if (openRowId === undefined) return;
    host.setOpenRow(undefined);
    api.focusCell(openRowId);
  };

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell
      title="bmesh — items"
      toolbarExtras={
        <>
          <label>
            Rows{" "}
            <select
              aria-label="Row height"
              value={density?.rowHeight ?? ""}
              onChange={(event) => setDensity({ rowHeight: Number(event.currentTarget.value) })}
            >
              <option value="" disabled>
                Default
              </option>
              <option value="28">Compact</option>
              <option value="36">Standard</option>
              <option value="44">Relaxed</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={look.banded}
              onChange={(event) => setLook({ ...look, banded: event.currentTarget.checked })}
            />{" "}
            Banded rows
          </label>
          <label>
            Lines{" "}
            <select
              value={look.lines}
              onChange={(event) =>
                setLook({ ...look, lines: event.currentTarget.value as LookLines })
              }
            >
              <option value="horizontal">Horizontal</option>
              <option value="all">All</option>
              <option value="none">None</option>
            </select>
          </label>
          <div
            data-testid="item-panel"
            onKeyDown={(event) => {
              if (event.key === "Escape") closePanel();
            }}
          >
            {openRowId === undefined ? (
              "No item open"
            ) : (
              <>
                Open item: {api.getFormattedCellValue(openRowId, "account")}{" "}
                <button type="button" onClick={closePanel}>
                  Close
                </button>
              </>
            )}
          </div>
        </>
      }
    >
      <GridFrame>
        <BMesh.Root api={api}>
          <BMeshToolbar
            api={api}
            bulkActions={bulkActions}
            renderStart={(context) => <DefaultFilterChipBar context={context} />}
            renderEnd={(context) => <BMeshBulkToolbar context={context} />}
          />
          <BMesh.Grid aria-label="Items">
            <BMesh.Header
              renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
                <BMeshColumnHeaderControls context={context} />
              )}
            />
            <BMesh.Body
              actionsDisplayMax={1}
              requestConfirm={confirmInPage}
              renderBanner={() => <button type="button">Refresh items</button>}
            />
            <BMesh.Footer />
          </BMesh.Grid>
        </BMesh.Root>
      </GridFrame>
      {menu ? (
        <BMeshContextMenu
          api={api}
          menu={menu}
          close={close}
          resolveRowActions={() => rowActions}
          requestConfirm={confirmInPage}
        />
      ) : null}
    </ExampleShell>
  );
};

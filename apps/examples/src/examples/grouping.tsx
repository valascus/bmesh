import { useEffect, useRef, useState } from "react";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { BMesh, useGridApi, type ColumnHeaderSlotContext } from "@bmesh/react";
import "./styles";
import {
  columns,
  getRowId,
  installDevGlobals,
  makeAdapter,
  pinnedBottomRows,
  pinnedTopRows,
  sampleRows,
  type Row,
  confirmInPage,
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Grouping: grouping enabled via the column menu plus an aggregation summary (sum of amount) and
 * pinned summary rows top/bottom. bmesh-grouping.spec groups by Status from the column menu,
 * expands the group, and asserts pinned summary rows are present.
 */
export const GroupingExample = () => {
  const [adapter] = useState(() => makeAdapter({ rows: sampleRows, columns }));
  const rowsRef = useRef<readonly Row[]>(sampleRows);
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    pinnedTop: pinnedTopRows,
    pinnedBottom: pinnedBottomRows,
  });

  useEffect(() => {
    api.setAggregations([{ function: "sum", field: "amount", as: "amount" }]);
  }, [api]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api, adapter, rowsRef);
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — grouping & aggregation">
      <GridFrame>
        <BMesh
          aria-label="Accounts"
          requestConfirm={confirmInPage}
          api={api}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <BMeshColumnHeaderControls context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};

import { useEffect, useRef, useState } from "react";
import { HBFSGridColumnHeaderControls } from "@hbfs-grid/base-ui";
import { HBFSGrid, useGridApi, type ColumnHeaderSlotContext } from "@hbfs-grid/react";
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
} from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Grouping: grouping enabled via the column menu plus an aggregation summary (sum of amount) and
 * pinned summary rows top/bottom. hbfs-grid-grouping.spec groups by Status from the column menu,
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
    <ExampleShell title="hbfs-grid — grouping & aggregation">
      <GridFrame>
        <HBFSGrid
          api={api}
          renderColumnHeaderControls={(context: ColumnHeaderSlotContext<Row>) => (
            <HBFSGridColumnHeaderControls context={context} />
          )}
        />
      </GridFrame>
    </ExampleShell>
  );
};

import { useEffect, useState } from "react";
import { childRows, err, gridError, ok, type Adapter, type ColumnDef } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";
import { getRowId, installDevGlobals, makeAdapter, makeRows, type Row } from "./fixtures";
import { ExampleShell, GridFrame } from "./example-shell";

type Line = Row & { childCount?: number };

const columns: readonly ColumnDef<Line>[] = [
  { id: "account", field: "account", header: "Account", type: "string", width: 260 },
  { id: "amount", field: "amount", header: "Amount", type: "number", width: 140 },
];

/** Every second row is split into three lines; the last line takes the remainder (R-PRO-51). */
const rows: readonly Line[] = makeRows(200).map((row, index) =>
  index % 2 === 0 ? { ...row, amount: 100 + index, childCount: 3 } : row,
);

const linesOf = (parent: Line): Line[] => {
  const cents = Math.round(parent.amount * 100);
  const share = Math.trunc(cents / 3);
  return [0, 1, 2].map((i) => ({
    ...parent,
    id: `${parent.id}/${i + 1}`,
    account: `${parent.account} line ${i + 1}`,
    amount: (i === 2 ? cents - share * 2 : share) / 100,
    childCount: 0,
  }));
};

/** The in-memory adapter plus `getChildren`. The first request for row 2 fails, to show Retry. */
const makeSplitAdapter = (): Adapter<Line> => {
  let failed = false;
  return Object.assign(makeAdapter({ rows: [...rows], columns: [...columns] as never }), {
    getChildren: async (parentId: string) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (parentId === "2" && !failed) {
        failed = true;
        return err(gridError("network", "Simulated failure"));
      }
      const parent = rows.find((row) => row.id === parentId);
      return ok(parent === undefined ? [] : linesOf(parent));
    },
  }) as unknown as Adapter<Line>;
};

/** Child rows are opt-in: without this option the grid shows none. */
const lines = childRows();

export const ChildRowsExample = () => {
  const [adapter] = useState(makeSplitAdapter);
  const api = useGridApi<Line>({ adapter, getRowId, childRows: lines });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return installDevGlobals(api as never, adapter as never, { current: rows });
  }, [api, adapter]);

  return (
    <ExampleShell title="bmesh — child rows">
      <GridFrame>
        <BMesh api={api} aria-label="Split items" />
      </GridFrame>
    </ExampleShell>
  );
};

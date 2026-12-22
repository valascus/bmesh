/**
 * A grid inside the detail row of another one, both with child rows. The query string sets `dir`,
 * `zoom` and an app renderer (`render`), for bmesh-nested-grids.spec.ts.
 */
import { useEffect, useState } from "react";
import { InMemoryAdapter, childRows, ok } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import "./styles";

const query = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
const ids = Array.from({ length: 30 }, (_, i) => `c${i}`);
type Row = { id: string; childCount?: number } & Record<string, unknown>;
const make = (id: string, childCount = 0): Row => ({
  id,
  childCount,
  ...Object.fromEntries(ids.map((c) => [c, `${c} ${id}`])),
});
const Grid = ({ name, nested }: { name: string; nested?: boolean }) => {
  const [adapter] = useState(() =>
    Object.assign(
      new InMemoryAdapter<Row>({
        rows: Array.from({ length: nested ? 200 : 6 }, (_, i) =>
          make(`${name}${i}`, i % 2 === 0 ? 2 : 0),
        ),
        columns: ids.map((id) => ({ id, field: id, type: "string", width: 120 })) as never,
        getRowId: (r: Row) => r.id,
      }),
      { getChildren: async (id: string) => ok([make(`${id}x1`), make(`${id}x2`)]) },
    ),
  );
  const api = useGridApi<Row>({
    adapter: adapter as never,
    getRowId: (r: Row) => r.id,
    detailRows: true,
    childRows: childRows(),
    ...(query.has("render")
      ? { columns: [{ id: "c3", renderCell: ({ rowId }: { rowId: string }) => <i>{rowId}</i> }] }
      : {}),
  } as never);
  useEffect(() => {
    (window as never as Record<string, unknown>)[name] = api;
  }, [api, name]);
  return (
    <div
      className={`frame-${name}`}
      style={{ width: nested ? 700 : 500, height: nested ? 480 : 180, display: "flex" }}
    >
      <BMesh
        api={api as never}
        aria-label={name}
        {...(nested
          ? { renderDetail: () => <Grid name="inner" />, detailRowEstimatedHeight: 200 }
          : {})}
      />
    </div>
  );
};
export const NestedGridsExample = () => (
  <div dir={query.get("dir") ?? "ltr"} style={{ zoom: query.get("zoom") ?? "1" }}>
    <Grid name="outer" nested />
  </div>
);

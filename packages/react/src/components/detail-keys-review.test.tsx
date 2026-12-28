// @vitest-environment happy-dom
/** What the review of the keys in a detail row found. */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi } from "../hooks/use-grid-api";
import { BMesh } from "./bmesh";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  name: string;
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", width: 80 },
  { id: "name", field: "name", type: "string", width: 120 },
];
const rowsOf = (prefix: string): Item[] =>
  [1, 2, 3].map((n) => ({ id: `${prefix}${n}`, name: `Name ${n}` }));

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
});

const apis: Record<string, GridApi<Item>> = {};
const Grid = ({ name, detail }: { name: string; detail?: () => React.ReactNode }) => {
  const api = useGridApi<Item>({
    adapter: new InMemoryAdapter<Item>({ rows: rowsOf(name), columns, getRowId: (row) => row.id }),
    getRowId: (row) => row.id,
    ...(detail && { detailRows: true }),
  });
  apis[name] ??= api;
  return (
    <BMesh
      api={api}
      aria-label={name}
      {...(detail && { renderDetail: detail, detailRowMaxHeight: 400 })}
    />
  );
};

const settle = () => act(async () => settleReal(80));

it("Ctrl+C on a plain element in a detail row does not copy the cells of the grid", async () => {
  const view = render(
    <Grid
      name="outer"
      detail={() => (
        <div data-plain="" tabIndex={0}>
          plain
        </div>
      )}
    />,
  );
  await settle();
  const outer = apis.outer!;
  act(
    () => void (outer as GridApi<Item> & { toggleDetail(id: string): void }).toggleDetail("outer1"),
  );
  await settle();
  act(() => void outer.focusCell("outer2", "name"));
  await settle();
  const element = view.container.querySelector<HTMLElement>("[data-plain]")!;
  act(() => element.focus());
  // The browser asks with a `copy` event, since no key was taken. Taken here: the grid wrote its cell.
  let isLeftAlone = true;
  act(() => {
    isLeftAlone = fireEvent.copy(element);
  });
  expect(isLeftAlone).toBe(true);
});

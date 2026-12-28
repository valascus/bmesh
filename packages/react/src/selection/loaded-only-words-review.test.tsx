// @vitest-environment happy-dom
/** What the review of the words for "select all" found. */
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { InMemoryAdapter, querySurface, type Adapter, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi } from "../hooks/use-grid-api";
import { selectionColumn } from "./selection-column";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  name: string;
}
let viewport: ViewportStub;
beforeAll(() => (viewport = stubViewportSize()));
afterAll(() => viewport.restore());
afterEach(cleanup);

it("does not speak of a search when it is the params that stand in the way", async () => {
  const inner = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 500 }, (_, i) => ({ id: `r${i}`, name: `Item ${i}` })),
    columns: [{ id: "name", field: "name", type: "string" }],
    getRowId: (row) => row.id,
  });
  const adapter: Adapter<Row> = {
    capabilities: { ...inner.capabilities, params: true } as never,
    columns: inner.columns,
    getRows: ({ params: _, ...query }, ctx) => inner.getRows(query, ctx),
  };
  let api!: GridApi<Row>;
  const App = () => {
    api = useGridApi<Row>({
      adapter,
      getRowId: (row) => row.id,
      querySurface: querySurface(),
      columns: [selectionColumn<Row>()],
    });
    return <BMesh api={api} aria-label="Items" />;
  };
  const { container } = render(<App />);
  await act(async () => settleReal(100));
  await act(async () => {
    expect(api.setParams({ entityId: 1 }).ok).toBe(true);
  });
  await act(async () => settleReal(500));
  const box = container.querySelector<HTMLInputElement>(
    '[role="columnheader"] input[type="checkbox"]',
  )!;
  expect(box.getAttribute("aria-label")).toBe("Select the loaded rows");
  expect(box.title).not.toMatch(/search/);
});

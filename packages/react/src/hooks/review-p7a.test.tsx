// @vitest-environment happy-dom
/** Adversarial review of P7 (a): a page that sets its scope slot from an effect. */
import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { InMemoryAdapter, querySurface, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { settleReal, testGetRowId, testRows, type TestRow } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";
import { useGridSelector } from "./use-grid-selector";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let viewportStub: ViewportStub;
beforeEach(() => {
  viewportStub = stubViewportSize();
});
afterEach(() => {
  cleanup();
  viewportStub.restore();
});

let renders = 0;
const Page = ({ adapter }: { adapter: InMemoryAdapter<TestRow> }) => {
  const api: GridApi<TestRow> = useGridApi<TestRow>({
    adapter,
    getRowId: testGetRowId,
    querySurface: querySurface(),
  });
  renders += 1;
  const active = useGridSelector(api, (s) => s.filterSlots);
  // The usual way to pass a page filter down: an object made during render.
  const scope = { kind: "predicate", predicate: { field: "id", op: "eq", value: "4" } } as const;
  useEffect(() => {
    if (renders < 60) api.setFilterSlot("scope", scope as never);
  }, [api, scope]);
  return (
    <div data-slots={Object.keys(active).length}>
      <BMesh api={api} />
    </div>
  );
};

it("X1 the same slot set from an effect settles", async () => {
  const adapter = new InMemoryAdapter<TestRow>({
    rows: testRows,
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: testGetRowId,
  });
  render(<Page adapter={adapter} />);
  await act(async () => settleReal(80));
  console.log("X1 renders", renders);
  expect(renders).toBeLessThan(10);
});

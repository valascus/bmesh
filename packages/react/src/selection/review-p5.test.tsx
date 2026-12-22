/** Reproductions of the P5 review, React side: each test states the intended behaviour and fails today. */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  toggleGroupSelection,
  type Adapter,
  type GridApi,
} from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { useGridApi } from "../hooks/use-grid-api";
import { useSelectionBanner } from "./use-selection-banner";

interface Row {
  id: string;
  ccy: string;
}
const makeAdapter = (counted = true): Adapter<Row> => {
  const inner = new InMemoryAdapter<Row>({
    rows: Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, ccy: i % 2 ? "EUR" : "GBP" })),
    columns: [
      { id: "id", field: "id", type: "string" },
      { id: "ccy", field: "ccy", type: "string" },
    ],
    getRowId: (r) => r.id,
  });
  return {
    capabilities: inner.capabilities,
    columns: inner.columns,
    // Without `countSelection`, and (E-67) without the counts of the groups.
    getRows: async (q, ctx) => {
      const answer = await inner.getRows(q, ctx);
      if (counted || !answer.ok || answer.value.kind !== "grouped") return answer;
      const groups = answer.value.groups.map((g) => ({ ...g, rowCount: undefined as never }));
      return { ok: true, value: { ...answer.value, groups } };
    },
  };
};
const getRowId = (r: Row) => r.id;
const settle = (ms = 60) => act(() => new Promise((r) => setTimeout(r, ms)));
const makeGrid = (adapter: Adapter<Row>): GridApi<Row> =>
  createGrid<Row>({
    adapter,
    getRowId,
    selection: scopedSelection(),
    initialState: { groupBy: [{ field: "ccy" }] } as never,
  });

afterEach(() => cleanup());

describe("P5 review, React", () => {
  it("REVIEW-P5-23 the banner does not call an approximate count exact", async () => {
    const api = makeGrid(makeAdapter());
    await settle();
    act(() => {
      api.selectAllMatching();
      api.deselectRows(["r30"]); // its group is not known yet
    });
    expect(api.getSelectionCount().precision).toBe("approximate");
    const { result } = renderHook(() => useSelectionBanner(api));
    expect(result.current.selectedCountPrecision).toBe("approximate");
    api.destroy();
  });

  it("REVIEW-P5-24 ticking a group without a count is not announced as 0 rows", async () => {
    const api = makeGrid(makeAdapter(false));
    const { container } = render(<BMesh api={api} />);
    await settle();
    const group = api.getSnapshot().rows.find((r) => r.kind === "group")!;
    act(() => void expect(toggleGroupSelection(api, group.rowId, "all").ok).toBe(true));
    await settle(400);
    const live = [...container.querySelectorAll("[aria-live]")].map((e) => e.textContent).join("|");
    expect(live).not.toContain("0 rows selected");
    api.destroy();
  });

  it("REVIEW-P5-25 taking the selectionPolicy option away restores the default policy", () => {
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      ({ follow }: { follow: boolean }) =>
        useGridApi<Row>({
          adapter,
          getRowId,
          ...(follow ? { selectionPolicy: { onQueryChange: "follow" as const } } : {}),
        }),
      { initialProps: { follow: true } },
    );
    expect(result.current.getSelectionPolicy().onQueryChange).toBe("follow");
    rerender({ follow: false });
    expect(result.current.getSelectionPolicy().onQueryChange).toBe("narrow");
  });
});

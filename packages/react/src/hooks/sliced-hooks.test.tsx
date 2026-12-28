// @vitest-environment happy-dom

// `useColumnFilter` and `useSelectionBanner` render when what they return changes, not on each
// publication.
import { Sel, type GridApi, type NormalizedColumn } from "@bmesh/core";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BMesh } from "../components/bmesh";
import { useColumnFilter } from "../filtering/use-column-filter";
import { useSelectionBanner } from "../selection/use-selection-banner";
import { makeCountingAdapter, settleReal, testGetRowId, type TestRow } from "./test-adapters";
import { stubViewportSize, type ViewportStub } from "./test-viewport";
import { useGridApi } from "./use-grid-api";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(200, 600);
});
afterEach(() => {
  cleanup();
  viewport.restore();
});

const settle = () => act(async () => settleReal());

const mount = async () => {
  const { adapter } = makeCountingAdapter();
  let api!: GridApi<TestRow>;
  const Grid = () => {
    api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
    return <BMesh<TestRow> api={api} aria-label="Rows" />;
  };
  render(<Grid />);
  await settle();
  return api;
};

/** Changes that a filter control and a banner of one column show nothing of. */
const unrelated = async (api: GridApi<TestRow>): Promise<void> => {
  act(() => void api.focusCell("1", "amount"));
  act(() => void api.focusCell("2", "amount"));
  act(() => void api.setViewport({ scrollTop: 320 }));
  await settle();
  act(() => void api.setColumnWidth("amount", 222));
  await settle();
};

describe("useColumnFilter", () => {
  const use = async (read: (result: ReturnType<typeof useColumnFilter<TestRow>>) => unknown) => {
    const api = await mount();
    const column = api.getNormalizedColumns()[0] as NormalizedColumn<TestRow>;
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(read(useColumnFilter(api, column)));
      return null;
    };
    render(<Probe />);
    await settle();
    return { api, seen };
  };

  it("does not render for what it does not return", async () => {
    const { api, seen } = await use((filter) => [filter.model, filter.operators.length]);
    const before = seen.length;
    await unrelated(api);
    expect(seen.length).toBe(before);
    act(() => void api.setColumnFilter("amount", { op: "eq", value: 3 }));
    await settle();
    expect(seen.length).toBeGreaterThan(before);
    expect(seen.at(-1)).toEqual([{ op: "eq", value: 3 }, expect.any(Number)]);
  });

  it("follows the words", async () => {
    const { api, seen } = await use((filter) => filter.messages("a.key", "none"));
    act(() => {
      api.setMessages({ "a.key": "said" });
      api.setSort([{ field: "amount", direction: "desc" }]);
    });
    await settle();
    expect(seen.at(-1)).toBe("said");
  });

  it("keeps an app that reads `snapshot` up to date with all of it", async () => {
    const { api, seen } = await use((filter) => filter.snapshot.columnLayout.widths.amount);
    act(() => void api.setColumnWidth("amount", 222));
    await settle();
    act(() => void api.setColumnWidth("amount", 233));
    await settle();
    expect(seen.at(-1)).toBe(233);
  });
});

describe("useSelectionBanner", () => {
  it("renders when what it returns changes, and only then", async () => {
    const api = await mount();
    const seen: ReturnType<typeof useSelectionBanner>[] = [];
    const Probe = () => {
      seen.push(useSelectionBanner(api));
      return null;
    };
    render(<Probe />);
    await settle();
    const before = seen.length;
    await unrelated(api);
    expect(seen.length).toBe(before);

    act(() => void api.setSelection(Sel.fromIds(["1", "2"])));
    await settle();
    const after = seen.at(-1)!;
    expect(seen.length).toBeGreaterThan(before);
    expect(after).toMatchObject({ visible: true, selectedCount: 2, canSelectAll: true });
    act(() => after.clear());
    await settle();
    expect(seen.at(-1)!.selectedCount).toBe(0);
    expect(seen.at(-1)!.api).toBe(api);
  });
});

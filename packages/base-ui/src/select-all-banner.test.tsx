// @vitest-environment happy-dom
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type ColumnDef,
  type GridApi,
} from "@bmesh/core";
import { BMesh, useSelectionBanner } from "@bmesh/react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubViewportSize } from "../../react/src/hooks/test-viewport";
import { BMeshSelectAllBanner } from "./select-all-banner";

afterEach(() => cleanup());

interface Row {
  id: string;
  name: string;
}
const columns: ColumnDef<Row>[] = [{ id: "name", field: "name", type: "string", header: "Name" }];
const getRowId = (row: Row): string => row.id;
const makeApi = (): GridApi<Row> =>
  createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, name: `Name ${i}` })),
      columns,
      getRowId,
    }),
    getRowId,
    selection: scopedSelection(),
  });

const ctx = {
  api: makeApi() as GridApi<unknown>,
  visible: true,
  isAllMatching: false,
  canSelectAll: true,
  selectAllLabel: "Select all 1000",
  selectedCount: 2,
  selectedCountPrecision: "exact" as const,
  selectAll: vi.fn(),
  clear: vi.fn(),
};

describe("BMeshSelectAllBanner", () => {
  it("renders the precision-driven select-all action and calls selectAll on click", () => {
    render(<BMeshSelectAllBanner context={ctx} />);
    const button = screen.getByRole("button", { name: "Select all 1000" });
    button.click();
    expect(ctx.selectAll).toHaveBeenCalledTimes(1);
  });

  it("T-SL-66 says when the number of selected rows is not certain, or not known", () => {
    const { rerender } = render(<BMeshSelectAllBanner context={ctx} />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    rerender(
      <BMeshSelectAllBanner context={{ ...ctx, selectedCountPrecision: "approximate" as const }} />,
    );
    expect(screen.getByText("About 2 selected")).toBeTruthy();
    rerender(
      <BMeshSelectAllBanner
        context={{ ...ctx, selectedCount: undefined, selectedCountPrecision: "none" as const }}
      />,
    );
    expect(screen.getByText("Rows selected")).toBeTruthy();
  });

  it("says why there is no button to select all, during a search of the server", () => {
    const note = "Rows that are not loaded cannot be selected during this search";
    const { rerender } = render(<BMeshSelectAllBanner context={{ ...ctx, canSelectAll: false }} />);
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<BMeshSelectAllBanner context={ctx} />);
    expect(screen.queryByText(note)).toBeNull();
  });

  it("renders nothing when not visible", () => {
    const { container } = render(<BMeshSelectAllBanner context={{ ...ctx, visible: false }} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders a clear action when the selection is already all-matching", () => {
    const clearCtx = { ...ctx, isAllMatching: true, clear: vi.fn() };
    render(<BMeshSelectAllBanner context={clearCtx} />);
    const button = screen.getByRole("button", { name: "Clear selection" });
    button.click();
    expect(clearCtx.clear).toHaveBeenCalledTimes(1);
    expect(screen.getByText("All matching rows selected")).toBeTruthy();
  });

  it("T-CP-45 gives the focus to the grid when Clear selection takes it away (INV-12)", async () => {
    const viewport = stubViewportSize(320, 900);
    const api = makeApi();
    api.start();
    const Banner = () => <BMeshSelectAllBanner context={useSelectionBanner(api)} />;
    render(
      <>
        <Banner />
        <BMesh api={api} aria-label="Items" />
      </>,
    );
    const settle = () => act(() => new Promise((done) => setTimeout(done, 60)));
    await settle();
    act(() => void api.focusCell("r2", "name"));
    act(() => void api.selectAllMatching());
    await settle();
    const clear = screen.getByRole("button", { name: "Clear selection" });
    clear.focus();
    fireEvent.click(clear);
    await settle();
    expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();
    const row = document.activeElement?.closest("[data-bmesh-row-id]");
    expect(row?.getAttribute("data-bmesh-row-id")).toBe("r2");
    cleanup();
    api.destroy();
    viewport.restore();
  });
});

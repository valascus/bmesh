// @vitest-environment happy-dom

// `renderHeaderLabel` replaces what the header shows of the name, and nothing else of the header.
import { InMemoryAdapter } from "@bmesh/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineColumns } from "../columns/define-columns";
import { settleReal, testGetRowId, testRows, type TestRow } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi } from "../hooks/use-grid-api";
import { selectionColumn } from "../selection/selection-column";
import { BMesh } from "./bmesh";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const columns = defineColumns<TestRow>([
  { field: "id", type: "string", header: "Id" },
  {
    field: "amount",
    type: "number",
    header: "Amount",
    renderHeaderLabel: ({ label, column, api }) => (
      <b data-testid="own">
        {label.toUpperCase()} {column.id} {api.status}
      </b>
    ),
  },
]);

let viewport: ViewportStub;
beforeEach(() => {
  viewport = stubViewportSize(400, 600);
});
afterEach(() => {
  cleanup();
  viewport.restore();
});

const mount = async () => {
  const adapter = new InMemoryAdapter<TestRow>({ rows: testRows, columns, getRowId: testGetRowId });
  const controls: string[] = [];
  const Probe = () => {
    const api = useGridApi<TestRow>({
      adapter,
      getRowId: testGetRowId,
      columns: [selectionColumn(), ...columns],
    });
    return (
      <BMesh<TestRow>
        api={api}
        aria-label="Rows"
        renderColumnHeaderControls={({ label, column }) => {
          controls.push(`${column.id}:${label}`);
          return null;
        }}
      />
    );
  };
  render(<Probe />);
  await act(async () => settleReal());
  return { controls };
};

const header = (id: string) =>
  document.querySelector<HTMLElement>(`[role="columnheader"][data-bmesh-column-id="${id}"]`)!;

describe("renderHeaderLabel", () => {
  it("replaces the label and keeps the name, the sort, the resize handle and the move", async () => {
    const { controls } = await mount();
    const cell = header("amount");
    expect(screen.getByTestId("own").textContent).toBe("AMOUNT amount running");
    expect(screen.getByRole("columnheader", { name: "Amount" })).toBe(cell);
    expect(cell.getAttribute("aria-sort")).toBe("none");
    expect(cell.dataset.bmeshReorderZone).toBe("visibleMain");
    expect(cell.querySelector('[role="separator"]')!.getAttribute("aria-label")).toBe(
      "Resize Amount",
    );
    expect(controls).toContain("amount:Amount");
    act(() => void fireEvent.click(cell));
    await act(async () => settleReal());
    expect(header("amount").getAttribute("aria-sort")).toBe("ascending");
  });

  it.each([false, null])("that returns %s leaves the plain label and name", async (none) => {
    const adapter = new InMemoryAdapter<TestRow>({
      rows: testRows,
      columns,
      getRowId: testGetRowId,
    });
    const Probe = () => {
      const api = useGridApi<TestRow>({
        adapter,
        getRowId: testGetRowId,
        columns: [{ id: "amount", renderHeaderLabel: () => none }],
      });
      return <BMesh<TestRow> api={api} aria-label="Rows" />;
    };
    render(<Probe />);
    await act(async () => settleReal());
    expect(header("amount").hasAttribute("aria-label")).toBe(false);
    expect(header("amount").querySelector(".bmesh-header-cell-label")!.textContent).toBe("Amount");
  });

  it("leaves a header without it as it was, and the checkbox column its own", async () => {
    await mount();
    expect(header("id").hasAttribute("aria-label")).toBe(false);
    expect(header("id").querySelector(".bmesh-header-cell-label")!.textContent).toBe("Id");
    expect(screen.getByRole("checkbox", { name: /select all/i })).toBeDefined();
  });
});

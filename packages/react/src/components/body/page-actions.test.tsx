// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InMemoryAdapter } from "@bmesh/core";
import { useGridApi } from "../../hooks/use-grid-api";
import { stubViewportSize } from "../../hooks/test-viewport";
import { BMesh } from "../bmesh";

interface Row {
  id: string;
}

afterEach(() => cleanup());

it("shows the actions of a column that the page adds, not only of one of the adapter", async () => {
  stubViewportSize();
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "a" }],
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: (row) => row.id,
  });
  const columns = [
    {
      id: "actions",
      type: "actions" as const,
      actions: [{ id: "open", label: "Open", scope: "row" as const, onClick: vi.fn() }],
    },
  ];
  const Grid = () => {
    const api = useGridApi<Row>({ adapter, getRowId: (row) => row.id, columns });
    return <BMesh api={api} aria-label="Rows" />;
  };
  render(<Grid />);
  expect(await screen.findByText("Open")).toBeTruthy();
});

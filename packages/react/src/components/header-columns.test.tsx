// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { createGrid, InMemoryAdapter } from "@bmesh/core";
import { afterEach, describe, expect, it } from "vitest";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
}
afterEach(cleanup);

const columns = Array.from({ length: 24 }, (_, i) => ({
  id: `c${i}`,
  field: "id" as const,
  header: `C${i}`,
  type: "string" as const,
}));

const headersAfter = async (rows: Row[]): Promise<number> => {
  const getRowId = (row: Row): string => row.id;
  const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
  const api = createGrid<Row>({ adapter, getRowId });
  api.start();
  render(<BMesh api={api} />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  const count = document.querySelectorAll("[role='columnheader']").length;
  api.destroy();
  return count;
};

describe("header columns beyond the window's edge (visible-first)", () => {
  it("arrive with the fill when there are rows", async () => {
    expect(await headersAfter([{ id: "a" }, { id: "b" }])).toBe(24);
  });

  it("arrive in a grid without rows, so a wider window shows them all", async () => {
    expect(await headersAfter([])).toBe(24);
  });
});

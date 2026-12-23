// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi, LastChange } from "@bmesh/core";
import { createHostCellWriter, FLASH_DURATION_MS } from "./row-cells";

afterEach(() => vi.useRealTimers());

const makeRow = (): HTMLElement => {
  const row = document.createElement("div");
  row.setAttribute("data-bmesh-row-id", "r1");
  for (const id of ["a", "b"]) {
    const cell = document.createElement("div");
    cell.setAttribute("data-bmesh-column-id", id);
    cell.setAttribute("data-bmesh-host-text", "");
    row.append(cell);
  }
  return row;
};

describe("host cell writer (row-cells)", () => {
  it("owns one Text node per host cell and patches it in place", () => {
    let value = "1";
    const api = {
      getFormattedCellValue: (_r: string, c: string) => `${c}:${value}`,
      getLastChange: () => undefined,
    } as unknown as GridApi<unknown>;
    const row = makeRow();
    const writer = createHostCellWriter(api, "r1", row);
    writer.sync();
    const cell = row.querySelector('[data-bmesh-column-id="a"]')!;
    const text = cell.firstChild;
    expect(cell.textContent).toBe("a:1");
    value = "2";
    writer.update();
    expect(cell.textContent).toBe("a:2");
    expect(cell.firstChild).toBe(text);
  });

  it("after a cell patch asks for the cells of that field alone, and those an app function computes", () => {
    const text = { type: "string" };
    const columns = [
      { kind: "schema", id: "own", column: { ...text, field: "own" } },
      { kind: "schema", id: "renamed", column: { ...text, field: "patched" } },
      { kind: "schema", id: "getter", column: { ...text, valueGetter: () => 1 } },
      {
        kind: "schema",
        id: "words",
        column: { ...text, field: "x" },
        overlay: { formatValue: String },
      },
      { kind: "schema", id: "wide", column: { ...text, field: "y" }, overlay: { width: 90 } },
      { kind: "view-only", id: "view", overlay: { valueGetter: () => 1 } },
    ];
    let asked: string[] = [];
    const api = {
      getNormalizedColumns: () => columns,
      getFormattedCellValue: (_r: string, c: string) => (asked.push(c), "x"),
      getLastChange: () => undefined,
    } as unknown as GridApi<unknown>;
    const row = document.createElement("div");
    for (const { id } of columns) {
      const cell = document.createElement("div");
      cell.setAttribute("data-bmesh-column-id", id);
      cell.setAttribute("data-bmesh-host-text", "");
      row.append(cell);
    }
    const writer = createHostCellWriter(api, "r1", row);
    writer.sync();
    asked = [];
    writer.update("patched");
    expect(asked).toEqual(["renamed", "getter", "words", "view"]);
    asked = [];
    writer.update();
    expect(asked).toEqual(columns.map(({ id }) => id));
  });

  it("flashes only the cells whose last change is new, then clears", () => {
    vi.useFakeTimers();
    let change: LastChange | undefined;
    const api = {
      getFormattedCellValue: () => "x",
      getLastChange: (_r: string, c: string) => (c === "a" ? change : undefined),
    } as unknown as GridApi<unknown>;
    const row = makeRow();
    const writer = createHostCellWriter(api, "r1", row);
    writer.sync();
    const a = row.querySelector('[data-bmesh-column-id="a"]')!;
    const b = row.querySelector('[data-bmesh-column-id="b"]')!;
    change = { previousValue: 1, value: 2, direction: "up" } as LastChange;
    writer.update();
    expect(a.getAttribute("data-bmesh-cell-flash")).toBe("up");
    expect(b.getAttribute("data-bmesh-cell-flash")).toBeNull();
    vi.advanceTimersByTime(FLASH_DURATION_MS + 1);
    expect(a.getAttribute("data-bmesh-cell-flash")).toBeNull();
    // The same change object does not re-flash on an unrelated row tick.
    writer.update();
    expect(a.getAttribute("data-bmesh-cell-flash")).toBeNull();
  });
});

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

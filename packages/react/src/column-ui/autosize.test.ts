import { describe, expect, it, vi } from "vitest";
import { autosizeColumn } from "./autosize";

describe("autosizeColumn", () => {
  it("measures the header plus the first 50 visible rows and applies a clamped width", () => {
    const api = { setColumnWidth: vi.fn() };
    const measured: string[] = [];

    const width = autosizeColumn({
      api,
      columnId: "name",
      header: "header",
      visibleRows: Array.from({ length: 60 }, (_, index) => `row-${index}`),
      measure: (item) => {
        measured.push(item);
        return item === "row-49" ? 1400 : 80;
      },
    });

    expect(width).toBe(1000);
    expect(measured).toHaveLength(51);
    expect(measured[0]).toBe("header");
    expect(measured.at(-1)).toBe("row-49");
    expect(api.setColumnWidth).toHaveBeenCalledWith("name", 1000);
  });

  it("stops measuring rows after the 200ms budget", () => {
    const api = { setColumnWidth: vi.fn() };
    const measured: string[] = [];
    const now = vi
      .fn()
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(199)
      .mockReturnValueOnce(200);

    const width = autosizeColumn({
      api,
      columnId: "amount",
      header: "header",
      visibleRows: ["row-1", "row-2", "row-3", "row-4"],
      measure: (item) => {
        measured.push(item);
        return item === "row-3" ? 320 : 100;
      },
      now,
    });

    expect(width).toBe(320);
    expect(measured).toEqual(["header", "row-1", "row-2", "row-3"]);
    expect(api.setColumnWidth).toHaveBeenCalledWith("amount", 320);
  });
});

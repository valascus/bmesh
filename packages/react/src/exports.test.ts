import { describe, expect, it } from "vitest";
import * as HbfsGrid from "./index";

describe("@hbfs-grid/react public exports", () => {
  it("exports HBFSGrid, useGridApi, and useCellValue", () => {
    expect(typeof HbfsGrid.HBFSGrid).toBe("function");
    expect(typeof HbfsGrid.useGridApi).toBe("function");
    expect(typeof HbfsGrid.useCellValue).toBe("function");
  });

  it("does not export internal renderer plumbing", () => {
    expect("DefaultTextCell" in HbfsGrid).toBe(false);
    expect("RowPool" in HbfsGrid).toBe(false);
  });
});

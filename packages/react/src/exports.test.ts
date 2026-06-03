import { describe, expect, it } from "vitest";
import * as Bgrid from "./index";

describe("@hbfs-grid/react public exports", () => {
  it("exports BGrid, useGridApi, and useCellValue", () => {
    expect(typeof Bgrid.BGrid).toBe("function");
    expect(typeof Bgrid.useGridApi).toBe("function");
    expect(typeof Bgrid.useCellValue).toBe("function");
  });

  it("does not export internal renderer plumbing", () => {
    expect("DefaultTextCell" in Bgrid).toBe(false);
    expect("RowPool" in Bgrid).toBe(false);
  });
});

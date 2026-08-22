import { describe, expect, it } from "vitest";
import * as BMesh from "./index";

describe("@bmesh/react public exports", () => {
  it("exports BMesh, useGridApi, and useCellValue", () => {
    expect(typeof BMesh.BMesh).toBe("function");
    expect(typeof BMesh.useGridApi).toBe("function");
    expect(typeof BMesh.useCellValue).toBe("function");
  });

  it("does not export internal renderer plumbing", () => {
    expect("DefaultTextCell" in BMesh).toBe(false);
    expect("RowPool" in BMesh).toBe(false);
  });
});

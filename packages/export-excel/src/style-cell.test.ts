import { describe, expect, it } from "vitest";
import { styleCell, toneToFill } from "./style-cell";

describe("toneToFill", () => {
  it("maps the closed tone set to ARGB fills", () => {
    expect(toneToFill("success")).toBe("FFE6F4EA");
    expect(toneToFill("danger")).toBe("FFFCE8E6");
    expect(toneToFill("warning")).toBe("FFFEF7E0");
    expect(toneToFill("info")).toBe("FFE8F0FE");
    expect(toneToFill("neutral")).toBe("FFF1F3F4");
  });

  it("returns undefined for an unknown tone", () => {
    expect(toneToFill("plaid")).toBeUndefined();
  });
});

describe("styleCell", () => {
  it("produces an ExcelJS-compatible solid fill for a known tone", () => {
    expect(styleCell({ tone: "success" })).toEqual({
      fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFE6F4EA" } },
    });
  });

  it("returns an empty style when no tone is provided or tone is unknown", () => {
    expect(styleCell({})).toEqual({});
    expect(styleCell({ tone: "plaid" })).toEqual({});
  });
});

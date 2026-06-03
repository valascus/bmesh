import { describe, expect, it } from "vitest";
import { sanitizeFormula } from "./sanitize-formula";

describe("sanitizeFormula", () => {
  it("prefix-quotes strings starting with =, +, -, or @", () => {
    expect(sanitizeFormula("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(sanitizeFormula("+1")).toBe("'+1");
    expect(sanitizeFormula("-cmd")).toBe("'-cmd");
    expect(sanitizeFormula("@user")).toBe("'@user");
  });

  it("leaves ordinary strings untouched", () => {
    expect(sanitizeFormula("matched")).toBe("matched");
    expect(sanitizeFormula("")).toBe("");
  });
});

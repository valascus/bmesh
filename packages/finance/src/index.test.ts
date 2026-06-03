import { describe, expect, it } from "vitest";
import * as finance from "./index";

describe("@hbfs-grid/finance entrypoint", () => {
  it("exports the components and factories", () => {
    expect(typeof finance.StatusCell).toBe("function");
    expect(typeof finance.ConfidenceCell).toBe("function");
    expect(typeof finance.DeltaCell).toBe("function");
    expect(typeof finance.defineStatusColumn).toBe("function");
    expect(typeof finance.defineConfidenceColumn).toBe("function");
    expect(typeof finance.defineDeltaColumn).toBe("function");
    expect(finance.FINANCE_TONES).toEqual(["danger", "success", "warning", "info", "neutral"]);
  });
});

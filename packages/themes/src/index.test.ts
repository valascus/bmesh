import { describe, expect, it } from "vitest";
import * as themes from "./index";

describe("@hbfs-grid/themes entrypoint", () => {
  it("remains a no-op JavaScript module", () => {
    expect(Object.keys(themes)).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import * as core from "../index";

describe("core i18n barrel exports", () => {
  it("exports the catalog and resolver", () => {
    expect(typeof core.resolveMessage).toBe("function");
    expect(Array.isArray(core.HBFS_GRID_MESSAGE_KEYS)).toBe(true);
    expect(core.defaultMessages["grid.loading"]).toBe("Loading rows");
  });
});

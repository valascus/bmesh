import { describe, expect, it } from "vitest";
import { defaultMessages } from "@hbfs-grid/core";
import { defaultFilterMessages } from "./filter-messages";
import { columnMenuMessageFallbacks } from "./column-menu";

describe("base-ui catalog-derived fallbacks", () => {
  it("defaultFilterMessages values match the core catalog", () => {
    for (const key of Object.keys(
      defaultFilterMessages,
    ) as (keyof typeof defaultFilterMessages)[]) {
      expect(defaultFilterMessages[key]).toBe(defaultMessages[key]);
    }
  });

  it("columnMenuMessageFallbacks match the core catalog under the hbfs-grid.columnMenu prefix", () => {
    for (const key of Object.keys(
      columnMenuMessageFallbacks,
    ) as (keyof typeof columnMenuMessageFallbacks)[]) {
      expect(columnMenuMessageFallbacks[key]).toBe(defaultMessages[`hbfs-grid.columnMenu.${key}`]);
    }
  });
});

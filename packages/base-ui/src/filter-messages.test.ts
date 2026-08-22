import { describe, expect, it } from "vitest";
import { defaultMessages } from "@bmesh/core";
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

  it("columnMenuMessageFallbacks match the core catalog under the bmesh.columnMenu prefix", () => {
    for (const key of Object.keys(
      columnMenuMessageFallbacks,
    ) as (keyof typeof columnMenuMessageFallbacks)[]) {
      expect(columnMenuMessageFallbacks[key]).toBe(defaultMessages[`bmesh.columnMenu.${key}`]);
    }
  });
});

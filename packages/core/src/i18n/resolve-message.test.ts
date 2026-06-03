import { describe, expect, it } from "vitest";
import { resolveMessage } from "./resolve-message";

describe("resolveMessage", () => {
  it("returns a plain string value as-is", () => {
    expect(resolveMessage({ "grid.loading": "Loading" }, "grid.loading", "en-US")).toBe("Loading");
  });

  it("falls back to the catalog default when the key is absent", () => {
    expect(resolveMessage({}, "grid.loading", "en-US")).toBe("Loading rows");
  });

  it("resolves a variant record by CLDR category for the count", () => {
    const messages = {
      "grid.loadedRows": { one: "{rowCount} row", other: "{rowCount} rows" },
    };
    expect(resolveMessage(messages, "grid.loadedRows", "en-US", 1)).toBe("{rowCount} row");
    expect(resolveMessage(messages, "grid.loadedRows", "en-US", 5)).toBe("{rowCount} rows");
  });

  it("falls back to `other` when the selected CLDR category is missing", () => {
    const messages = { "grid.loadedRows": { other: "{rowCount} rows" } };
    expect(resolveMessage(messages, "grid.loadedRows", "en-US", 1)).toBe("{rowCount} rows");
  });

  it("uses `other` when a variant record is read without a count", () => {
    const messages = { "grid.loadedRows": { one: "one", other: "many" } };
    expect(resolveMessage(messages, "grid.loadedRows", "en-US")).toBe("many");
  });

  it("treats a null override as absent and falls back to the catalog default", () => {
    // typeof null === "object", so a null value (e.g. from a loosely-typed JSON catalog)
    // must not be treated as a variant record — it would throw on `record.other`.
    const messages = { "grid.loading": null } as unknown as Parameters<typeof resolveMessage>[0];
    expect(resolveMessage(messages, "grid.loading", "en-US")).toBe("Loading rows");
  });

  it("never returns undefined for a variant record missing the `other` category", () => {
    // An empty / `other`-less record yields undefined for an unmatched category at runtime;
    // resolveMessage must coerce to a string (the catalog default) instead.
    const messages = { "grid.loadedRows": {} } as unknown as Parameters<typeof resolveMessage>[0];
    const resolved = resolveMessage(messages, "grid.loadedRows", "en-US", 5);
    expect(typeof resolved).toBe("string");
    // Interpolation is the caller's responsibility; the catalog default template is returned.
    expect(resolved).toBe("{rowCount} rows loaded");
  });

  it("resolves Polish few/many categories via Intl.PluralRules", () => {
    const messages = {
      "grid.loadedRows": {
        one: "{n} wiersz",
        few: "{n} wiersze",
        many: "{n} wierszy",
        other: "{n} wiersza",
      },
    };
    expect(resolveMessage(messages, "grid.loadedRows", "pl", 1)).toBe("{n} wiersz");
    expect(resolveMessage(messages, "grid.loadedRows", "pl", 2)).toBe("{n} wiersze");
    expect(resolveMessage(messages, "grid.loadedRows", "pl", 5)).toBe("{n} wierszy");
  });
});

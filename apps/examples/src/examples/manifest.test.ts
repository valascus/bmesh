import { describe, expect, it } from "vitest";
import { DEFAULT_EXAMPLE_KEY, examples, getExampleById, resolveExample } from "./manifest";

describe("examples manifest", () => {
  it("exposes unique, kebab-case ids", () => {
    const ids = examples.map((example) => example.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z][a-z0-9-]*$/);
    }
  });

  it("includes the batteries example and the unstyled headless example", () => {
    expect(getExampleById("batteries-basic")?.usesBatteries).toBe(true);
    expect(getExampleById("headless-unstyled")?.usesBatteries).toBe(false);
  });

  it("returns undefined for an unknown id", () => {
    expect(getExampleById("does-not-exist")).toBeUndefined();
  });

  it("gives every example a non-empty title and summary", () => {
    for (const example of examples) {
      expect(example.title.length).toBeGreaterThan(0);
      expect(example.summary.length).toBeGreaterThan(0);
    }
  });

  // Account guard: the manifest is the single source of truth, so every existing
  // `?example=<id>` Playwright fixture id must remain resolvable through it.
  it("preserves every existing playwright fixture id", () => {
    const fixtureIds = [
      "basic",
      "conditional",
      "actions",
      "select-all",
      "live",
      "editing",
      "create-items",
      "detail",
      "grouping",
      "filtering",
      "column-ui",
      "sticky-pinned",
      "interactions",
      "export",
      "virtualization",
      "url-state",
      "finance",
      "multi-grid",
      "themes",
    ];
    for (const id of fixtureIds) {
      expect(getExampleById(id), id).toBeDefined();
    }
  });

  it("defaults to the batteries example", () => {
    expect(DEFAULT_EXAMPLE_KEY).toBe("batteries-basic");
    expect(getExampleById(DEFAULT_EXAMPLE_KEY)?.usesBatteries).toBe(true);
  });

  it("resolveExample falls back to the default for unknown or null keys", () => {
    expect(resolveExample(null)).toBe(getExampleById(DEFAULT_EXAMPLE_KEY)?.component);
    expect(resolveExample("does-not-exist")).toBe(getExampleById(DEFAULT_EXAMPLE_KEY)?.component);
    expect(resolveExample("finance")).toBe(getExampleById("finance")?.component);
  });
});

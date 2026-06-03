import { describe, expect, it } from "vitest";
import { resolveCapabilities } from "./capabilities";

describe("resolveCapabilities", () => {
  it("defaults to a conservative read-only adapter", () => {
    const caps = resolveCapabilities();
    expect(caps.pagination).toBe("offset");
    expect(caps.filtering.enabled).toBe(false);
    expect(caps.sorting.enabled).toBe(false);
    expect(caps.grouping.enabled).toBe(false);
    expect(caps.aggregations.enabled).toBe(false);
    expect(caps.totalCount).toBe("none");
    expect(caps.liveUpdates).toBe(false);
    expect(caps.selectAllAcrossPages).toBe(false);
    expect(caps.exportFormats).toEqual([]);
  });

  it("deep-merges nested capability groups without dropping declared fields", () => {
    const caps = resolveCapabilities({
      pagination: "cursor",
      filtering: { enabled: true, operators: [] },
      sorting: { enabled: true },
      totalCount: "exact",
    });
    expect(caps.pagination).toBe("cursor");
    expect(caps.filtering.enabled).toBe(true);
    expect(caps.sorting.enabled).toBe(true);
    expect(caps.sorting.multi).toBe(false);
    expect(caps.totalCount).toBe("exact");
  });

  it("copies exportFormats defensively and never mutates the conservative default", () => {
    const first = resolveCapabilities({ exportFormats: ["csv"] });
    const second = resolveCapabilities();
    expect(first.exportFormats).toEqual(["csv"]);
    expect(second.exportFormats).toEqual([]);
  });
});

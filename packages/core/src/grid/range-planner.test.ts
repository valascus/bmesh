import { describe, expect, it } from "vitest";
import { selectPlanner, planRanges, computeTotalForScrollExtent } from "./range-planner";

describe("selectPlanner", () => {
  it("offset + exact totalCount → random-access", () => {
    expect(selectPlanner({ pagination: "offset", totalCount: "exact" })).toBe("random-access");
  });
  it("offset + approximate totalCount → random-access", () => {
    expect(selectPlanner({ pagination: "offset", totalCount: "approximate" })).toBe(
      "random-access",
    );
  });
  it("offset + none totalCount → incremental-window", () => {
    expect(selectPlanner({ pagination: "offset", totalCount: "none" })).toBe("incremental-window");
  });
  it("cursor → incremental-window regardless of totalCount", () => {
    expect(selectPlanner({ pagination: "cursor", totalCount: "exact" })).toBe("incremental-window");
    expect(selectPlanner({ pagination: "cursor", totalCount: "none" })).toBe("incremental-window");
  });
});

describe("planRanges (random-access)", () => {
  it("requests a single offset range for the visible window", () => {
    const out = planRanges("random-access", {
      visibleRange: {
        firstIndex: 100,
        lastIndex: 130,
        firstVisibleIndex: 100,
        lastVisibleIndex: 130,
      },
      maxRowsPerRequest: 100,
      loadedRanges: [],
    });
    expect(out).toEqual([{ kind: "offset", offset: 100, limit: 31 }]);
  });

  it("splits a wide visible window into chunks of maxRowsPerRequest", () => {
    const out = planRanges("random-access", {
      visibleRange: {
        firstIndex: 0,
        lastIndex: 249,
        firstVisibleIndex: 0,
        lastVisibleIndex: 249,
      },
      maxRowsPerRequest: 100,
      loadedRanges: [],
    });
    expect(out.length).toBe(3);
    expect(out[0]).toEqual({ kind: "offset", offset: 0, limit: 100 });
    expect(out[2]).toEqual({ kind: "offset", offset: 200, limit: 50 });
  });

  it("skips ranges that are already fully loaded", () => {
    const out = planRanges("random-access", {
      visibleRange: {
        firstIndex: 0,
        lastIndex: 99,
        firstVisibleIndex: 0,
        lastVisibleIndex: 99,
      },
      maxRowsPerRequest: 100,
      loadedRanges: [{ offset: 0, length: 100 }],
    });
    expect(out).toEqual([]);
  });

  it("requests only the uncovered portion when partially loaded", () => {
    const out = planRanges("random-access", {
      visibleRange: {
        firstIndex: 0,
        lastIndex: 99,
        firstVisibleIndex: 0,
        lastVisibleIndex: 99,
      },
      maxRowsPerRequest: 100,
      loadedRanges: [{ offset: 0, length: 40 }],
    });
    expect(out).toEqual([{ kind: "offset", offset: 40, limit: 60 }]);
  });
});

describe("planRanges (incremental-window with cursors)", () => {
  it("returns a forward cursor request when scrolling near the end of the loaded window", () => {
    const out = planRanges("incremental-window", {
      pagination: "cursor",
      direction: "next",
      cursor: "tail",
      maxRowsPerRequest: 50,
    });
    expect(out).toEqual([{ kind: "cursor", cursor: "tail", direction: "next", limit: 50 }]);
  });

  it("emits no cursor request when terminal reached", () => {
    const out = planRanges("incremental-window", {
      pagination: "cursor",
      direction: "next",
      cursor: "tail",
      maxRowsPerRequest: 50,
      terminalReached: true,
    });
    expect(out).toEqual([]);
  });
});

describe("planRanges (incremental-window with synthesized offsets)", () => {
  it("returns synthesized offset requests for offset + totalCount: 'none'", () => {
    const out = planRanges("incremental-window", {
      pagination: "offset",
      loadedRowCount: 100,
      maxRowsPerRequest: 50,
    });
    expect(out).toEqual([{ kind: "offset", offset: 100, limit: 50 }]);
  });

  it("emits no request once the terminal end has been observed", () => {
    const out = planRanges("incremental-window", {
      pagination: "offset",
      loadedRowCount: 100,
      maxRowsPerRequest: 50,
      terminalReached: true,
    });
    expect(out).toEqual([]);
  });
});

describe("computeTotalForScrollExtent", () => {
  it("uses observedTerminalCount when present", () => {
    const total = computeTotalForScrollExtent({
      precision: "approximate",
      estimatedTotalCount: 10_000,
      observedTerminalCount: 4_321,
    });
    expect(total).toBe(4_321);
  });

  it("falls back to estimatedTotalCount when no terminus observed", () => {
    const total = computeTotalForScrollExtent({
      precision: "approximate",
      estimatedTotalCount: 10_000,
    });
    expect(total).toBe(10_000);
  });

  it("returns estimatedTotalCount for exact precision", () => {
    const total = computeTotalForScrollExtent({
      precision: "exact",
      estimatedTotalCount: 500,
    });
    expect(total).toBe(500);
  });

  it("returns undefined when precision is 'none'", () => {
    const total = computeTotalForScrollExtent({ precision: "none" });
    expect(total).toBeUndefined();
  });
});

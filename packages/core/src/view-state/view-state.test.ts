import { describe, expect, it } from "vitest";
import {
  type ViewState,
  decodeViewState,
  diffViewState,
  encodeViewState,
  resolveViewStateRefs,
} from "./view-state";

const base: ViewState = {
  version: 1,
  columns: {
    order: ["a", "b", "c"],
    widths: { a: 100, b: 200 },
    hidden: ["c"],
    pinned: { a: "start" },
  },
  sort: [{ columnId: "b", direction: "desc" }],
  groupBy: [{ columnId: "a" }],
  filters: {
    b: { op: "between", value: [1, 5] },
    c: { op: "in", values: ["x", "y"] },
  },
};

describe("diffViewState", () => {
  it("returns no facets for structurally equal states regardless of key order", () => {
    const reordered: ViewState = {
      filters: { c: { values: ["x", "y"], op: "in" }, b: { value: [1, 5], op: "between" } },
      groupBy: [{ columnId: "a" }],
      sort: [{ direction: "desc", columnId: "b" }],
      columns: {
        pinned: { a: "start" },
        hidden: ["c"],
        widths: { b: 200, a: 100 },
        order: ["a", "b", "c"],
      },
      version: 1,
    };
    expect(diffViewState(base, reordered)).toEqual([]);
  });

  it("treats hidden as a set and order/sort/groupBy as ordered", () => {
    const a: ViewState = { ...base, columns: { ...base.columns, hidden: ["b", "c"] } };
    const b: ViewState = { ...base, columns: { ...base.columns, hidden: ["c", "b"] } };
    expect(diffViewState(a, b)).toEqual([]);
    expect(
      diffViewState(base, { ...base, columns: { ...base.columns, order: ["b", "a", "c"] } }),
    ).toEqual(["order"]);
  });

  it("reports every changed facet and honors ignore", () => {
    const next: ViewState = {
      ...base,
      columns: { ...base.columns, widths: {}, pinned: {} },
      sort: [],
      filters: {},
    };
    expect(diffViewState(base, next)).toEqual(["widths", "pinned", "sort", "filters"]);
    expect(diffViewState(base, next, { ignore: ["widths", "filters"] })).toEqual([
      "pinned",
      "sort",
    ]);
  });
});

describe("encodeViewState / decodeViewState", () => {
  it("round-trips", () => {
    const decoded = decodeViewState(encodeViewState(base));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.state).toEqual(base);
    expect(decoded.value.droppedKeys).toEqual([]);
  });

  it("accepts an already-parsed object", () => {
    const decoded = decodeViewState(JSON.parse(encodeViewState(base)) as unknown);
    expect(decoded.ok && decoded.value.state).toEqual(base);
  });

  it("drops and reports unknown top-level keys (other-grid density/quickFilterValues)", () => {
    const raw = {
      ...JSON.parse(encodeViewState(base)),
      density: "Comfortable",
      quickFilterValues: [],
    };
    const decoded = decodeViewState(raw);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.value.state).toEqual(base);
    expect(decoded.value.droppedKeys).toEqual(["density", "quickFilterValues"]);
  });

  it("fills missing facets with empty values", () => {
    const decoded = decodeViewState('{"version":1}');
    expect(decoded.ok && decoded.value.state).toEqual({
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      groupBy: [],
      filters: {},
    });
  });

  it("never throws on malformed input", () => {
    for (const raw of [
      "{not json",
      "null",
      '{"version":2}',
      '{"version":1,"sort":[{"columnId":"a","direction":"up"}]}',
      '{"version":1,"columns":{"widths":{"a":-1}}}',
      '{"version":1,"columns":{"pinned":{"a":"left"}}}',
      '{"version":1,"filters":{"a":{"op":"nope","value":1}}}',
      '{"version":1,"filters":{"a":{"op":"between","value":[1]}}}',
      42,
      undefined,
    ]) {
      const decoded = decodeViewState(raw);
      expect(decoded.ok).toBe(false);
      if (!decoded.ok) expect(decoded.error.kind).toBe("validation");
    }
  });
});

describe("resolveViewStateRefs", () => {
  it("drops unknown refs across every facet and flags dropped filters as widening", () => {
    const view: ViewState = {
      version: 1,
      columns: {
        order: ["zz", "b"],
        widths: { zz: 10, a: 50 },
        hidden: ["zz"],
        pinned: { zz: "end" },
      },
      sort: [{ columnId: "zz", direction: "asc" }],
      groupBy: [{ columnId: "zz" }],
      filters: { zz: { op: "isNull" }, a: { op: "isNotNull" } },
    };
    const { state, dropped } = resolveViewStateRefs(view, ["a", "b", "c"]);
    expect(dropped).toEqual([
      { facet: "order", ref: "zz", widensResult: false },
      { facet: "widths", ref: "zz", widensResult: false },
      { facet: "hidden", ref: "zz", widensResult: false },
      { facet: "pinned", ref: "zz", widensResult: false },
      { facet: "sort", ref: "zz", widensResult: false },
      { facet: "groupBy", ref: "zz", widensResult: false },
      { facet: "filters", ref: "zz", widensResult: true },
    ]);
    expect(state).toEqual({
      version: 1,
      columns: { order: ["b", "a", "c"], widths: { a: 50 }, hidden: [], pinned: {} },
      sort: [],
      groupBy: [],
      filters: { a: { op: "isNotNull" } },
    });
  });
});

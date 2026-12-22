import { EMPTY_SELECTION_STATE } from "../selection/sel";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_STATE_PROJECTION,
  deserializeState,
  getDefaultState,
  MAX_SERIALIZED_STATE_LENGTH,
  serializeState,
  stateEquals,
  type StateFieldKey,
} from "./state-codec";
import type { GridState } from "./grid-state";
import type { NormalizedColumn } from "./column-overlay";
import type { GridWarningEvent } from "./events";

interface Row {
  id: string;
  amount: number;
  updatedAt: Date;
}

const baseState = (): GridState<Row> => ({
  version: 3,
  columns: { order: ["id", "amount"], widths: {}, hidden: [], pinned: {} },
  sort: [{ field: "amount", direction: "asc" }],
  expandedGroups: [],
  expandedDetail: [],
  selection: EMPTY_SELECTION_STATE,
});

describe("state-codec round trip", () => {
  it("emits base64url-safe output (no +, /, or = padding)", () => {
    const serialized = serializeState(baseState());
    expect(serialized).not.toMatch(/[+/=]/);
  });

  it("round-trips a Date filter value with its type intact", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      predicate: { field: "updatedAt", op: "gte", value: new Date("2026-01-02T03:04:05.000Z") },
    };
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const predicate =
      result.value.filter && result.value.filter.kind === "predicate"
        ? result.value.filter.predicate
        : undefined;
    expect(predicate?.value).toBeInstanceOf(Date);
    const value = predicate?.value;
    expect(value).toBeInstanceOf(Date);
    expect((value as Date).toISOString()).toBe("2026-01-02T03:04:05.000Z");
  });

  it("round-trips a bigint filter value with its type intact", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: 9007199254740993n },
    };
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const predicate =
      result.value.filter && result.value.filter.kind === "predicate"
        ? result.value.filter.predicate
        : undefined;
    expect(typeof predicate?.value).toBe("bigint");
    expect(predicate?.value).toBe(9007199254740993n);
  });

  it("accepts standard base64 as well as base64url on decode", () => {
    const serialized = serializeState(baseState());
    const standard = serialized.replace(/-/g, "+").replace(/_/g, "/");
    const result = deserializeState<Row>(standard);
    expect(result.ok).toBe(true);
  });
});

describe("state-codec projection", () => {
  it("default projection excludes selection and expandedDetail", () => {
    expect(DEFAULT_STATE_PROJECTION).not.toContain<StateFieldKey>("selection");
    expect(DEFAULT_STATE_PROJECTION).not.toContain<StateFieldKey>("expandedDetail");
    expect(DEFAULT_STATE_PROJECTION).toContain<StateFieldKey>("sort");
  });

  it("omits selection and expandedDetail from the default-projected payload", () => {
    const state = baseState();
    state.selection = { ...EMPTY_SELECTION_STATE, include: [["a", null]] };
    state.expandedDetail = ["a"];
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("selection" in result.value).toBe(false);
    expect("expandedDetail" in result.value).toBe(false);
    expect(result.value.sort).toEqual([{ field: "amount", direction: "asc" }]);
  });

  it("honors an explicit include list (only those keys survive)", () => {
    const state = baseState();
    state.filter = { kind: "predicate", predicate: { field: "amount", op: "gt", value: 5 } };
    const result = deserializeState<Row>(serializeState(state, { include: ["sort"] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("filter" in result.value).toBe(false);
    expect(result.value.sort).toEqual([{ field: "amount", direction: "asc" }]);
  });

  it("exclude is applied after include", () => {
    const state = baseState();
    const result = deserializeState<Row>(
      serializeState(state, { include: ["sort", "columns"], exclude: ["columns"] }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("columns" in result.value).toBe(false);
    expect(result.value.sort).toEqual([{ field: "amount", direction: "asc" }]);
  });
});

const cols: NormalizedColumn<Row>[] = [
  { kind: "schema", id: "id", column: { id: "id", field: "id", type: "string" }, copyable: true },
  {
    kind: "schema",
    id: "amount",
    column: { id: "amount", field: "amount", type: "number" },
    copyable: true,
  },
];

describe("getDefaultState", () => {
  it("derives column order from the schema and empties every other field", () => {
    const state = getDefaultState(cols);
    expect(state.version).toBe(3);
    expect(state.columns.order).toEqual(["id", "amount"]);
    expect(state.columns.widths).toEqual({});
    expect(state.columns.hidden).toEqual([]);
    expect(state.columns.pinned).toEqual({});
    expect(state.sort).toEqual([]);
    expect(state.expandedGroups).toEqual([]);
    expect(state.expandedDetail).toEqual([]);
    expect(state.selection).toEqual(EMPTY_SELECTION_STATE);
  });
});

describe("stateEquals", () => {
  it("returns true for two structurally equal states", () => {
    expect(stateEquals(getDefaultState(cols), getDefaultState(cols))).toBe(true);
  });

  it("returns false when a sort clause differs", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    b.sort = [{ field: "amount", direction: "desc" }];
    expect(stateEquals(a, b)).toBe(false);
  });

  it("compares Date filter values by value, not reference", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    a.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: new Date("2026-01-01T00:00:00.000Z") },
    };
    b.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: new Date("2026-01-01T00:00:00.000Z") },
    };
    expect(stateEquals(a, b)).toBe(true);
  });

  it("treats an absent optional field and an empty one as different only when shapes differ", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    b.filter = { kind: "predicate", predicate: { field: "amount", op: "gt", value: 1 } };
    expect(stateEquals(a, b)).toBe(false);
  });

  it("compares expandedGroups order-insensitively (set-like field)", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    a.expandedGroups = ["g1", "g2"];
    b.expandedGroups = ["g2", "g1"];
    expect(stateEquals(a, b)).toBe(true);
  });

  it("compares columns.hidden order-insensitively (set-like field)", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    a.columns = { ...a.columns, hidden: ["id", "amount"] };
    b.columns = { ...b.columns, hidden: ["amount", "id"] };
    expect(stateEquals(a, b)).toBe(true);
  });

  it("compares expandedDetail order-insensitively (set-like field)", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    a.expandedDetail = ["r1", "r2"];
    b.expandedDetail = ["r2", "r1"];
    expect(stateEquals(a, b)).toBe(true);
  });

  it("still reports a difference when set-like field contents differ", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    a.expandedGroups = ["g1", "g2"];
    b.expandedGroups = ["g1", "g3"];
    expect(stateEquals(a, b)).toBe(false);
  });
});

describe("serializeState throw-safety", () => {
  it("throws a typed validation error rather than emitting corrupt output for a non-serializable value", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: (() => 1) as never },
    };
    expect(() => serializeState(state)).toThrow(/serializable/i);
  });
});

describe("state-codec special-value envelope safety", () => {
  // Build a base64url payload from an arbitrary (already version-tagged) JS object.
  const encodePayload = (payload: unknown): string => {
    const json = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  };

  it("returns a typed failure (never throws) on a malformed bigint envelope", () => {
    const encoded = encodePayload({
      version: 3,
      filter: {
        kind: "predicate",
        predicate: { field: "amount", op: "eq", value: { $bmeshBigInt: "not-a-number" } },
      },
    });
    let result: ReturnType<typeof deserializeState<Row>>;
    expect(() => {
      result = deserializeState<Row>(encoded);
    }).not.toThrow();
    // @ts-expect-error assigned inside the expect closure above
    expect(result.ok).toBe(false);
    // @ts-expect-error assigned inside the expect closure above
    if (result.ok) return;
    // @ts-expect-error assigned inside the expect closure above
    expect(result.error.kind).toBe("validation");
  });

  it("does not treat a user object with extra keys as a Date envelope", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      // A user-supplied object value that happens to carry a `$bmeshDate` key.
      predicate: {
        field: "amount",
        op: "eq",
        value: { $bmeshDate: "2020", note: "hi" } as never,
      },
    };
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const predicate =
      result.value.filter && result.value.filter.kind === "predicate"
        ? result.value.filter.predicate
        : undefined;
    const value = predicate?.value as Record<string, unknown> | undefined;
    expect(value).not.toBeInstanceOf(Date);
    expect(value).toEqual({ $bmeshDate: "2020", note: "hi" });
  });

  it("does not treat a user object with extra keys as a bigint envelope", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      predicate: {
        field: "amount",
        op: "eq",
        value: { $bmeshBigInt: "5", label: 1 } as never,
      },
    };
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const predicate =
      result.value.filter && result.value.filter.kind === "predicate"
        ? result.value.filter.predicate
        : undefined;
    const value = predicate?.value;
    expect(typeof value).toBe("object");
    expect(value).toEqual({ $bmeshBigInt: "5", label: 1 });
  });
});

describe("deserializeState typed failures", () => {
  it("rejects non-base64url input without throwing", () => {
    const result = deserializeState<Row>("not base64url!!!");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("rejects valid base64url that decodes to non-JSON", () => {
    const garbage = serializeState(baseState()).slice(0, 4) + "AAAA";
    const result = deserializeState<Row>(garbage);
    expect(result.ok).toBe(false);
  });

  it("rejects a payload with an unknown version", () => {
    const json = JSON.stringify({
      version: 99,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
    });
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const result = deserializeState<Row>(encoded);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("unknown version");
  });

  it("rejects an over-cap payload before decoding", () => {
    const oversize = "A".repeat(MAX_SERIALIZED_STATE_LENGTH + 1);
    const result = deserializeState<Row>(oversize);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("maximum length");
  });
});

describe("state-url-restore-failed warning kind", () => {
  it("is assignable with each documented reason", () => {
    const events: GridWarningEvent[] = (
      ["decode", "parse", "version", "oversize", "apply"] as const
    ).map((reason) => ({
      kind: "state-url-restore-failed",
      reason,
      message: `restore failed: ${reason}`,
    }));
    expect(events).toHaveLength(5);
  });
});

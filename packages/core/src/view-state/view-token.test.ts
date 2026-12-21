import { describe, expect, it } from "vitest";
import type { ColumnFilterModel } from "../filtering/column-filter-model";
import type { ViewState } from "./view-state";
import {
  VIEW_STRING_MAX_LENGTH,
  VIEW_TOKEN_MAX_LENGTH,
  composeViewString,
  decodeViewToken,
  encodeViewToken,
  parseViewString,
} from "./view-token";

const COLUMNS = [
  "id",
  "amount",
  "status",
  "date",
  "note",
  "owner",
  "extraProperties.Currency",
] as const;
const ctx = {
  knownColumns: COLUMNS as readonly string[],
  lockVisible: new Set(["id"]),
  minWidth: 60,
};

const state = (over: Partial<ViewState> = {}): ViewState => ({
  version: 1,
  columns: {
    order: ["status", "id", "amount", "date", "note", "owner", "extraProperties.Currency"],
    widths: { id: 80, note: "auto", amount: 120 },
    hidden: ["owner"],
    pinned: { id: "start", amount: "end" },
  },
  sort: [
    { columnId: "amount", direction: "desc" },
    { columnId: "date", direction: "asc" },
  ],
  groupBy: [
    { columnId: "status", direction: "asc" },
    { columnId: "owner", direction: "desc" },
  ],
  expansionDefaults: ["collapsed", "expanded"],
  filters: {
    note: { op: "contains", value: "fx rate, 100% ~ done!" },
    status: { op: "in", values: ["open", "pen|ding", "a,b;c"] },
    amount: { op: "between", value: ["-10.5", "2000"] },
    date: { op: "gte", value: "2026-12-01" },
  },
  density: { rowHeight: 32 },
  ...over,
});

const decodeOk = (token: string, c = ctx) => {
  const r = decodeViewToken(token, c);
  if (!r.ok) throw new Error(`decode failed: ${r.error.message}`);
  return r.value;
};

describe("T-VS-10: view token round-trip", () => {
  it("encodes a realistic state to the t1 grammar", () => {
    const { token, omitted } = encodeViewToken(state());
    expect(omitted).toEqual([]);
    expect(token).toBe(
      [
        "t1",
        "s=amount.d,date.a",
        "f=note~fx%20rate%2C%20100%25%20~%20done%21,status:open|pen%7Cding|a%2Cb%3Bc,amount>-10.5<2000,date@2026-12-01_",
        "h=owner",
        "p=id.s,amount.e",
        "g=status.a,owner.d",
        "x=ce",
        "o=status,id,amount,date,note,owner,extraProperties%2ECurrency",
        "w=id.80,note.auto,amount.120",
        "d=32",
      ].join(";"),
    );
  });

  it("decodes back to an equal state", () => {
    const original = state();
    const { token } = encodeViewToken(original);
    const { state: decoded, dropped } = decodeOk(token);
    expect(dropped).toEqual([]);
    expect(decoded.columns).toEqual(original.columns);
    expect(decoded.sort).toEqual(original.sort);
    expect(decoded.groupBy).toEqual(original.groupBy);
    expect(decoded.expansionDefaults).toEqual(original.expansionDefaults);
    expect(decoded.filters).toEqual({
      ...original.filters,
      date: { op: "gte", value: "2026-12-01" },
    });
    expect(decoded.density).toEqual({ rowHeight: 32 });
    // And re-encoding is a fixed point.
    expect(encodeViewToken(decoded).token).toBe(token);
  });

  it("emits o= always and every other segment only when non-empty", () => {
    const empty: ViewState = {
      version: 1,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      groupBy: [],
      filters: {},
    };
    expect(encodeViewToken(empty).token).toBe("t1;o=");
    expect(decodeOk("t1;o=").state.columns.order).toEqual([...COLUMNS]);
  });

  it("maps open-ended ranges and date ranges, and a missing groupBy direction to asc", () => {
    const filters: Record<string, ColumnFilterModel> = {
      amount: { op: "lte", value: 99 },
      date: { op: "between", value: ["2026-01-01", "2026-12-31"] },
      owner: { op: "gte", value: "5" },
    };
    const { token, omitted } = encodeViewToken(
      state({ filters, groupBy: [{ columnId: "status" }] }),
    );
    expect(omitted).toEqual([]);
    expect(token).toContain("f=amount><99,date@2026-01-01_2026-12-31,owner>5<");
    expect(token).toContain("g=status.a");
    const decoded = decodeOk(token).state;
    expect(decoded.filters).toEqual({
      amount: { op: "lte", value: "99" },
      date: { op: "between", value: ["2026-01-01", "2026-12-31"] },
      owner: { op: "gte", value: "5" },
    });
  });

  it("reports filters the grammar cannot carry in omitted", () => {
    const { token, omitted } = encodeViewToken(
      state({ filters: { note: { op: "startsWith", value: "x" }, id: { op: "isNull" } } }),
    );
    expect(omitted).toEqual(["filters"]);
    expect(token).not.toContain("f=");
  });
});

describe("T-VS-11: unknown columns are dropped and counted", () => {
  it("drops unknown ids in every facet and reports them", () => {
    const token =
      "t1;s=ghost.a,amount.d;f=ghost~x,note~y;h=ghost,owner;p=ghost.s,id.e;g=ghost.a;" +
      "o=ghost,amount;w=ghost.100,note.90";
    const { state: decoded, dropped } = decodeOk(token);
    expect(decoded.sort).toEqual([{ columnId: "amount", direction: "desc" }]);
    expect(decoded.filters).toEqual({ note: { op: "contains", value: "y" } });
    expect(decoded.columns.hidden).toEqual(["owner"]);
    expect(decoded.columns.pinned).toEqual({ id: "end" });
    expect(decoded.groupBy).toEqual([]);
    expect(decoded.columns.widths).toEqual({ note: 90 });
    expect(decoded.columns.order).toEqual(["amount", ...COLUMNS.filter((c) => c !== "amount")]);
    expect(dropped.map((d) => d.facet).sort()).toEqual(
      ["filters", "groupBy", "hidden", "order", "pinned", "sort", "widths"].sort(),
    );
    expect(dropped).toHaveLength(7);
    expect(dropped.every((d) => d.ref === "ghost")).toBe(true);
    expect(dropped.find((d) => d.facet === "filters")?.widensResult).toBe(true);
    expect(dropped.find((d) => d.facet === "sort")?.widensResult).toBe(false);
  });

  it("appends columns missing from o= in schema order", () => {
    const { state: decoded } = decodeOk("t1;o=note,amount");
    expect(decoded.columns.order).toEqual([
      "note",
      "amount",
      "id",
      "status",
      "date",
      "owner",
      "extraProperties.Currency",
    ]);
  });
});

describe("T-VS-12: lockVisible and minWidth", () => {
  it("never hides a lockVisible column and reports it", () => {
    const { state: decoded, dropped } = decodeOk("t1;h=id,note;o=id");
    expect(decoded.columns.hidden).toEqual(["note"]);
    expect(dropped).toEqual([{ facet: "hidden", ref: "id", widensResult: false }]);
  });

  it("ignores widths below the minimum and reports them; auto and the minimum pass", () => {
    const { state: decoded, dropped } = decodeOk("t1;o=;w=id.59,amount.60,note.auto,date.10");
    expect(decoded.columns.widths).toEqual({ amount: 60, note: "auto" });
    expect(dropped.map((d) => `${d.facet}:${d.ref}`)).toEqual(["widths:id", "widths:date"]);
  });
});

describe("T-VS-13: never throws, 64 KiB cap, ! and . round-trips", () => {
  it("returns err for a malformed percent-escape in every escaped position", () => {
    for (const token of [
      "t1;o=%E0%A4%A",
      "t1;o=%",
      "t1;s=%zz.a",
      "t1;f=note~%",
      "t1;f=status:a|%G1",
      "t1;f=%ZZ~x",
      "t1;h=%C3%28",
      "t1;p=%.s",
    ]) {
      const r = decodeViewToken(token, ctx);
      expect(r.ok, token).toBe(false);
    }
  });

  it("rejects non-strings, a missing or newer version and malformed segments with err", () => {
    for (const token of [
      undefined,
      null,
      42,
      {},
      "",
      "o=id",
      "t2;o=id",
      "T1;o=id",
      "t1;s=amount",
      "t1;s=amount.x",
      "t1;p=id.z",
      "t1;g=id.q",
      "t1;w=id.abc",
      "t1;w=id.-5",
      "t1;d=0",
      "t1;x=cxe",
      "t1;f=note",
      "t1;f=amount>1",
      "t1;f=amount><",
      "t1;f=date@2026_",
      "t1;f=amount>a<b",
      "t1;f=status:",
      "t1;f=note~",
      "t1;=x",
    ]) {
      const r = decodeViewToken(token as string, ctx);
      expect(r.ok, String(token)).toBe(false);
    }
  });

  it("caps the input at 64 KiB", () => {
    expect(VIEW_TOKEN_MAX_LENGTH).toBe(65536);
    const ok = `t1;o=${"a,".repeat((VIEW_TOKEN_MAX_LENGTH - 5) / 2)}`;
    expect(ok.length).toBeLessThanOrEqual(VIEW_TOKEN_MAX_LENGTH);
    expect(decodeViewToken(ok, ctx).ok).toBe(true);
    const tooBig = `t1;o=${"a".repeat(VIEW_TOKEN_MAX_LENGTH)}`;
    const r = decodeViewToken(tooBig, ctx);
    expect(r.ok).toBe(false);
  });

  it("round-trips ! and . losslessly and keeps ! out of the token", () => {
    const original = state({
      columns: {
        order: ["extraProperties.Currency", "id", "a.b!c", "note"],
        widths: { "extraProperties.Currency": 100, "a.b!c": "auto" },
        hidden: ["a.b!c"],
        pinned: { "extraProperties.Currency": "end" },
      },
      sort: [{ columnId: "extraProperties.Currency", direction: "asc" }],
      groupBy: [{ columnId: "a.b!c", direction: "desc" }],
      filters: {
        note: { op: "contains", value: "bang! 100%! a.b" },
        "extraProperties.Currency": { op: "in", values: ["EUR", "U!S.D"] },
      },
    });
    const { token } = encodeViewToken(original);
    expect(token).not.toContain("!");
    expect(token).toContain("extraProperties%2ECurrency.a");
    const context = {
      ...ctx,
      knownColumns: ["extraProperties.Currency", "id", "a.b!c", "note"],
    };
    const { state: decoded, dropped } = decodeOk(token, context);
    expect(dropped).toEqual([]);
    expect(decoded.columns).toEqual(original.columns);
    expect(decoded.sort).toEqual(original.sort);
    expect(decoded.groupBy).toEqual(original.groupBy);
    expect(decoded.filters).toEqual(original.filters);

    // And through a composed page string.
    const page = composeViewString({ version: "v1", shell: ["standard"], tokens: [token] });
    const parsed = parseViewString(page, 1);
    expect(parsed.ok && parsed.value.tokens).toEqual([token]);
  });

  it("encodes lone surrogates without throwing", () => {
    const { token } = encodeViewToken(
      state({ filters: { note: { op: "contains", value: "a\uD800b" } } }),
    );
    expect(token).toContain("%EF%BF%BD");
  });

  it("never throws on fuzzed input", () => {
    const rand = prng(7);
    const alphabet = "t1;=,.|~:<>@_%-!aAzZ09 \u00e9\u{1F600}\uD800";
    const fragments = [
      "t1;",
      "s=",
      "f=",
      "h=",
      "p=",
      "g=",
      "x=",
      "o=",
      "w=",
      "d=",
      "id.a",
      "amount>1<2",
      "date@2026-01-01_",
      "note~x",
      "status:a|b",
      "%",
      "%E0%A4",
    ];
    for (let i = 0; i < 3000; i++) {
      let token = "";
      const parts = Math.floor(rand() * 8);
      for (let p = 0; p < parts; p++) {
        if (rand() < 0.6) token += fragments[Math.floor(rand() * fragments.length)];
        else {
          const len = Math.floor(rand() * 6);
          for (let c = 0; c < len; c++) token += alphabet[Math.floor(rand() * alphabet.length)];
        }
        if (rand() < 0.3) token += ";";
        if (rand() < 0.2) token += ",";
      }
      expect(() => decodeViewToken(token, ctx), token).not.toThrow();
      expect(() => parseViewString(token, Math.floor(rand() * 4)), token).not.toThrow();
    }
  });

  it("never throws on a hostile context", () => {
    const r = decodeViewToken("t1;o=a;w=a.5", {
      knownColumns: ["a"],
      lockVisible: new Set(),
      minWidth: Number.NaN,
    });
    expect(r.ok).toBe(true);
  });
});

describe("T-VS-14: composeViewString / parseViewString", () => {
  const t1 = encodeViewToken(state()).token;
  const t2 = encodeViewToken(
    state({ columns: { order: ["id"], widths: {}, hidden: [], pinned: {} } }),
  ).token;

  it("composes v1!layout!linked!look!token[!token]", () => {
    expect(
      composeViewString({
        version: "v1",
        shell: ["standard", "1", "compact.0.horizontal"],
        tokens: [t1],
      }),
    ).toBe(`v1!standard!1!compact.0.horizontal!${t1}`);
    expect(composeViewString({ version: "v1", shell: ["split", "0", "x"], tokens: [t1, t2] })).toBe(
      `v1!split!0!x!${t1}!${t2}`,
    );
  });

  it("parses what compose built, for one and two tokens", () => {
    const one = parseViewString(`v1!standard!1!compact.0.horizontal!${t1}`, 3);
    expect(one).toEqual({
      ok: true,
      value: { shell: ["standard", "1", "compact.0.horizontal"], tokens: [t1] },
    });
    const two = parseViewString(`v1!split!0!x!${t1}!${t2}`, 3);
    expect(two.ok && two.value.tokens).toEqual([t1, t2]);
  });

  it("round-trips shell fields that contain separators", () => {
    const shell = ["a!b", "c;d", "é"];
    const page = composeViewString({ version: "v1", shell, tokens: [t1] });
    expect(page.split("!")).toHaveLength(5);
    const parsed = parseViewString(page, 3);
    expect(parsed.ok && parsed.value.shell).toEqual(shell);
  });

  it("returns err for a wrong version, too few fields, an empty token or a bad escape", () => {
    for (const [s, n] of [
      ["", 3],
      ["v2!a!b!c!t1;o=", 3],
      ["standard!1!x!t1;o=", 3],
      ["v1!a!b!c", 3],
      ["v1!a!b!c!", 3],
      ["v1!a!b!c!t1;o=!", 3],
      ["v1!%!b!c!t1;o=", 3],
    ] as const) {
      expect(parseViewString(s, n).ok, s).toBe(false);
    }
    expect(parseViewString("x".repeat(VIEW_STRING_MAX_LENGTH + 1), 0).ok).toBe(false);
    expect(parseViewString(undefined as unknown as string, 0).ok).toBe(false);
  });
});

describe("T-VS-16: facets the token cannot carry are reported in omitted", () => {
  it("lists a user filter slot", () => {
    const withSlot = state({
      filterSlots: { user: { kind: "and", children: [] } },
    });
    const { token, omitted } = encodeViewToken(withSlot);
    expect(omitted).toEqual(["filterSlots"]);
    expect(token).not.toContain("user");
  });

  it("lists computedColumns and labels, in facet order, only when non-empty", () => {
    const { omitted } = encodeViewToken(
      state({
        columns: {
          order: ["id"],
          widths: {},
          hidden: [],
          pinned: {},
          labels: { id: "Identifier" },
        },
        computedColumns: [{ id: "net", expression: "a - b", dataType: "number" }],
        filterSlots: { user: { kind: "and", children: [] } },
      }),
    );
    expect(omitted).toEqual(["labels", "computedColumns", "filterSlots"]);
    expect(
      encodeViewToken(
        state({
          columns: { order: ["id"], widths: {}, hidden: [], pinned: {}, labels: {} },
          computedColumns: [],
          filterSlots: {},
        }),
      ).omitted,
    ).toEqual([]);
  });

  it("lists density when it has more than rowHeight", () => {
    const { token, omitted } = encodeViewToken(
      state({ density: { rowHeight: 40, headerHeight: 44 } }),
    );
    expect(omitted).toEqual(["density"]);
    expect(token).toContain("d=40");
  });
});

describe("view token property test (seeded)", () => {
  const IDS = [
    "id",
    "amount",
    "status",
    "date",
    "note",
    "owner",
    "extraProperties.Currency",
    "a.b!c",
    "x y",
    "é-1",
    "t~*'()",
  ];

  const randomState = (rand: () => number): ViewState => {
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
    const some = <T>(xs: readonly T[]): T[] => xs.filter(() => rand() < 0.4);
    const text = (): string => {
      const pool = "ab !.,;|~:<>@_%-é\u{1F600}&=+/?#";
      let out = "";
      const len = 1 + Math.floor(rand() * 8);
      for (let i = 0; i < len; i++) out += [...pool][Math.floor(rand() * [...pool].length)];
      return out;
    };
    const order = [...IDS].sort(() => rand() - 0.5);
    const filters: Record<string, ColumnFilterModel> = {};
    for (const id of some(IDS)) {
      const kind = Math.floor(rand() * 5);
      if (kind === 0) filters[id] = { op: "contains", value: text() };
      else if (kind === 1) filters[id] = { op: "in", values: [text(), text()] };
      else if (kind === 2) {
        filters[id] = { op: "between", value: [String(Math.floor(rand() * 100)), "999.25"] };
      } else if (kind === 3) filters[id] = { op: "lte", value: "2026-12-31" };
      else filters[id] = { op: "gte", value: "-0.5" };
    }
    const widths: Record<string, number | "auto"> = {};
    for (const id of some(IDS)) widths[id] = rand() < 0.3 ? "auto" : 60 + Math.floor(rand() * 400);
    const pinned: Record<string, "start" | "end"> = {};
    for (const id of some(IDS)) pinned[id] = pick(["start", "end"] as const);
    return {
      version: 1,
      columns: { order, widths, hidden: some(IDS), pinned },
      sort: some(IDS).map((columnId) => ({ columnId, direction: pick(["asc", "desc"] as const) })),
      groupBy: some(IDS).map((columnId) => ({
        columnId,
        direction: pick(["asc", "desc"] as const),
      })),
      ...(rand() < 0.5
        ? {
            expansionDefaults: Array.from({ length: 1 + Math.floor(rand() * 3) }, () =>
              pick(["collapsed", "expanded"] as const),
            ),
          }
        : {}),
      filters,
      ...(rand() < 0.5 ? { density: { rowHeight: 20 + Math.floor(rand() * 40) } } : {}),
    };
  };

  it("decode(encode(state)) restores every encodable facet, and the token is ! and ; safe", () => {
    const rand = prng(20261221);
    const context = { knownColumns: IDS, lockVisible: new Set<string>(), minWidth: 60 };
    for (let i = 0; i < 400; i++) {
      const original = randomState(rand);
      const { token, omitted } = encodeViewToken(original);
      expect(omitted).toEqual([]);
      expect(token).not.toContain("!");
      expect(token.split(";").length).toBeLessThanOrEqual(10);
      const { state: decoded, dropped } = decodeOk(token, context);
      expect(dropped).toEqual([]);
      // Order: the token's, then any missing columns in schema order (none are missing here).
      expect(decoded.columns.order).toEqual(original.columns.order);
      expect(decoded.columns.widths).toEqual(original.columns.widths);
      expect(new Set(decoded.columns.hidden)).toEqual(new Set(original.columns.hidden));
      expect(decoded.columns.pinned).toEqual(original.columns.pinned);
      expect(decoded.sort).toEqual(original.sort);
      expect(decoded.groupBy).toEqual(original.groupBy);
      expect(decoded.expansionDefaults ?? []).toEqual(original.expansionDefaults ?? []);
      expect(decoded.filters).toEqual(original.filters);
      expect(decoded.density).toEqual(original.density);
      expect(encodeViewToken(decoded).token).toBe(token);
    }
  });
});

/** mulberry32: a small seeded PRNG so failures reproduce. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

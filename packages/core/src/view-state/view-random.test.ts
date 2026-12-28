/**
 * T-VS-35: random views on random grids. Most of what the review of saved views found were
 * combinations. What has to be on screen is worked out here, without the filter and sort of the grid.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FilterExpr } from "../adapter/query";
import { Sel } from "../selection/sel";
import { diffViewState, encodeViewState, type DroppedRef, type ViewState } from "./view-state";
import { eq, marker, random, rows, schema, setup, type Harness, type Row } from "./view.harness";

const twice = { id: "twice", expression: "amount * 2", dataType: "number" };
const upper = { id: "upper", expression: "UPPER(name)", dataType: "string" };
const FIELDS = ["name", "status", "amount", "due", "done", "twice", "upper"];
const IDS = ["name", "state", "amount", "due", "done", "twice", "upper", "marker", "gone"];

afterEach(() => vi.restoreAllMocks());

// ─── What has to be on screen ──────────────────────────────────────────────────
const cell = (row: Row, name: string, view: ViewState): string | number | boolean =>
  ({
    ...row,
    state: row.status,
    twice:
      row.amount *
      Number(
        /\d+/.exec(
          view.computedColumns?.find(({ id }) => id === "twice")?.expression ?? "2",
        )?.[0] ?? 1,
      ),
    upper: row.name.toUpperCase(),
  })[name] as string | number | boolean;

type Operand = { op: string; value?: unknown; values?: unknown };
const matches = (own: string | number | boolean, { op, value, values }: Operand): boolean => {
  const as = (operand: unknown): number | string =>
    typeof own === "string"
      ? String(operand)
      : Number(operand === "false" ? 0 : operand === "true" ? 1 : operand);
  const self = typeof own === "string" ? own : Number(own);
  const list = ((values ?? value) as unknown[]) ?? [];
  // Text that is no date, such as "Name 1", is in no range of dates.
  const isDay = (one: unknown): boolean => /^\d{4}-\d\d-\d\d$/.test(String(one));
  const bounds = op === "between" ? list : [value];
  if (/^(gt|lt|between)/.test(op) && isDay(own) && !bounds.every(isDay)) return false;
  if (op === "isNull") return false;
  if (op === "isNotNull") return true;
  if (op === "eq") return self === as(value);
  if (op === "neq") return self !== as(value);
  if (op === "in") return list.some((one) => self === as(one));
  if (op === "notIn") return !list.some((one) => self === as(one));
  if (op === "gt") return self > as(value);
  if (op === "gte") return self >= as(value);
  if (op === "lt") return self < as(value);
  if (op === "lte") return self <= as(value);
  if (op === "between") return self >= as(list[0]) && self <= as(list[1]);
  if (op === "contains") return String(own).toLowerCase().includes(String(value).toLowerCase());
  if (op === "startsWith") return String(own).startsWith(String(value));
  return String(own).endsWith(String(value));
};
const passes = (row: Row, expr: FilterExpr<unknown>, view: ViewState): boolean => {
  if (expr.kind === "and") return expr.children.every((child) => passes(row, child, view));
  if (expr.kind === "or") return expr.children.some((child) => passes(row, child, view));
  if (expr.kind === "not") return !passes(row, expr.child, view);
  if (expr.kind === "id-in") return expr.ids.includes(row.id);
  if (expr.kind === "false") return false;
  return matches(cell(row, expr.predicate.field, view), expr.predicate);
};

/** What the app set, and no view has. */
interface App {
  data: readonly Row[];
  slots: Record<string, FilterExpr<unknown>>;
  search: string;
}
const expected = (view: ViewState, { data, slots, search }: App): readonly string[] =>
  data
    .filter(
      (row) =>
        row.name.toLowerCase().includes(search) &&
        Object.entries(view.filters).every(([id, model]) => matches(cell(row, id, view), model)) &&
        [...Object.values(slots), ...Object.values(view.filterSlots ?? {})].every((expr) =>
          passes(row, expr, view),
        ),
    )
    .sort((a, b) => {
      for (const { columnId, direction } of view.sort) {
        const [left, right] = [cell(a, columnId, view), cell(b, columnId, view)];
        if (left !== right) return left < right === (direction === "asc") ? -1 : 1;
      }
      if (view.sort.length > 0) return a.id < b.id ? -1 : 1;
      return data.indexOf(a) - data.indexOf(b);
    })
    .map((row) => row.id);

/** The rows of the grid; with groups, how many the top level counts. */
const onScreen = (h: Harness): readonly string[] | number => {
  if (h.grid.getViewState()!.groupBy.length === 0) return h.grid.getLoadedRowIds();
  return h.grid
    .getSnapshot()
    .rows.reduce(
      (sum, row) =>
        sum + (row.kind === "group" && row.group.level === 0 ? (row.group.rowCount ?? 0) : 0),
      0,
    );
};

// ─── What was asked for ────────────────────────────────────────────────────────
type Json = Record<string, unknown>;
/** Values as text; ticked twice is ticked once, and a tagged bigint is its number. */
const text = (value: unknown): string =>
  JSON.stringify(value, (key, v: unknown) => {
    if (typeof v !== "object" || v === null) return String(v);
    if ("$bmeshBigInt" in v) return String(v.$bmeshBigInt);
    return key === "values" && Array.isArray(v) ? [...new Set((v as unknown[]).map(text))] : v;
  });
const isNothing = (v: unknown): boolean =>
  v == null || v === "" || (typeof v === "object" && Object.keys(v).length === 0);

/** The parts of `raw` that `applied` does not have and nobody was told about. */
const unreported = (
  raw: Json,
  applied: ViewState,
  dropped: readonly DroppedRef[],
  ignored: readonly string[],
): readonly string[] => {
  const lost: string[] = [];
  const check = (has: boolean, facet: string, ref: string, isFilter = false): void => {
    const told = dropped.some((d) => d.ref === ref && (!isFilter || d.widensResult));
    if (!has && !told && !ignored.includes(facet)) lost.push(`${facet}:${ref}`);
  };
  const layout = (raw.columns ?? {}) as Record<string, Json & string[]>;
  const ours = applied.columns;
  const notSystem = (id: string): boolean => id !== "marker";
  for (const id of (layout.order ?? []).filter(notSystem))
    check(ours.order.includes(id), "order", id);
  for (const id of (layout.hidden ?? []).filter(notSystem))
    check(ours.hidden.includes(id), "hidden", id);
  for (const facet of ["widths", "pinned"] as const) {
    for (const [id, value] of Object.entries(layout[facet] ?? {})) {
      if (notSystem(id)) check(ours[facet][id] === value, facet, id);
    }
  }
  if (!isNothing(layout.labels)) check(false, "labels", "labels");
  for (const facet of ["sort", "groupBy"] as const) {
    const seen = new Set<string>();
    for (const clause of (raw[facet] ?? []) as Json[]) {
      const id = String(clause.columnId ?? clause.field);
      const own = applied[facet].find(({ columnId }) => columnId === id);
      const isSame = own && (own.direction ?? "asc") === (clause.direction ?? "asc");
      if (!seen.has(id)) check(isSame === true, facet, id);
      seen.add(id);
      if (clause.nulls === "first") check(false, facet, `${id}.nulls`);
    }
  }
  for (const [id, model] of Object.entries((raw.filters ?? {}) as Json)) {
    check(text(applied.filters[id]) === text(model), "filters", id, true);
  }
  for (const [name, expr] of Object.entries((raw.filterSlots ?? {}) as Json)) {
    check(text(applied.filterSlots?.[name]) === text(expr), "filterSlots", name, true);
  }
  for (const def of (raw.computedColumns ?? []) as Json[]) {
    const own = applied.computedColumns?.find(({ id }) => id === def.id);
    check(own?.expression === def.expression, "computedColumns", String(def.id));
  }
  const height = (raw.density as Json | undefined)?.rowHeight;
  if (raw.density != null)
    check((applied.density?.rowHeight ?? 32) === height, "density", "density");
  const known =
    "version columns sort groupBy filters filterSlots computedColumns expansionDefaults density";
  for (const [key, value] of Object.entries(raw)) {
    if (!known.split(" ").includes(key) && !isNothing(value)) {
      check(raw.version === 0 && key === "columnFilters", key, key, /filter/i.test(key));
    }
  }
  return lost;
};

// ─── The views ─────────────────────────────────────────────────────────────────
const views = ({ next, one, some }: ReturnType<typeof random>) => {
  const maybe = (key: string, value: () => unknown, chance = 0.5): Json =>
    next() < chance ? { [key]: value() } : {};
  const record = (value: (id: string) => unknown): Json =>
    Object.fromEntries(some(IDS).map((id) => [id, value(id)]));
  const operand = (): unknown =>
    one([
      0,
      30,
      60,
      "30",
      "1,000",
      "",
      "open",
      "done",
      true,
      "true",
      "Name 1",
      "2026-12-05",
      -1,
      1e21,
      { $bmeshBigInt: "9" },
    ]);
  const model = (id = "amount"): Json => {
    // Mostly what fits the column, so that views filter.
    const isNumber = id === "amount" || id === "twice";
    const value = (): unknown => (isNumber && next() < 0.7 ? one([0, 30, "60", 90]) : operand());
    const op = one([
      "eq",
      "neq",
      "gte",
      "lte",
      "gt",
      "in",
      "notIn",
      "between",
      "contains",
      "isNotNull",
    ]);
    if (op === "in" || op === "notIn")
      return { op, values: Array.from({ length: Math.floor(next() * 4) }, value) };
    if (op === "between") return { op, value: [value(), value()] };
    return op === "isNotNull" ? { op } : { op, value: value() };
  };
  const expr = (depth = 0): Json => {
    const kind =
      depth > 1 ? "predicate" : one(["predicate", "predicate", "and", "or", "not", "id-in"]);
    if (kind === "not") return { kind, child: expr(depth + 1) };
    if (kind === "id-in") return { kind, ids: some(["r1", "r2", "r3", "r99"]) };
    if (kind !== "predicate") return { kind, children: [expr(depth + 1), expr(depth + 1)] };
    const field = one([...FIELDS, "gone"]);
    const { op, value, values } = model(field);
    return {
      kind,
      predicate: { field, op, ...(op !== "isNotNull" && { value: values ?? value }) },
    };
  };
  const clauses = (name: string, max: number): Json[] =>
    some(IDS)
      .slice(0, max)
      .map((id) => ({
        [name]: id,
        direction: one(["asc", "desc"]),
        ...maybe("nulls", () => one(["first", "last"]), 0.1),
      }));
  const make = (): Json => {
    const version = next() < 0.1 ? 0 : 1;
    const name = version === 0 ? "field" : "columnId";
    return {
      version,
      columns: {
        ...maybe("order", () => some(IDS), 0.8),
        ...maybe("widths", () => record(() => one([50, 180, "auto", 0.01, 1e8]))),
        ...maybe("hidden", () => some(IDS).slice(0, 3)),
        ...maybe("pinned", () => record(() => one(["start", "end"]))),
        ...maybe("labels", () => record(() => "Label"), 0.1),
      },
      ...maybe("computedColumns", () =>
        one([
          [twice],
          [{ ...twice, expression: "amount * 3" }],
          [twice, upper],
          [upper, { ...twice, id: "name" }],
          [{ ...upper, dataType: "bogus" }],
          [],
        ]),
      ),
      ...maybe("sort", () => clauses(name, 3)),
      ...maybe("groupBy", () => clauses(name, 2), 0.3),
      ...maybe("expansionDefaults", () => [one(["collapsed", "expanded"])]),
      ...maybe(version === 0 ? "columnFilters" : "filters", () =>
        Object.fromEntries(
          some(IDS)
            .slice(0, 2)
            .map((id) => [id, model(id)]),
        ),
      ),
      ...maybe("filterSlots", () => ({
        [one(["user", "quick:a", "quick:mine", "scope"])]: expr(),
      })),
      ...maybe("density", () => ({ rowHeight: one([24, 32, 44, 0.05, 1e6]) }), 0.3),
      ...maybe(
        one(["filter", "columnFilters", "selection", "quickFilterValues"]),
        () => ({ any: 1 }),
        0.1,
      ),
    };
  };
  /** One value somewhere in the view becomes another one. */
  const damage = (view: unknown): unknown => {
    if (typeof view !== "object" || view === null || next() < 0.2) {
      return one<unknown>([
        null,
        [],
        {},
        "",
        "x",
        -1,
        0,
        1e12,
        true,
        [null],
        { kind: "and" },
        { version: 1 },
      ]);
    }
    const keys = Object.keys(view);
    if (keys.length === 0) return 5;
    const key = one(keys);
    const copy = structuredClone(view) as Json;
    copy[key] = damage(copy[key]);
    return copy;
  };
  return { make, damage };
};

const run = async (seed: number, steps: number): Promise<void> => {
  const generator = random(seed);
  const { next, one, some } = generator;
  const { make, damage } = views(generator);
  const hasSurface = next() < 0.8;
  const app: App = { data: rows, slots: {}, search: "" };
  const h = await setup({
    columnDefs: [marker, ...schema],
    surface: hasSurface && {
      searchDebounceMs: 0,
      ...(next() < 0.3 && { computedColumns: [twice as never] }),
    },
    // Every row is mounted, also below two levels of groups.
    initialViewport: { containerHeight: 10_000 },
    view: { autoWidth: { measure: (label) => label.length * 7 } },
  });
  const slot = (name: string, filter: FilterExpr<unknown> | undefined, persist?: boolean): void => {
    if (
      !h.grid.setFilterSlot(name as "scope", filter as never, {
        ...(persist === false && { persist }),
      }).ok
    )
      return;
    if (filter) app.slots[name] = filter;
    else delete app.slots[name];
  };
  const byApp: readonly (() => unknown)[] = [
    () => h.grid.setSort([{ field: one(["status", "amount"]), direction: one(["asc", "desc"]) }]),
    () => h.grid.setColumnWidth(one(["name", "marker"]), one([77, "auto"])),
    () => h.grid.expandAllGroups(),
    () => h.grid.setComputedColumns(one([[twice as never], []])),
    () => h.grid.applyColumnState({ hidden: ["twice"], widths: { twice: 99 } }),
    () => h.grid.setColumnFilter("twice", { op: "gte", value: 100 }),
    () => slot("scope", one([eq("done", true), undefined])),
    () => slot("quick:mine", one([eq("status", "done"), undefined]), false),
    () => {
      const search = one(["1", "name", ""]);
      if (h.grid.setSearch(search).ok) app.search = search;
    },
    () => {
      app.data = rows.slice(0, 5 + Math.floor(next() * 7));
      h.source.setData(app.data);
    },
    () => h.grid.setSelection(Sel.selectAll(h.grid.getSelection())),
    () => h.grid.setSelection(Sel.fromIds(some(["r1", "r2", "r3"]))),
    () => {
      const from = h.grid.getSnapshot().rows.find((row) => row.kind === "group");
      return from && h.grid.toggleGroup(from.rowId);
    },
  ];
  for (let step = 0; step < steps; step += 1) {
    one(byApp)();
    await h.settle();
    h.reset();
    const now = () => [h.grid.getState(), h.grid.getFilterSlots(), h.grid.getNormalizedColumns()];
    const [view, before] = [h.grid.getViewState()!, now()];
    const wasAll = h.grid.getSelection().base !== "none";
    const rowsBefore = expected(view, app);
    const isDamaged = next() < 0.25;
    const raw = isDamaged ? damage(make()) : make();
    const json = JSON.stringify(raw);
    const input = one([raw, json, next() < 0.1 ? json.slice(0, -3) : json]);
    const at = `seed ${seed}, step ${step}: ${json}`;

    const result = h.grid.applyViewState(input);
    expect(h.seen.publications, at).toBeLessThanOrEqual(1);
    expect(h.seen.applied.length, at).toBe(result.ok ? 1 : 0);
    if (!result.ok) {
      expect(now(), at).toEqual(before);
      expect(h.grid.getViewState()!, at).toBe(view);
      expect(h.seen.publications, at).toBe(0);
      await h.settle();
      expect(h.reasons(), at).toEqual([]);
      continue;
    }
    const { applied, dropped, ignored } = result.value;
    expect(unreported(raw as Json, applied, dropped, ignored), at).toEqual([]);
    expect(diffViewState(applied, h.grid.getViewState()!), at).toEqual([]);
    await h.settle();
    expect(diffViewState(applied, h.grid.getViewState()!), at).toEqual([]);
    const requests =
      applied.groupBy.length === 0 ? h.reasons() : h.reasons().filter((r) => r.startsWith("query"));
    expect(requests.length, `${at} ${requests.join()}`).toBeLessThanOrEqual(1);
    const wanted = expected(applied, app);
    expect(onScreen(h), at).toEqual(applied.groupBy.length === 0 ? wanted : wanted.length);
    // "All" never means other rows than it did when the user said it.
    if (wasAll && h.grid.getSelection().base !== "none") {
      expect([...wanted].sort(), at).toEqual([...rowsBefore].sort());
    }
    h.reset();
    const again = h.grid.applyViewState(
      one([encodeViewState(applied), JSON.parse(JSON.stringify(applied))]),
    );
    expect(again, at).toMatchObject({ ok: true, value: { dropped: [], ignored: [] } });
    await h.settle();
    expect([h.seen.publications, h.reasons()], at).toEqual([0, []]);
  }
};

describe("T-VS-35 random views on random grids", () => {
  const { BMESH_VIEW_SEEDS = "1-40" } = process.env;
  const [from = 1, to = from] = BMESH_VIEW_SEEDS.split("-").map(Number);
  it.each(Array.from({ length: to - from + 1 }, (_, i) => from + i))("seed %i", (seed) =>
    run(seed, 25),
  );
});

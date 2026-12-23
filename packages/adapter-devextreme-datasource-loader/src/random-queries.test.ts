import {
  computeColumns,
  InMemoryAdapter,
  Operator,
  validOperatorsByColumnType,
  type Adapter,
  type AggregationClause,
  type ColumnDef,
  type FilterExpr,
  type GroupRow,
  type Query,
  type SortClause,
} from "@bmesh/core";
import { createRestAdapter, flattenFilterParams } from "@bmesh/adapter-rest";
import { describe, expect, it } from "vitest";
import { createDataSourceLoaderAdapter, createHttpDataSourceLoaderStore } from "./index";

/**
 * INV-5: queries at random go through each adapter to a small server that knows only the request. The
 * answer is that of the in-memory adapter, or the query is refused before the request. A refusal is
 * expected only for a part that is known to have no form there.
 */
interface Row {
  id: string;
  name: string | null;
  status: string;
  units: number | null;
  price: string | null;
  open: boolean;
  day: string | null;
  at: Date;
}

const columns: ColumnDef<Row>[] = [
  { id: "name", field: "name", type: "string" },
  { id: "status", field: "status", type: "enum", values: ["a", "b, c", 'd"e'] },
  { id: "units", field: "units", type: "number" },
  { id: "price", field: "price", type: "currency", currency: "EUR" },
  { id: "open", field: "open", type: "boolean" },
  { id: "day", field: "day", type: "date" },
  { id: "at", field: "at", type: "date" },
];

const TEXTS = [
  "",
  "Ärger",
  "a,b",
  'say "hi"',
  "日本",
  "x&y=z",
  "null",
  "50%",
  "🙂",
  " ",
  "and",
  "!",
];
const VALUES: Record<string, readonly unknown[]> = {
  name: [...TEXTS, null],
  status: ["a", "b, c", 'd"e', "other"],
  units: [0, 1, -3, 2.5, 1e21, null],
  price: ["10.10", "10.1", "0.0000000001", "-3", "12345678901234567890.12", null],
  open: [true, false],
  day: ["2026-01-01", "2026-03-29", "2026-12-31", null],
  at: ["2026-01-01T00:00:00.000Z", "2026-03-29T01:30:00.123Z"].map((text) => new Date(text)),
};

/** mulberry32: the same queries for the same seed. */
const randomOf = (seed: number) => {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
  const some = <T>(most: number, make: () => T): T[] =>
    Array.from({ length: Math.floor(next() * (most + 1)) }, make);
  return { chance: (p: number): boolean => next() < p, pick, some };
};
type Random = ReturnType<typeof randomOf>;

const { pick: pickRow } = randomOf(1);
const rows: Row[] = Array.from({ length: 60 }, (_, index) => ({
  id: `r${index}`,
  ...(Object.fromEntries(
    Object.entries(VALUES).map(([field, values]) => [field, pickRow(values)]),
  ) as Omit<Row, "id">),
}));

const memory = new InMemoryAdapter<Row>({
  rows,
  columns,
  getRowId: ({ id }) => id,
  groupChildren: "inline",
  computedColumns: computeColumns(({ expression }, row) => `${expression} ${row.status}`),
});

// ─── Queries ────────────────────────────────────────────────────────────────
const LOST = [undefined, Number.NaN, Number.POSITIVE_INFINITY, 1n, new Date("no date")];

const randomFilter = (random: Random, depth: number): FilterExpr<Row> => {
  const { chance, pick, some } = random;
  if (depth > 0 && chance(0.5)) {
    const kind = pick(["and", "or", "not"] as const);
    return kind === "not"
      ? { kind, child: randomFilter(random, depth - 1) }
      : { kind, children: some(3, () => randomFilter(random, depth - 1)) };
  }
  if (chance(0.03)) return { kind: "false" };
  if (chance(0.03)) return { kind: "id-in", ids: some(4, () => pick(rows).id) };
  const column = pick(columns);
  const field = column.id as keyof Row;
  const op = pick(validOperatorsByColumnType[column.type]);
  const value = (): unknown => (chance(0.03) ? pick(LOST) : pick(VALUES[field]!));
  if (op === Operator.IsNull || op === Operator.IsNotNull) {
    return { kind: "predicate", predicate: { field, op } };
  }
  const isList = op === Operator.In || op === Operator.NotIn;
  return {
    kind: "predicate",
    predicate: {
      field,
      op,
      value: isList ? some(3, value) : op === Operator.Between ? [value(), value()] : value(),
    },
  };
};

const randomQuery = (random: Random): Query<Row> => {
  const { chance, pick, some } = random;
  const field = (): keyof Row => pick(columns).id as keyof Row;
  const query: Query<Row> = {
    range: { kind: "offset", offset: pick([0, 0, 3]), limit: pick([1, 7, 100]) },
  };
  if (chance(0.8)) query.filter = randomFilter(random, 3);
  if (chance(0.5)) {
    query.sort = some(
      3,
      (): SortClause<Row> => ({
        field: field(),
        direction: pick(["asc", "desc"]),
        ...(chance(0.1) ? { nulls: "first" } : {}),
      }),
    );
  }
  if (chance(0.3)) {
    query.groupBy = some(2, () => ({
      field: field(),
      ...(chance(0.6) ? { direction: pick(["asc", "desc"] as const) } : {}),
    }));
  }
  if (chance(0.3)) {
    let count = 0;
    query.aggregations = some(3, (): AggregationClause<Row> => {
      const fn = pick(["count", "sum", "avg", "min", "max"] as const);
      return {
        function: fn,
        as: `sum ${(count += 1)}`,
        ...(fn === "count" && chance(0.5) ? {} : { field: pick(["units", "price"] as const) }),
        ...(chance(0.1) ? { by: pick(["status", ["status", "open"]]) } : {}),
      };
    });
  }
  if (chance(0.1)) query.search = { text: pick(TEXTS), fields: ["name"], mode: "contains" };
  if (chance(0.1)) query.params = pick([{}, { status: "a" }]);
  if (chance(0.05)) {
    query.computedColumns = [{ id: "label", expression: 'the "row"', dataType: "string" }];
  }
  return query;
};

// ─── The server ─────────────────────────────────────────────────────────────
/** What `params` ask of the server here: the rows of one status. */
const withParams = ({ params, ...query }: Query<Row>): Query<Row> => {
  if (params?.["status"] === undefined) return query;
  const own: FilterExpr<Row> = {
    kind: "predicate",
    predicate: { field: "status", op: Operator.Eq, value: params["status"] },
  };
  return {
    ...query,
    filter: { kind: "and", children: query.filter ? [own, query.filter] : [own] },
  };
};

/** The server knows the types of its fields, JSON does not. */
const typed = (field: string, value: unknown): unknown =>
  Array.isArray(value)
    ? value.map((item) => typed(field, item))
    : field === "at" && typeof value === "string"
      ? new Date(value)
      : value;

const typedFilter = (filter: FilterExpr<Row>): FilterExpr<Row> => {
  if (filter.kind === "predicate") {
    const { field, value } = filter.predicate;
    return { ...filter, predicate: { ...filter.predicate, value: typed(field, value) } };
  }
  if (filter.kind === "not") return { ...filter, child: typedFilter(filter.child) };
  if (filter.kind === "and" || filter.kind === "or") {
    return { ...filter, children: filter.children.map(typedFilter) };
  }
  return filter;
};

const read = async (query: Query<Row>) => {
  const answer = await memory.getRows(withParams(query));
  if (!answer.ok) throw new Error(answer.error.message);
  return answer.value;
};

const nodeOf = ({ field, key, rowCount, aggregations, children }: GroupRow<Row>): object => ({
  field,
  key,
  rowCount,
  aggregations,
  ...(children?.kind === "groups" ? { children: children.groups.map(nodeOf) } : {}),
});

type Body = Omit<Query<Row>, "range"> & { skip: number; take: number };

const restAnswer = async ({ skip, take, ...asked }: Body): Promise<object> => {
  const answer = await read({
    ...asked,
    ...(asked.filter ? { filter: typedFilter(asked.filter) } : {}),
    range: { kind: "offset", offset: skip, limit: take },
  });
  return answer.kind === "flat" ? answer : { ...answer, groups: answer.groups.map(nodeOf) };
};

const TOKENS: Record<string, Operator> = {
  "=": Operator.Eq,
  "<>": Operator.Neq,
  ">": Operator.Gt,
  ">=": Operator.Gte,
  "<": Operator.Lt,
  "<=": Operator.Lte,
  contains: Operator.Contains,
  startswith: Operator.StartsWith,
  endswith: Operator.EndsWith,
};

/** Reads the filter array as DevExtreme.AspNet.Data does; it has one combinator per group. */
const readLoadFilter = (filter: readonly unknown[]): FilterExpr<Row> => {
  const [first, token, value] = filter;
  if (first === "!" && filter.length === 2) {
    return { kind: "not", child: readLoadFilter(token as unknown[]) };
  }
  if (typeof first === "string") {
    const op = TOKENS[String(token)];
    if (!op || filter.length !== 3) throw new Error(`No condition: ${JSON.stringify(filter)}`);
    const field = first as keyof Row;
    return { kind: "predicate", predicate: { field, op, value: typed(field, value) } };
  }
  const joins = new Set(filter.filter((_, index) => index % 2 === 1));
  const [kind] = joins;
  if (joins.size !== 1 || (kind !== "and" && kind !== "or")) {
    throw new Error(`No group: ${JSON.stringify(filter)}`);
  }
  const children = filter.filter((_, index) => index % 2 === 0) as unknown[][];
  return { kind, children: children.map(readLoadFilter) };
};

interface LoadBody {
  skip: number;
  take: number;
  filter?: unknown[];
  sort?: { selector: keyof Row; desc: boolean }[];
  group?: { selector: keyof Row; desc?: boolean }[];
  groupSummary?: { selector?: keyof Row; summaryType: "sum" }[];
  totalSummary?: { selector?: keyof Row; summaryType: "sum" }[];
  searchValue?: string;
  searchExpr?: string[];
  userData?: Record<string, string>;
}

const loadAnswer = async (body: LoadBody): Promise<object> => {
  const sums = body.groupSummary ?? body.totalSummary ?? [];
  const names = sums.map((_, index) => String(index));
  const directionOf = ({ desc }: { desc?: boolean }) => (desc ? "desc" : "asc");
  const answer = await read({
    range: { kind: "offset", offset: body.skip, limit: body.take },
    ...(body.filter ? { filter: readLoadFilter(body.filter) } : {}),
    sort: (body.sort ?? []).map((own) => ({ field: own.selector, direction: directionOf(own) })),
    groupBy: (body.group ?? []).map((own) => ({
      field: own.selector,
      direction: directionOf(own),
    })),
    aggregations: sums.map(({ selector, summaryType }, index) => ({
      function: summaryType,
      as: names[index]!,
      ...(selector ? { field: selector } : {}),
    })),
    ...(body.searchValue === undefined
      ? {}
      : { search: { text: body.searchValue, fields: body.searchExpr!, mode: "contains" } }),
    ...(body.userData ? { params: body.userData } : {}),
  });
  const { totalCount, groupCount } = answer;
  const valuesOf = (from: Readonly<Record<string, unknown>> = {}) => names.map((as) => from[as]);
  if (answer.kind === "flat") {
    return { data: answer.rows, totalCount, summary: valuesOf(answer.aggregates) };
  }
  const itemOf = ({ key, rowCount, aggregations, children }: GroupRow<Row>): object => ({
    key,
    count: rowCount,
    summary: valuesOf(aggregations),
    items: children?.kind === "groups" ? children.groups.map(itemOf) : null,
  });
  return {
    data: answer.groups.map(itemOf),
    totalCount,
    groupCount,
    ...(body.totalSummary ? { summary: valuesOf(answer.aggregates) } : {}),
  };
};

/** A query string has no types: the server reads each text as its field has it. */
const paramsAnswer = async (url: URL): Promise<object> => {
  const textOf = (field: string, text: string): unknown =>
    field === "open" ? text === "true" : field === "units" ? Number(text) : typed(field, text);
  const children = [...url.searchParams].flatMap(([name, text]): FilterExpr<Row>[] => {
    const [prefix, field, op] = name.split(".") as [string, keyof Row, Operator];
    if (prefix !== "filter") return [];
    const isList = ([Operator.In, Operator.NotIn, Operator.Between] as string[]).includes(op);
    const value = isList ? text.split(",").map((item) => textOf(field, item)) : textOf(field, text);
    return [{ kind: "predicate", predicate: { field, op, value } }];
  });
  const [skip, take] = ["skip", "take"].map((name) => Number(url.searchParams.get(name)));
  return read({
    filter: { kind: "and", children },
    range: { kind: "offset", offset: skip!, limit: take! },
  });
};

let requests = 0;
const serve = (answer: (request: Request) => Promise<object>): typeof globalThis.fetch =>
  (async (input: Request) => {
    requests += 1;
    return Response.json(await answer(input));
  }) as typeof globalThis.fetch;

// ─── The adapters ───────────────────────────────────────────────────────────
const { search, sorting, grouping, totalCount, filtering } = memory.capabilities;
const capabilities = {
  search: search!,
  sorting,
  grouping,
  totalCount,
  filtering,
  aggregations: memory.capabilities.aggregations,
  computedColumns: true,
};
const url = "http://server/rows";

const rest = createRestAdapter<Row>({
  url,
  columns,
  capabilities,
  encodeParams: (params) => params,
  fetch: serve(async (request) => {
    if (request.method === "POST") return restAnswer((await request.json()) as Body);
    const asked = Object.fromEntries(new URL(request.url).searchParams);
    return restAnswer({
      skip: Number(asked["skip"]),
      take: Number(asked["take"]),
      ...(asked["sort"] ? { sort: JSON.parse(asked["sort"]) as SortClause<Row>[] } : {}),
    });
  }),
});

const flat = createRestAdapter<Row>({
  url,
  columns,
  capabilities,
  planRequest: ({ filter, range }) => {
    if (range.kind !== "offset") throw new Error("pages by offset");
    const params = new URLSearchParams({
      skip: String(range.offset),
      take: String(range.limit),
      ...(filter ? flattenFilterParams(filter) : {}),
    });
    return { method: "GET", url: `${url}?${params}` };
  },
  fetch: serve((request) => paramsAnswer(new URL(request.url))),
});

const load = createDataSourceLoaderAdapter<Row>({
  columns,
  capabilities,
  encodeSearch: ({ text, fields }) => ({ searchValue: text, searchExpr: fields }),
  encodeParams: (params) => ({ userData: params }),
  store: createHttpDataSourceLoaderStore({
    url,
    fetch: serve(async (request) => loadAnswer((await request.json()) as LoadBody)),
  }),
});

// ─── What may be refused ────────────────────────────────────────────────────
const nodesOf = (filter: FilterExpr<Row> | undefined): FilterExpr<Row>[] => {
  if (!filter) return [];
  if (filter.kind === "not") return [filter, ...nodesOf(filter.child)];
  if (filter.kind === "and" || filter.kind === "or") {
    return [filter, ...filter.children.flatMap(nodesOf)];
  }
  return [filter];
};
const isLost = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(isLost) : LOST.some((lost) => Object.is(lost, value));
const conditionsOf = ({ filter }: Query<Row>) =>
  nodesOf(filter).flatMap((node) => (node.kind === "predicate" ? [node.predicate] : []));

const mayRefuseRest = (query: Query<Row>): boolean =>
  conditionsOf(query).some(({ value }) => isLost(value));

const mayRefuseLoad = (query: Query<Row>): boolean =>
  mayRefuseRest(query) ||
  conditionsOf(query).some(({ op }) => ["between", "in", "notIn"].includes(op)) ||
  // `or` of nothing is `false` too.
  nodesOf(query.filter).some(
    (node) =>
      node.kind === "false" ||
      node.kind === "id-in" ||
      ((node.kind === "or" || node.kind === "and") && node.children.length === 0),
  ) ||
  !!query.sort?.some(({ nulls }) => nulls === "first") ||
  !!query.aggregations?.some(({ by }) => by !== undefined) ||
  !!query.computedColumns;

const mayRefuseFlat = (query: Query<Row>): boolean => {
  const conditions = conditionsOf(query);
  const names = new Set(conditions.map(({ field, op }) => `${String(field)}.${op}`));
  return (
    names.size < conditions.length ||
    nodesOf(query.filter).some(({ kind }) => kind !== "and" && kind !== "predicate") ||
    conditions.some(({ op, value }) => {
      if (op === Operator.IsNull || op === Operator.IsNotNull) return false;
      if (value === null && (op === Operator.Eq || op === Operator.Neq)) return false;
      const values = Array.isArray(value) ? value : [value];
      const isSplit = Array.isArray(value) && value.some((item) => String(item).includes(","));
      return values.length === 0 || isSplit || values.some((item) => item == null || isLost(item));
    })
  );
};

/** What a user sees of an answer. */
const shown = async (adapter: Adapter<Row>, query: Query<Row>): Promise<unknown> => {
  const answer = await adapter.getRows(query);
  if (!answer.ok) return { error: answer.error.kind, message: answer.error.message };
  const { value } = answer;
  const { totalCount: count, groupCount } = value;
  const { aggregates } = value;
  return JSON.parse(
    JSON.stringify({
      count,
      groupCount,
      aggregates: aggregates && Object.keys(aggregates).length > 0 ? aggregates : undefined,
      rows: value.kind === "flat" ? value.rows : value.groups.map(nodeOf),
    }),
  );
};

const RUNS = Number(process.env["BMESH_RANDOM_RUNS"] ?? 1_500);
const SEED = Number(process.env["BMESH_RANDOM_SEED"] ?? 20261223);

describe.each([
  { name: "the REST adapter", adapter: rest, mayRefuse: mayRefuseRest, only: undefined },
  {
    name: "a query string of flattenFilterParams",
    adapter: flat,
    mayRefuse: mayRefuseFlat,
    only: ["range", "filter"],
  },
  { name: "the DevExtreme adapter", adapter: load, mayRefuse: mayRefuseLoad, only: undefined },
])("INV-5 queries at random through $name", ({ adapter, mayRefuse, only }) => {
  it("give the rows of the in-memory adapter, or are refused before the request", async () => {
    const random = randomOf(SEED);
    const outcomes = { same: 0, refused: 0 };
    for (let run = 0; run < RUNS; run += 1) {
      const whole = randomQuery(random);
      const query = (
        only
          ? Object.fromEntries(Object.entries(whole).filter(([key]) => only.includes(key)))
          : whole
      ) as Query<Row>;
      const before = requests;
      const answer = await shown(adapter, query);
      if ((answer as { error?: string }).error === "validation" && mayRefuse(query)) {
        expect(requests).toBe(before);
        outcomes.refused += 1;
        continue;
      }
      expect(answer, `run ${run}: ${describeQuery(query)}`).toEqual(
        await shown(memory, withParams(query)),
      );
      outcomes.same += 1;
    }
    if (process.env["BMESH_RANDOM_RUNS"]) console.log(outcomes);
    expect(outcomes.same).toBeGreaterThan(RUNS / 20);
    expect(outcomes.refused).toBeGreaterThan(RUNS / 50);
  });
});

/** JSON, with what JSON loses. */
const describeQuery = (query: Query<Row>): string =>
  JSON.stringify(query, (_key, value: unknown) =>
    typeof value === "bigint" || value === undefined || Number.isNaN(value) ? String(value) : value,
  );

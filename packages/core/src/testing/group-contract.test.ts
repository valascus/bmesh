import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import {
  InMemoryAdapter,
  type InMemoryAdapterOptions,
} from "../in-memory-adapter/in-memory-adapter";
import { groupContract, groupProblems, type GroupContract } from "./group-contract";

interface Row {
  readonly id: string;
  readonly n: unknown;
  readonly s: string;
}
const rows: readonly Row[] = [
  { id: "a", n: "1.0", s: "A" },
  { id: "b", n: "1.00", s: "a" },
  { id: "c", n: 2, s: "b" },
];
const columns: readonly ColumnDef<Row>[] = [
  { id: "n", field: "n", type: "currency", groupable: true },
  { id: "s", field: "s", type: "string", filterValue: (row) => row.s.toLowerCase() },
];
const contains = columns.map((column): ColumnDef<Row> =>
  column.id === "s" ? { ...column, filterOperators: ["contains"] } : column,
);
const getRowId = (row: Row): string => row.id;
const memory = (options: Partial<InMemoryAdapterOptions<Row>> = {}) =>
  new InMemoryAdapter<Row>({ rows, columns, getRowId, ...options });
/** A server: no children of its own. */
const server = (
  inner: InMemoryAdapter<Row>,
  change: (answer: Awaited<ReturnType<Adapter<Row>["getRows"]>>) => typeof answer = (answer) =>
    answer,
): Adapter<Row> => ({
  columns: inner.columns,
  capabilities: inner.capabilities,
  getRows: async (query, ctx) => change(await inner.getRows(query, ctx)),
});
const by = (
  groupBy: GroupContract<Row>["groupBy"],
  createAdapter: () => Adapter<Row>,
): GroupContract<Row> => ({
  createAdapter,
  getRowId,
  groupBy,
  expected: [["b", "a"], ["c"]],
});

for (const pagination of ["offset", "cursor"] as const) {
  groupContract(
    `in memory, ${pagination} pages`,
    by(["n", "s"], () => memory({ pagination })),
  );
  groupContract(
    `"only contains", ${pagination} pages`,
    by(["s", "n"], () => memory({ pagination, columns: contains })),
  );
}
groupContract(
  "small pages",
  by(["s"], () => {
    const inner = memory();
    Object.assign(inner.capabilities, { maxPageSize: 1 });
    return inner;
  }),
);
groupContract(
  "a server",
  by(["s", "n"], () => server(memory())),
);
groupContract(
  '"only contains" with inline children',
  by(["s", "n"], () => server(memory({ columns: contains, groupChildren: "inline" }))),
);
groupContract(
  '"only contains" on a server: refused',
  by(["s"], () => server(memory({ columns: contains }))),
);

describe("groupProblems finds", () => {
  it("a server that sends back other keys than its filter knows", async () => {
    const upper = server(memory({ columns: columns.map(({ ...column }) => column) }), (answer) => {
      if (!answer.ok || answer.value.kind !== "grouped") return answer;
      const groups = answer.value.groups.map((group) => ({
        ...group,
        path: group.path.map((part) => ({ ...part, key: String(part.key).toUpperCase() })),
      }));
      return { ok: true, value: { ...answer.value, groups } };
    });
    expect(await groupProblems(by(["s"], () => upper))).toEqual(
      expect.arrayContaining([
        "s = A: it says 2 rows and has [].",
        "No group has [a, b].",
        "A group has [], which you do not expect.",
      ]),
    );
  });

  it("children that are not the ones that the path finds", async () => {
    const wrong = (): Adapter<Row> => {
      const inner = memory();
      const other = memory({ rows: rows.slice(1) });
      inner.getGroupChildren = (request) => other.getGroupChildren(request);
      return inner;
    };
    expect(await groupProblems(by(["s"], wrong))).toEqual(
      expect.arrayContaining(["s = a: the filter finds [a, b], the group has [b]."]),
    );
  });

  it("groups that the author does not expect", async () => {
    const plain = (): Adapter<Row> =>
      memory({ columns: [columns[0]!, { id: "s", field: "s", type: "string" }] });
    expect(await groupProblems(by(["s"], plain))).toEqual([
      "No group has [a, b].",
      "A group has [a], which you do not expect.",
      "A group has [b], which you do not expect.",
    ]);
  });
});

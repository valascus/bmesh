import { afterAll, describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { err, gridError, ok } from "../adapter/errors";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { PatchObserver } from "../live/patch";
import {
  adapterContract,
  contractColumns,
  contractRows,
  untoldGroupChange,
  type ContractData,
  type ContractRow,
} from "./adapter-contract";

const inMemory = (): InMemoryAdapter<ContractRow> =>
  new InMemoryAdapter({
    rows: contractRows,
    columns: contractColumns,
    getRowId: (row) => row.id,
  });

adapterContract(
  "InMemoryAdapter contract",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
    }),
  {
    createCursorAdapter: () =>
      new InMemoryAdapter({
        rows: contractRows,
        columns: contractColumns,
        getRowId: (row) => row.id,
        pagination: "cursor",
      }),
    changeRow: (adapter, id, change) =>
      void (adapter as InMemoryAdapter<ContractRow>).setData(
        contractRows.map((row) => (row.id === id ? { ...row, ...change } : row)),
      ),
  },
);

describe("the rule for group rows that the query does not explain", () => {
  /** Its group rows show when they last changed; `tells`: it says so. */
  const labelled = (tells: "nothing" | "group-update" | "invalidate") => {
    const inner = inMemory();
    let observer: PatchObserver<ContractRow> | undefined;
    let label = "never";
    const adapter: Adapter<ContractRow> = {
      capabilities: inner.capabilities,
      columns: inner.columns!,
      async getRows(query) {
        const result = await inner.getRows(query);
        if (!result.ok || result.value.kind !== "grouped") return result;
        const groups = result.value.groups.map((group) => ({ ...group, meta: { label } }));
        return { ok: true, value: { ...result.value, groups } };
      },
      subscribe: (own) => ((observer = own), () => {}),
    };
    const change = (): void => {
      label = "just now";
      observer!.onPatches!([
        { kind: "cell-update", rowId: "1", field: "amount", value: 99, previousValue: 30 },
        ...(tells === "group-update"
          ? [{ kind: "group-update" as const, pathKey: "" as never, meta: { label } }]
          : []),
      ]);
      if (tells === "invalidate") observer!.onInvalidate!();
    };
    return untoldGroupChange(adapter, change);
  };
  it("is broken by an adapter that sends the new value alone", async () => {
    expect(await labelled("nothing")).toContain("nobody said so");
  });
  it("is kept with a group-update, and with an invalidate", async () => {
    expect(await labelled("group-update")).toBeUndefined();
    expect(await labelled("invalidate")).toBeUndefined();
  });
});

adapterContract(
  "InMemoryAdapter contract (filtering disabled)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { filtering: { enabled: false, operators: [] } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (no grouping)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { grouping: { enabled: false } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (sorting disabled)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { sorting: { enabled: false, multi: false } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (approximate totalCount)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { totalCount: "approximate" },
    }),
);

/** A second schema, to hold that the suite knows nothing of its own rows. */
interface Task {
  key: string;
  team: "north" | "south" | "east";
  hours: number;
}
const tasks: Task[] = [
  { key: "t1", team: "north", hours: 8 },
  { key: "t2", team: "south", hours: 3 },
  { key: "t3", team: "north", hours: 5 },
  { key: "t4", team: "east", hours: 13 },
  { key: "t5", team: "south", hours: 1 },
];
const taskData: ContractData<Task> = {
  rows: tasks,
  columns: [
    { id: "key", field: "key", type: "string" },
    { id: "team", field: "team", type: "enum", values: ["north", "south", "east"] },
    { id: "hours", field: "hours", type: "number" },
  ],
  getRowId: (task) => task.key,
  filter: {
    where: { kind: "predicate", predicate: { field: "hours", op: "gte", value: 5 } },
    ids: ["t4", "t1", "t3"],
    exported: ["t4", "t1", "t3"],
  },
  sort: { by: { field: "hours", direction: "desc" }, ids: ["t4", "t1", "t3", "t2", "t5"] },
  multiSort: {
    by: [
      { field: "team", direction: "asc" },
      { field: "hours", direction: "asc" },
    ],
    ids: ["t4", "t3", "t1", "t5", "t2"],
  },
  groups: [{ by: ["team"], ids: [["t4"], ["t1", "t3"], ["t2", "t5"]] }],
  sum: "hours",
  change: { id: "t1", values: { hours: 21 } },
};
const taskAdapter = (pagination: "offset" | "cursor" = "offset") =>
  new InMemoryAdapter<Task>({
    rows: taskData.rows,
    columns: taskData.columns,
    getRowId: taskData.getRowId,
    pagination,
  });

adapterContract("InMemoryAdapter contract (a schema of its own)", () => taskAdapter(), {
  data: taskData,
  createCursorAdapter: () => taskAdapter("cursor"),
  changeRow: (adapter, id, change) =>
    void (adapter as InMemoryAdapter<Task>).setData(
      tasks.map((task) => (task.key === id ? { ...task, ...change } : task)),
    ),
});

adapterContract(
  "InMemoryAdapter contract (a cursor adapter of its own, pages of two)",
  () => {
    const adapter = new InMemoryAdapter<Task>({
      rows: taskData.rows,
      columns: taskData.columns,
      getRowId: taskData.getRowId,
      pagination: "cursor",
      capabilities: { maxPageSize: 2 },
    });
    // Its `getRowIds` takes offsets only for offset pages, and the check asks by offset, as the grid does.
    return Object.assign(adapter, { getRowIds: undefined }) as unknown as Adapter<Task>;
  },
  { data: taskData },
);

/** The names of the checks under a suite that were skipped. */
const skippedIn = (suite: {
  readonly tasks: readonly {
    readonly name: string;
    readonly tasks?: readonly object[];
    readonly result?: { readonly state: string } | undefined;
    readonly mode: string;
  }[];
}): string[] =>
  suite.tasks.flatMap((task) =>
    task.tasks
      ? skippedIn(task as typeof suite)
      : task.mode === "skip" || task.result?.state === "skip"
        ? [task.name]
        : [],
  );

describe("a flat adapter that declares nothing", () => {
  // Vitest reads the first argument of a hook: it has to be a pattern.
  // oxlint-disable-next-line no-empty-pattern
  afterAll(({}, suite) => {
    expect(skippedIn(suite)).toEqual([
      "refuses a filter of a kind that it does not know, also inside another one",
      "says when a new value changes a group row that the query does not explain",
      "orders rows by multiple sort keys when multi-sort is declared",
      "groups and aggregates rows",
      "a group by status means its rows: the ones it brings, and the ones its path finds (INV-22)",
      "a group by status, amount means its rows: the ones it brings, and the ones its path finds (INV-22)",
      "returns validation failures for unsupported sort fields",
      "supports cursor pagination",
      "exportRows honors all-filtered scope without slicing when export is supported",
      "getRowIds returns the ids of an offset range in display order",
      "countSelection counts exactly the rows a selection filter describes",
      "summariseSelection aggregates the selected rows only",
      "matches returns the ids that are in the query",
      "exportRows returns an aborted error for a pre-aborted signal",
    ]);
  });

  adapterContract("its contract", () => ({
    capabilities: {
      pagination: "offset",
      filtering: { enabled: false, operators: [] },
      sorting: { enabled: false, multi: false },
      grouping: { enabled: false },
      aggregations: { enabled: false, functions: [] },
      totalCount: "none",
      pinnedRows: false,
      exportFormats: [],
      selectAllAcrossPages: false,
    },
    columns: contractColumns,
    async getRows({ range }, ctx) {
      if (ctx?.signal?.aborted) return err(gridError("aborted", "The query was aborted."));
      const { offset, limit } = range as { offset: number; limit: number };
      return ok({ kind: "flat", rows: contractRows.slice(offset, offset + limit) });
    },
  }));
});

/** The in-memory adapter, with an export that answers as a server may. */
const exporting = (answer: (csv: string) => unknown) => (): Adapter<ContractRow> => {
  const inner = inMemory();
  return {
    capabilities: inner.capabilities,
    columns: contractColumns,
    getRows: (query, ctx) => inner.getRows(query, ctx),
    async exportRows(request, ctx) {
      const file = await inner.exportRows(request, ctx);
      if (!file.ok) return file;
      const csv = typeof file.value === "string" ? file.value : await (file.value as Blob).text();
      return ok(answer(csv) as string);
    },
  };
};

adapterContract(
  "an export that answers a download",
  exporting((csv) => ({ kind: "download", data: new Blob([csv]), rowCount: 2 })),
);
adapterContract(
  "an export that answers bytes",
  exporting((csv) => new TextEncoder().encode(csv)),
);
describe("an export that answers a job", () => {
  // Vitest reads the first argument of a hook: it has to be a pattern.
  // oxlint-disable-next-line no-empty-pattern
  afterAll(({}, suite) => {
    expect(skippedIn(suite)).toContain(
      "exportRows honors all-filtered scope without slicing when export is supported",
    );
  });
  adapterContract(
    "its contract",
    exporting(() => ({ kind: "job", status: "queued" })),
  );
});

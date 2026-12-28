/** Adapters that are wrong in one promised way: the suite has to say so, and has to end. */
import { describe, expect, it, vi } from "vitest";
import type { Adapter, GetRowsResponse } from "../adapter/adapter";
import { gridError, err } from "../adapter/errors";
import type { Query } from "../adapter/query";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

type Check = (context: { skip: (why?: string) => never }) => unknown;
const checks: (readonly [string, Check])[] = vi.hoisted(() => []);
vi.mock("vitest", async (original) => {
  const real = await original<typeof import("vitest")>();
  let isCollecting = false;
  return {
    ...real,
    describe: Object.assign((name: string, body: () => void) => {
      if (!name.startsWith("liar")) return real.describe(name, body);
      isCollecting = true;
      body();
      isCollecting = false;
    }, real.describe),
    it: Object.assign(
      (name: string, body: Check) =>
        isCollecting ? void checks.push([name, body]) : real.it(name, body as never),
      real.it,
    ),
  };
});
const { adapterContract, contractColumns, contractRows } = await import("./adapter-contract");
type ContractRow = import("./adapter-contract").ContractRow;
type Options = import("./adapter-contract").AdapterContractOptions;

const memory = (options: object = {}) =>
  new InMemoryAdapter<ContractRow>({
    rows: contractRows,
    columns: contractColumns,
    getRowId: (row) => row.id,
    ...options,
  });

/** The names of the checks that fail. */
const failing = async (
  create: () => Adapter<ContractRow>,
  options?: Options,
): Promise<string[]> => {
  checks.length = 0;
  adapterContract("liar", create, options);
  const failed: string[] = [];
  const skipped = new Error("skipped");
  for (const [name, check] of checks) {
    try {
      await check({
        skip: () => {
          throw skipped;
        },
      });
    } catch (cause) {
      if (cause !== skipped) failed.push(name);
    }
  }
  return failed;
};

/** The in-memory adapter with another `getRows`. */
const lying =
  (
    getRows: (
      inner: InMemoryAdapter<ContractRow>,
      ...args: Parameters<Adapter<ContractRow>["getRows"]>
    ) => ReturnType<Adapter<ContractRow>["getRows"]>,
    options?: object,
  ) =>
  (): Adapter<ContractRow> => {
    const inner = memory(options);
    return {
      capabilities: inner.capabilities,
      columns: contractColumns,
      getRows: (query, context) => getRows(inner, query, context),
    };
  };
const change = async (
  answer: ReturnType<Adapter<ContractRow>["getRows"]>,
  edit: (value: GetRowsResponse<ContractRow>) => GetRowsResponse<ContractRow>,
) => {
  const result = await answer;
  return result.ok ? { ...result, value: edit(result.value) } : result;
};

describe("an adapter that lies", () => {
  it("(the harness: an honest one passes)", async () => {
    expect(await failing(() => memory())).toEqual([]);
    expect(await failing(lying((inner, ...args) => inner.getRows(...args)))).toEqual([]);
  });

  it("does not sort", async () => {
    const create = lying((inner, { sort: _, ...query }, context) => inner.getRows(query, context));
    expect(await failing(create)).not.toEqual([]);
  });

  it("counts wrong", async () => {
    const create = lying((inner, ...args) =>
      change(inner.getRows(...args), (value) => ({ ...value, totalCount: value.totalCount! + 1 })),
    );
    expect(await failing(create)).not.toEqual([]);
  });

  it("ignores an abort", async () => {
    const create = lying((inner, query) => inner.getRows(query));
    expect(await failing(create)).not.toEqual([]);
  });

  it("ignores the filter", async () => {
    const create = lying((inner, { filter: _, ...query }, context) =>
      inner.getRows(query, context),
    );
    expect(await failing(create)).not.toEqual([]);
  });

  it("gives other rows for the path of a group", async () => {
    const create = () => {
      const inner = memory();
      const { getGroupChildren } = inner;
      inner.getGroupChildren = (request) =>
        getGroupChildren.call(inner, {
          ...request,
          path: request.path.map((part) => ({ ...part, key: "matched" })),
        });
      return inner;
    };
    expect(await failing(create)).not.toEqual([]);
  });

  it("repeats a row over two cursor pages", async () => {
    const repeating = lying(
      async (inner, query, context) => {
        const { cursor } = query.range as { cursor?: string };
        const answer = await inner.getRows(query, context);
        if (!answer.ok || answer.value.kind !== "flat" || cursor === undefined) return answer;
        return change(Promise.resolve(answer), (value) =>
          value.kind === "flat" ? { ...value, rows: [contractRows[2]!, ...value.rows] } : value,
        );
      },
      { pagination: "cursor" },
    );
    expect(await failing(() => memory(), { createCursorAdapter: repeating })).not.toEqual([]);
  });

  it("ignores the offset: each page is the first one", async () => {
    const create = lying((inner, query, context) =>
      inner.getRows(
        { ...query, range: { ...query.range, offset: 0 } as Query<ContractRow>["range"] },
        context,
      ),
    );
    expect(await failing(create)).not.toEqual([]);
  });

  it("exports the rows that the filter leaves out as well", async () => {
    const create = () => {
      const inner = memory();
      const { exportRows } = inner;
      inner.exportRows = ({ filter: _, ...request }, context) =>
        exportRows.call(inner, request as never, context);
      return inner;
    };
    expect(await failing(create)).not.toEqual([]);
  });

  it("starts again at each cursor: the check fails and does not run for ever", async () => {
    let requests = 0;
    const create = lying(
      (inner, query, context) => {
        // Without this the loop has no end, and no timeout of the test runner can stop it.
        if ((requests += 1) > 1000) throw new Error("endless");
        const { cursor: _, ...range } = query.range as { cursor?: string };
        return inner.getRows({ ...query, range } as typeof query, context);
      },
      { pagination: "cursor", capabilities: { maxPageSize: 2 } },
    );
    expect(await failing(create)).not.toEqual([]);
    expect(requests).toBeLessThan(1000);
  });
});

it("a server whose cursors stand on a row, as those of Relay do, keeps the contract", async () => {
  // `after` and `before` leave out the row of the cursor: the recipe of `adapters.md`.
  const create = (): Adapter<ContractRow> => {
    const inner = memory();
    return {
      capabilities: { ...inner.capabilities, pagination: "cursor" },
      columns: contractColumns,
      async getRows({ range, ...query }, context) {
        if (range.kind !== "cursor") return err(gridError("validation", "By cursor only."));
        const all = await inner.getRows(
          { ...query, range: { kind: "offset", offset: 0, limit: 100 } },
          context,
        );
        if (!all.ok || all.value.kind !== "flat") return all;
        const list = all.value.rows;
        const { cursor, direction, limit } = range;
        const isForward = direction === "next";
        const at = list.findIndex(({ id }) => id === cursor);
        const from = isForward ? at + 1 : Math.max(0, at - limit);
        const to = isForward ? from + limit : at;
        const rows = list.slice(from, to);
        return {
          ok: true,
          value: {
            kind: "flat",
            rows,
            ...(to < list.length && { nextCursor: rows.at(-1)!.id }),
            ...(from > 0 && { prevCursor: rows[0]!.id }),
          },
        };
      },
    };
  };
  expect(await failing(() => memory(), { createCursorAdapter: create })).toEqual([]);
});

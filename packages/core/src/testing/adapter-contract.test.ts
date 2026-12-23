import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { PatchObserver } from "../live/patch";
import {
  adapterContract,
  contractColumns,
  contractRows,
  untoldGroupChange,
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

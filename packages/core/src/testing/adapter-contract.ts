import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ExportRequest } from "../adapter/export-request";
import type { FilterExpr, Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { Operator } from "../filtering/operators";
import { Sel, type Selection } from "../selection/sel";
import { groupProblems } from "./group-contract";

export interface ContractRow {
  id: string;
  status: "matched" | "break";
  amount: number;
}

export const contractRows: ContractRow[] = [
  { id: "1", status: "break", amount: 30 },
  { id: "2", status: "matched", amount: 10 },
  { id: "3", status: "break", amount: 20 },
];

export const contractColumns: ColumnDef<ContractRow>[] = [
  { id: "status", field: "status", type: "enum", values: ["matched", "break"] },
  { id: "amount", field: "amount", type: "number" },
];

export interface AdapterContractOptions {
  createCursorAdapter?: () => Adapter<ContractRow>;
  /**
   * Changes a row on the server, as another user does, and resolves once the adapter has told. Without it
   * the rules for live changes are not checked.
   */
  changeRow?: (
    adapter: Adapter<ContractRow>,
    id: string,
    change: Partial<ContractRow>,
  ) => void | Promise<void>;
}

/**
 * What an adapter with live changes left out. A grid that shows groups reads them again only for a field
 * that its query names (ADR-0003), so the adapter says it when a group row changed for another reason: with
 * a `group-update`, or `onInvalidate`. Undefined when it did, or when no group row changed.
 */
export const untoldGroupChange = async (
  adapter: Adapter<ContractRow>,
  change: () => void | Promise<void>,
): Promise<string | undefined> => {
  // The groups are by status, and no sum is asked for: nothing here names the amount.
  const query: Query<ContractRow> = {
    range: { kind: "offset", offset: 0, limit: 10 },
    groupBy: [{ field: "status" }],
  };
  const groups = async (): Promise<string> => {
    const result = await adapter.getRows(query);
    if (!result.ok || result.value.kind !== "grouped") return "no groups";
    return JSON.stringify(result.value.groups.map(({ children: _rows, ...group }) => group));
  };
  const before = await groups();
  let isTold = false;
  const stop = adapter.subscribe?.({
    onPatches: (patches) => void (isTold ||= patches.some(({ kind }) => kind === "group-update")),
    onInvalidate: () => void (isTold = true),
  });
  await change();
  stop?.();
  const after = await groups();
  return before === after || isTold ? undefined : `${before} became ${after}, and nobody said so`;
};

export const adapterContract = (
  name: string,
  createAdapter: () => Adapter<ContractRow>,
  options: AdapterContractOptions = {},
): void => {
  describe(name, () => {
    it("declares capabilities", () => {
      const adapter = createAdapter();
      expect(typeof adapter.capabilities.filtering.enabled).toBe("boolean");
      expect(["exact", "approximate", "none"]).toContain(adapter.capabilities.totalCount);
    });

    it("filters, sorts, and paginates rows", async () => {
      const adapter = createAdapter();
      const caps = adapter.capabilities;
      const query: Query<ContractRow> = {
        range: { kind: "offset", offset: 0, limit: caps.filtering.enabled ? 1 : 10 },
      };
      if (caps.filtering.enabled) {
        query.filter = {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        };
      }
      if (caps.sorting.enabled) {
        query.sort = [{ field: "amount", direction: "asc" }];
      }

      const result = await adapter.getRows(query);
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.value.kind).toBe("flat");
      if (result.value.kind !== "flat") {
        throw new Error("expected flat rows");
      }

      if (caps.filtering.enabled) {
        // The filter narrows to the two "break" rows; the offset window slices to one.
        // With sorting the first break row by amount-asc is id "3" (20); without
        // sorting the first break row in source order is id "1" (30).
        const expectedRow = caps.sorting.enabled
          ? { id: "3", status: "break", amount: 20 }
          : { id: "1", status: "break", amount: 30 };
        expect(result.value.rows).toEqual([expectedRow]);
        if (caps.totalCount === "exact") {
          expect(result.value.totalCount).toBe(2);
        }
      } else {
        // No filter is sent when filtering is unsupported: every row is in scope.
        expect(result.value.rows.length).toBe(contractRows.length);
        if (caps.totalCount === "exact") {
          expect(result.value.totalCount).toBe(contractRows.length);
        }
      }
    });

    it("refuses a filter of a kind that it does not know, also inside another one", async () => {
      const adapter = createAdapter();
      // A grid of a later version may send it. Without it the answer has other rows than were asked for.
      const unknown = { kind: "of-a-later-version" } as unknown as FilterExpr<ContractRow>;
      for (const filter of [
        unknown,
        { kind: "not", child: unknown },
        { kind: "and", children: [unknown] },
        { kind: "or", children: [unknown, { kind: "false" }] },
        // It is no `and`, whatever it has in it.
        { ...unknown, children: [{ kind: "false" }] },
      ] as FilterExpr<ContractRow>[]) {
        const result = await adapter
          .getRows({ range: { kind: "offset", offset: 0, limit: 10 }, filter })
          .catch(() => ({ ok: false }));
        expect(result.ok, JSON.stringify(filter)).toBe(false);
      }
    });

    it("says when a new value changes a group row that the query does not explain", async () => {
      const { changeRow } = options;
      const adapter = createAdapter();
      if (!changeRow || !adapter.subscribe || !adapter.capabilities.grouping.enabled) return;
      expect(
        await untoldGroupChange(adapter, () => changeRow(adapter, "1", { amount: 99 })),
      ).toBeUndefined();
    });

    it("orders rows by multiple sort keys when multi-sort is declared", async () => {
      const adapter = createAdapter();
      const caps = adapter.capabilities;
      if (!caps.sorting.enabled || !caps.sorting.multi) {
        // The adapter does not declare multi-key sorting: the ordering of a
        // multi-clause sort is unspecified, so this assertion only applies when
        // sorting.multi is supported. (Skipped for the sorting-disabled variant.)
        return;
      }

      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: contractRows.length },
        sort: [
          { field: "status", direction: "asc" },
          { field: "amount", direction: "asc" },
        ],
      });

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.value.kind).toBe("flat");
      if (result.value.kind !== "flat") {
        throw new Error("expected flat rows");
      }
      // Primary key status asc ("break" < "matched") clusters the two break rows
      // first; the secondary key amount asc orders them id "3" (20) before id "1"
      // (30), then the lone matched row id "2" (10) last.
      expect(result.value.rows.map((row) => row.id)).toEqual(["3", "1", "2"]);
    });

    // Abort handling is an intentional universal baseline guarantee for ALL
    // adapters regardless of their declared AdapterCapabilities, so this test
    // runs unconditionally.
    it("returns aborted results through GridError", async () => {
      const adapter = createAdapter();
      const controller = new AbortController();
      controller.abort();

      const result = await adapter.getRows(
        { range: { kind: "offset", offset: 0, limit: 1 } },
        { signal: controller.signal },
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("aborted");
      }
    });

    it("groups and aggregates rows", async () => {
      const adapter = createAdapter();
      if (!adapter.capabilities.grouping.enabled || !adapter.capabilities.aggregations.enabled) {
        // Grouping/aggregation is not declared: nothing to assert against.
        return;
      }
      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 10 },
        groupBy: [{ field: "status" }],
        aggregations: [{ function: "sum", field: "amount", as: "sum" }],
      });

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.value.kind).toBe("grouped");
      if (result.value.kind !== "grouped") {
        throw new Error("expected grouped rows");
      }
      expect(result.value.groups[0]).toMatchObject({
        kind: "group",
        key: "break",
        rowCount: 2,
        aggregations: { sum: 50 },
      });
      // T0.9: totalCount is the logical leaf-row count; groupCount is the top-level
      // group count. Over contractRows: 3 leaf rows across 2 status groups.
      if (adapter.capabilities.totalCount !== "none") {
        expect(result.value.totalCount).toBe(3);
        expect(result.value.groupCount).toBe(2);
      }
    });

    it("a group means its rows: the ones it brings, and the ones its path finds (INV-22)", async () => {
      const { grouping } = createAdapter().capabilities;
      if (!grouping.enabled) return;
      const contract = { createAdapter, getRowId: (row: ContractRow) => row.id };
      const byStatus = [["1", "3"], ["2"]];
      const all = [["1"], ["2"], ["3"]];
      expect(await groupProblems({ ...contract, groupBy: ["status"], expected: byStatus })).toEqual(
        [],
      );
      if ((grouping.maxDepth ?? 2) < 2) return;
      expect(
        await groupProblems({ ...contract, groupBy: ["status", "amount"], expected: all }),
      ).toEqual([]);
    });

    it("returns validation failures for unsupported sort fields", async () => {
      const adapter = createAdapter();
      if (!adapter.capabilities.sorting.enabled) {
        // Sorting is not declared: the adapter's response to an unknown sort field
        // is unspecified, so this assertion only applies when sorting is supported.
        return;
      }
      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 1 },
        sort: [{ field: "missing" as keyof ContractRow & string, direction: "asc" }],
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("validation");
      }
    });

    if (options.createCursorAdapter) {
      it("supports cursor pagination", async () => {
        const adapter = options.createCursorAdapter?.();
        if (!adapter) {
          throw new Error("expected cursor adapter");
        }

        const first = await adapter.getRows({
          range: { kind: "cursor", direction: "next", limit: 2 },
          sort: [{ field: "amount", direction: "asc" }],
        });

        expect(first.ok).toBe(true);
        if (!first.ok || !first.value.nextCursor) {
          throw new Error("expected first cursor page");
        }
        expect(first.value.kind).toBe("flat");
        if (first.value.kind !== "flat") {
          throw new Error("expected flat rows");
        }
        expect(first.value.rows.map((row) => row.id)).toEqual(["2", "3"]);

        const second = await adapter.getRows({
          range: { kind: "cursor", cursor: first.value.nextCursor, direction: "next", limit: 2 },
          sort: [{ field: "amount", direction: "asc" }],
        });

        expect(second.ok).toBe(true);
        if (second.ok) {
          expect(second.value.kind).toBe("flat");
          if (second.value.kind !== "flat") {
            throw new Error("expected flat rows");
          }
          expect(second.value.rows.map((row) => row.id)).toEqual(["1"]);
          expect(second.value.nextCursor).toBeUndefined();
        }

        const previous = await adapter.getRows({
          range: { kind: "cursor", cursor: first.value.nextCursor, direction: "prev", limit: 2 },
          sort: [{ field: "amount", direction: "asc" }],
        });

        expect(previous.ok).toBe(true);
        if (previous.ok) {
          expect(previous.value.kind).toBe("flat");
          if (previous.value.kind !== "flat") {
            throw new Error("expected flat rows");
          }
          expect(previous.value.rows.map((row) => row.id)).toEqual(["2", "3"]);
          expect(previous.value.prevCursor).toBeUndefined();
        }
      });
    }

    it("exportRows honors all-filtered scope without slicing when export is supported", async () => {
      const adapter = createAdapter();
      if (!adapter.exportRows || adapter.capabilities.exportFormats.length === 0) return;
      const caps = adapter.capabilities;

      const request: ExportRequest<ContractRow> = {
        scope: "all-filtered",
        format: adapter.capabilities.exportFormats[0] ?? "csv",
      };
      if (caps.filtering.enabled) {
        request.filter = {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        };
      }
      if (caps.sorting.enabled) {
        request.sort = [{ field: "amount", direction: "asc" }];
      }

      const result = await adapter.exportRows(request);

      expect(result.ok).toBe(true);
      if (result.ok) {
        const text = typeof result.value === "string" ? result.value : "";
        // Both "break" rows must be present (no pagination slice to 1); without a
        // filter every matching row is still exported in full.
        expect(text).toContain("20");
        expect(text).toContain("30");
      }
    });

    // Abort handling is an intentional universal baseline guarantee for ALL
    // adapters regardless of their declared AdapterCapabilities, so this test
    // runs unconditionally (gated only on the optional exportRows method existing).
    // Selection seams (master plan §7.5): each is optional and gates its own case (INV-23).
    const breaks = Sel.selectAll(
      Sel.empty<ContractRow>(
        {
          filter: {
            kind: "predicate",
            predicate: { field: "status", op: Operator.Eq, value: "break" },
          },
        },
        [],
      ),
    );
    const signal = new AbortController().signal;

    it("getRowIds returns the ids of an offset range in display order", async () => {
      const adapter = createAdapter();
      if (!adapter.getRowIds || !adapter.capabilities.sorting.enabled) return;
      const range = { kind: "offset", offset: 1, limit: 2 } as const;
      const ids = await adapter.getRowIds({
        query: { range, sort: [{ field: "amount", direction: "asc" }] },
        range,
        signal,
      });
      expect(ids).toEqual({ ok: true, value: ["3", "1"] });
    });

    it("countSelection counts exactly the rows a selection filter describes", async () => {
      const adapter = createAdapter();
      if (!adapter.countSelection || !adapter.capabilities.filtering.enabled) return;
      const count = (selection: Selection<ContractRow>) =>
        adapter.countSelection!({ filter: Sel.toFilter(selection), signal });
      expect(await count(breaks)).toEqual({ ok: true, value: 2 });
      expect(await count(Sel.toggleRow(breaks, "1", null, false))).toEqual({ ok: true, value: 1 });
      expect(await count(Sel.fromIds(["2", "missing"]))).toEqual({ ok: true, value: 1 });
      // An exception outside the scope changes nothing.
      expect(await count(Sel.toggleRow(breaks, "2", null, false))).toEqual({ ok: true, value: 2 });
      expect(await count(Sel.fromIds([]))).toEqual({ ok: true, value: 0 });
    });

    it("summariseSelection aggregates the selected rows only", async () => {
      const adapter = createAdapter();
      if (!adapter.summariseSelection || !adapter.capabilities.filtering.enabled) return;
      const summary = await adapter.summariseSelection({
        filter: Sel.toFilter(Sel.toggleRow(breaks, "1", null, false)),
        dimensions: [{ field: "amount", function: "sum", as: "amount", by: "status" }],
        signal,
      });
      expect(summary.ok && summary.value).toMatchObject({
        count: 1,
        source: "adapter",
        byDimension: [{ dimension: "break", value: 20 }],
      });
    });

    it("matches returns the ids that are in the query", async () => {
      const adapter = createAdapter();
      if (!adapter.matches || !adapter.capabilities.filtering.enabled) return;
      const { filter } = breaks.scope;
      const found = await adapter.matches({
        query: filter ? { filter } : {},
        ids: ["1", "2", "missing"],
        signal,
      });
      expect(found).toEqual({ ok: true, value: new Set(["1"]) });
    });

    it("exportRows returns an aborted error for a pre-aborted signal", async () => {
      const adapter = createAdapter();
      if (!adapter.exportRows) return;
      const controller = new AbortController();
      controller.abort();
      const result = await adapter.exportRows(
        { scope: "all-filtered", format: "csv" },
        { signal: controller.signal },
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("aborted");
    });
  });
};

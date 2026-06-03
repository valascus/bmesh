import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ExportRequest } from "../adapter/export-request";
import type { Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { Operator } from "../filtering/operators";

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
}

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

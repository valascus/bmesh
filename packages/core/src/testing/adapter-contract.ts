import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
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
      expect(adapter.capabilities.filtering.enabled).toBe(true);
      expect(adapter.capabilities.totalCount).toBe("exact");
    });

    it("filters, sorts, and paginates rows", async () => {
      const adapter = createAdapter();
      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 1 },
        filter: {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        },
        sort: [{ field: "amount", direction: "asc" }],
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.kind).toBe("flat");
        if (result.value.kind !== "flat") {
          throw new Error("expected flat rows");
        }
        expect(result.value.rows).toEqual([{ id: "3", status: "break", amount: 20 }]);
        expect(result.value.totalCount).toBe(2);
      }
    });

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
      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 10 },
        groupBy: [{ field: "status" }],
        aggregations: [{ function: "sum", field: "amount", as: "sum" }],
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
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
      }
    });

    it("returns validation failures for unsupported query fields", async () => {
      const adapter = createAdapter();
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

      const result = await adapter.exportRows({
        scope: "all-filtered",
        format: "csv",
        filter: {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        },
        sort: [{ field: "amount", direction: "asc" }],
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        // Both "break" rows must be present (no pagination slice to 1).
        const text = typeof result.value === "string" ? result.value : "";
        expect(text).toContain("20");
        expect(text).toContain("30");
      }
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

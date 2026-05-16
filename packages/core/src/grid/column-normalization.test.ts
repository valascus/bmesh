import { describe, expect, it } from "vitest";
import { normalizeColumns } from "./column-normalization";
import type { ColumnDef } from "../columns/column-def";
import type { ColumnOverlay } from "./column-overlay";

interface Row {
  id: string;
  amount: number;
  name: string;
}

const schema: ColumnDef<Row>[] = [
  { id: "amount", field: "amount", type: "number" },
  { id: "name", field: "name", type: "string" },
];

describe("normalizeColumns", () => {
  it("returns schema-only render list when overlays are absent", () => {
    const r = normalizeColumns<Row>({ schema, overlays: [] });
    expect(r.ok && r.value.map((c) => c.id)).toEqual(["amount", "name"]);
    expect(r.ok && r.value.every((c) => c.kind === "schema")).toBe(true);
  });

  it("marks field-backed schema columns as copyable", () => {
    const r = normalizeColumns<Row>({ schema, overlays: [] });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.map((c) => [c.id, c.copyable])).toEqual([
      ["amount", true],
      ["name", true],
    ]);
  });

  it("marks custom schema columns copyable only when they declare a field", () => {
    const r = normalizeColumns<Row>({
      schema: [
        { id: "custom-field", field: "amount", type: "custom" },
        { id: "custom-display", type: "custom", valueGetter: (row) => row.amount * 2 },
      ],
      overlays: [],
    });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.map((c) => [c.id, c.copyable])).toEqual([
      ["custom-field", true],
      ["custom-display", false],
    ]);
  });

  it("marks view-only custom columns copyable when they declare valueGetter", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "computed", type: "custom", valueGetter: (row) => row.amount * 2 },
    ];
    const r = normalizeColumns<Row>({ schema, overlays });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.find((c) => c.id === "computed")?.copyable).toBe(true);
  });

  it("marks actions columns non-copyable", () => {
    const r = normalizeColumns<Row>({
      schema: [{ id: "schema-actions", type: "actions", actions: [] }],
      overlays: [{ id: "row-actions", type: "actions", actions: [] }],
    });
    if (!r.ok) throw new Error("expected ok");
    expect(r.value.map((c) => [c.id, c.copyable])).toEqual([
      ["schema-actions", false],
      ["row-actions", false],
    ]);
  });

  it("merges overlay onto matching schema column", () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "amount", header: "Amount", width: 120 }];
    const r = normalizeColumns<Row>({ schema, overlays });
    if (!r.ok) throw new Error("expected ok");
    const amount = r.value.find((c) => c.id === "amount");
    expect(amount?.kind).toBe("schema");
    if (amount?.kind === "schema") {
      expect(amount.overlay?.header).toBe("Amount");
      expect(amount.overlay?.width).toBe(120);
    }
  });

  it("appends view-only actions column", () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "row-actions", type: "actions", actions: [] }];
    const r = normalizeColumns<Row>({ schema, overlays });
    expect(r.ok && r.value.map((c) => c.id)).toEqual(["amount", "name", "row-actions"]);
  });

  it("rejects view-only entry that declares a field", () => {
    const overlays = [
      { id: "fake", type: "custom" as const, valueGetter: () => 0, field: "amount" },
    ] as unknown as ColumnOverlay<Row>[];
    const r = normalizeColumns<Row>({ schema, overlays });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.kind).toBe("validation");
  });

  it("rejects overlay that attempts to change type", () => {
    const overlays = [{ id: "amount", type: "currency" }] as unknown as ColumnOverlay<Row>[];
    const r = normalizeColumns<Row>({ schema, overlays });
    expect(r.ok).toBe(false);
  });

  it("rejects duplicate ids within adapter.columns", () => {
    const dup: ColumnDef<Row>[] = [...schema, { id: "amount", field: "amount", type: "number" }];
    const r = normalizeColumns<Row>({ schema: dup, overlays: [] });
    expect(r.ok).toBe(false);
  });

  it("rejects duplicate ids within the overlays array", () => {
    const overlays: ColumnOverlay<Row>[] = [
      { id: "amount", header: "A" },
      { id: "amount", header: "B" },
    ];
    const r = normalizeColumns<Row>({ schema, overlays });
    expect(r.ok).toBe(false);
  });

  it("rejects view-only id that collides with a schema id when it carries a view-only-only field", () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "amount", type: "actions", actions: [] }];
    const r = normalizeColumns<Row>({ schema, overlays });
    expect(r.ok).toBe(false);
  });

  it("rejects state.sort referencing a view-only column", () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "row-actions", type: "actions", actions: [] }];
    const r = normalizeColumns<Row>({
      schema,
      overlays,
      stateRefs: { sortIds: ["row-actions"], filterIds: [], groupIds: [], aggIds: [] },
    });
    expect(r.ok).toBe(false);
  });

  it("rejects view-only custom column without valueGetter (cannot resolve value)", () => {
    const overlays: ColumnOverlay<Row>[] = [{ id: "computed", type: "custom" }];
    const r = normalizeColumns<Row>({ schema, overlays });
    expect(r.ok).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { InMemoryAdapter } from "./in-memory-adapter";

describe("InMemoryAdapter", () => {
  it("constructs with rows and column definitions", () => {
    interface TestRow {
      id: string;
      name: string;
      amount: number;
    }

    const rows: TestRow[] = [
      { id: "1", name: "Alice", amount: 100 },
      { id: "2", name: "Bob", amount: 200 },
    ];

    const adapter = new InMemoryAdapter({
      rows,
      columns: [
        { type: "string", field: "id" },
        { type: "string", field: "name" },
        { type: "number", field: "amount" },
      ],
      getRowId: (row) => row.id,
    });

    expect(adapter).toBeDefined();
    expect(adapter.capabilities).toBeDefined();
  });

  it("implements Adapter contract shape", () => {
    interface TestRow {
      id: string;
      name: string;
    }

    const adapter = new InMemoryAdapter({
      rows: [],
      columns: [
        { type: "string", field: "id" },
        { type: "string", field: "name" },
      ],
      getRowId: (row) => row.id,
    });

    expect(adapter.capabilities).toBeDefined();
    expect(typeof adapter.getRows).toBe("function");
  });
});

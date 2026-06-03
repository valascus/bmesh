import { describe, expect, it } from "vitest";
import type { ExportRequest, ExportSelectionPayload } from "./export-request";
import { isAllFilteredRequest, isSelectionRequest } from "./export-request";

interface Row {
  id: string;
  amount: number;
}

describe("ExportRequest", () => {
  it("models an all-filtered request without a range", () => {
    const request: ExportRequest<Row> = {
      scope: "all-filtered",
      format: "csv",
      sort: [{ field: "amount", direction: "asc" }],
    };
    // @ts-expect-error range is intentionally absent from ExportRequest
    void request.range;
    expect(isAllFilteredRequest(request)).toBe(true);
    expect(isSelectionRequest(request)).toBe(false);
  });

  it("models an all-matching selection request carrying only excludedRowIds", () => {
    const selection: ExportSelectionPayload = { kind: "all-matching", excludedRowIds: ["2"] };
    const request: ExportRequest<Row> = {
      scope: "selection",
      format: "csv",
      filter: { kind: "predicate", predicate: { field: "amount", op: "gt" as never, value: 0 } },
      selection,
    };
    expect(isSelectionRequest(request)).toBe(true);
  });
});

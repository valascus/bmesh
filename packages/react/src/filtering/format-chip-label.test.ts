import { describe, expect, it } from "vitest";
import type { FormatContext, NormalizedColumn } from "@bmesh/core";
import { formatChipLabel } from "./format-chip-label";

interface Row {
  amount: number;
  status: string;
  active: boolean;
  settledAt: string;
}

const formatContext = (locale: string): FormatContext => ({
  locale,
  messages: {},
  now: () => 0,
});

const messages = (key: string, fallback: string): string => fallback;

const schemaColumn = (column: NormalizedColumn<Row>): NormalizedColumn<Row> => column;

describe("formatChipLabel", () => {
  it("formats a currency between filter in de-DE locale", () => {
    const column = schemaColumn({
      kind: "schema",
      id: "amount",
      copyable: true,
      column: { id: "amount", field: "amount", type: "currency", currency: "EUR" },
      overlay: { id: "amount", header: "Amount" },
    });
    const formatter = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });

    expect(
      formatChipLabel({
        column,
        model: { op: "between", value: [10, 20] },
        formatContext: formatContext("de-DE"),
        messages,
      }),
    ).toBe(`Amount Between ${formatter.format(10)} - ${formatter.format(20)}`);
  });

  it("formats enum in filters with enum labels", () => {
    const column = schemaColumn({
      kind: "schema",
      id: "status",
      copyable: true,
      column: { id: "status", field: "status", type: "enum", values: ["open", "closed"] },
      overlay: { id: "status", enumLabels: { open: "Open", closed: "Closed" } },
    });

    expect(
      formatChipLabel({
        column,
        model: { op: "in", values: ["open", "closed"] },
        formatContext: formatContext("en-US"),
        messages,
      }),
    ).toBe("status In Open, Closed");
  });

  it("formats boolean eq filters", () => {
    const column = schemaColumn({
      kind: "schema",
      id: "active",
      copyable: true,
      column: { id: "active", field: "active", type: "boolean" },
      overlay: {
        id: "active",
        header: "Active",
        booleanLabels: { true: "Active", false: "Paused" },
      },
    });

    expect(
      formatChipLabel({
        column,
        model: { op: "eq", value: false },
        formatContext: formatContext("en-US"),
        messages,
      }),
    ).toBe("Active Equals Paused");
  });

  it("shows the day that was picked, also in a column with a time zone", () => {
    const column = schemaColumn({
      kind: "schema",
      id: "settledAt",
      copyable: true,
      column: { id: "settledAt", field: "settledAt", type: "date" },
    });
    const label = (timeZone: string) =>
      formatChipLabel({
        column: {
          ...column,
          overlay: { id: "settledAt", dateFormat: { dateStyle: "short", timeZone } },
        } as typeof column,
        model: { op: "eq", value: "2026-05-18" },
        formatContext: formatContext("en-GB"),
        messages,
      });
    for (const zone of ["Pacific/Kiritimati", "UTC", "Pacific/Pago_Pago"]) {
      expect(label(zone)).toContain("18/05/2026");
    }
  });

  it("formats date-only YYYY-MM-DD values through the date display pipeline", () => {
    const column = schemaColumn({
      kind: "schema",
      id: "settledAt",
      copyable: true,
      column: { id: "settledAt", field: "settledAt", type: "date" },
      overlay: {
        id: "settledAt",
        header: "Settled",
        dateFormat: { year: "numeric", month: "2-digit", day: "2-digit" },
      },
    });
    const expected = new Intl.DateTimeFormat("en-GB", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(2026, 4, 18));

    expect(
      formatChipLabel({
        column,
        model: { op: "eq", value: "2026-05-18" },
        formatContext: formatContext("en-GB"),
        messages,
      }),
    ).toBe(`Settled Equals ${expected}`);
  });
});

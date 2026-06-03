import type { NormalizedColumn } from "@hbfs-grid/core";
import type { CellRendererProps, RenderContext } from "@hbfs-grid/react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { defineConfidenceColumn, defineDeltaColumn, defineStatusColumn } from "./define-columns";

interface Row {
  status: string;
  delta: number;
  confidence: number;
}

const column = {
  kind: "view-only",
  id: "x",
  overlay: { id: "x" },
  copyable: true,
} as NormalizedColumn<Row>;
const ctx = { locale: "en-US", messages: {}, now: () => 0 } as unknown as RenderContext<Row>;
const renderProps = (value: unknown): CellRendererProps<Row> => ({
  value,
  row: { status: "matched", delta: 1, confidence: 0.5 },
  rowId: "r1",
  column,
  ctx,
});

afterEach(() => cleanup());

describe("defineStatusColumn", () => {
  const overlay = defineStatusColumn<Row>({
    id: "status",
    values: { matched: { tone: "success", label: "Matched" } },
  });

  it("co-produces a formatValue matching the badge text", () => {
    expect(overlay.id).toBe("status");
    expect(overlay.formatValue?.("matched", renderProps("matched").row, column, ctx)).toBe(
      "Matched",
    );
    expect(overlay.formatValue?.("frozen", renderProps("frozen").row, column, ctx)).toBe("frozen");
    expect(overlay.formatValue?.(null, renderProps(null).row, column, ctx)).toBe("");
  });

  it("renders the StatusCell through renderCell", () => {
    render(<>{overlay.renderCell?.(renderProps("matched"))}</>);
    expect(screen.getByText("Matched").classList.contains("hbfs-grid-cell-tone-success")).toBe(
      true,
    );
  });
});

describe("defineDeltaColumn", () => {
  const overlay = defineDeltaColumn<Row>({ id: "delta" });

  it("formatValue mirrors the resolved delta text", () => {
    expect(overlay.formatValue?.(5, renderProps(5).row, column, ctx)).toBe("5");
    expect(overlay.formatValue?.(-0, renderProps(-0).row, column, ctx)).toBe("0");
    expect(overlay.formatValue?.(NaN, renderProps(NaN).row, column, ctx)).toBe("");
  });

  it("renders the DeltaCell through renderCell", () => {
    render(<>{overlay.renderCell?.(renderProps(-4))}</>);
    expect(screen.getByLabelText("Down -4").classList.contains("hbfs-grid-cell-tone-danger")).toBe(
      true,
    );
  });

  describe("with a format function", () => {
    const formatted = defineDeltaColumn<Row>({
      id: "delta",
      format: (value) => `$${value.toLocaleString("en-US")}`,
    });

    it("drives formatValue (copy/CSV/ARIA) from the same display string", () => {
      expect(formatted.formatValue?.(1200, renderProps(1200).row, column, ctx)).toBe("$1,200");
      // empty values still format to an empty string for export.
      expect(formatted.formatValue?.(NaN, renderProps(NaN).row, column, ctx)).toBe("");
    });

    it("renders the badge text and aria-label from the same display string (no drift)", () => {
      render(<>{formatted.renderCell?.(renderProps(1200))}</>);
      const badge = screen.getByLabelText("Up $1,200");
      expect(badge.textContent).toContain("$1,200");
      expect(badge.textContent).not.toContain("1200");
    });

    it("leaves empty values as a no-value badge", () => {
      render(<>{formatted.renderCell?.(renderProps(NaN))}</>);
      expect(screen.getByLabelText("No value")).not.toBeNull();
    });
  });
});

describe("defineConfidenceColumn", () => {
  const overlay = defineConfidenceColumn<Row>({ id: "confidence" });

  it("formatValue mirrors the resolved confidence percent", () => {
    expect(overlay.formatValue?.(0.42, renderProps(0.42).row, column, ctx)).toBe("42%");
    expect(overlay.formatValue?.(1.7, renderProps(1.7).row, column, ctx)).toBe("100%");
    expect(overlay.formatValue?.(null, renderProps(null).row, column, ctx)).toBe("");
  });

  it("renders the ConfidenceCell through renderCell", () => {
    render(<>{overlay.renderCell?.(renderProps(0.42))}</>);
    expect(screen.getByRole("img", { name: "Confidence 42%" })).not.toBeNull();
  });
});

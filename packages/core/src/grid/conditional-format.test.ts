import { describe, expect, it } from "vitest";
import type { FormatContext } from "./column-overlay";
import {
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
} from "./conditional-format";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

interface Row {
  id: string;
  amount: number;
}

const row: Row = { id: "a", amount: -5 };

describe("deriveCellClasses", () => {
  it("returns static cellClassName plus matched cellClassRules in declaration order", () => {
    const classes = deriveCellClasses<Row>(
      {
        cellClassName: "hbfs-grid-cell-tone-neutral",
        cellClassRules: {
          "hbfs-grid-cell-tone-danger": (value) => (value as number) < 0,
          "hbfs-grid-cell-tone-success": (value) => (value as number) >= 0,
        },
      },
      -5,
      row,
      ctx,
    );
    expect(classes).toEqual(["hbfs-grid-cell-tone-neutral", "hbfs-grid-cell-tone-danger"]);
  });

  it("supports cellClassName as a callback receiving the raw value", () => {
    const classes = deriveCellClasses<Row>(
      { cellClassName: (value) => `amt-${value}` },
      -5,
      row,
      ctx,
    );
    expect(classes).toEqual(["amt--5"]);
  });

  it("ignores a cellClassName callback that returns undefined", () => {
    expect(deriveCellClasses<Row>({ cellClassName: () => undefined }, -5, row, ctx)).toEqual([]);
  });

  it("splits a whitespace-separated className and dedupes tokens", () => {
    expect(deriveCellClasses<Row>({ cellClassName: "a  b a" }, -5, row, ctx)).toEqual(["a", "b"]);
  });

  it("dedupes a rule-matched class that repeats a static className", () => {
    expect(
      deriveCellClasses<Row>(
        { cellClassName: "x", cellClassRules: { x: () => true } },
        -5,
        row,
        ctx,
      ),
    ).toEqual(["x"]);
  });

  it("returns an empty array when no config is provided", () => {
    expect(deriveCellClasses<Row>(undefined, -5, row, ctx)).toEqual([]);
  });
});

describe("deriveCellStyle", () => {
  it("merges static and callback styles; callback wins on conflict", () => {
    const style = deriveCellStyle<Row>(
      {
        cellStyle: [
          { fontWeight: 600 },
          (value) => ((value as number) < 0 ? { fontWeight: 700 } : {}),
        ],
      },
      -5,
      row,
      ctx,
    );
    expect(style).toEqual({ fontWeight: 700 });
  });

  it("supports a bare (non-array) callback style", () => {
    expect(
      deriveCellStyle<Row>(
        { cellStyle: (value) => ({ opacity: (value as number) < 0 ? 0.5 : 1 }) },
        -5,
        row,
        ctx,
      ),
    ).toEqual({ opacity: 0.5 });
  });

  it("returns undefined when every style part resolves empty", () => {
    expect(deriveCellStyle<Row>({ cellStyle: [{}, () => ({})] }, -5, row, ctx)).toBeUndefined();
  });

  it("returns undefined when no style config is present", () => {
    expect(deriveCellStyle<Row>({ cellClassName: "x" }, -5, row, ctx)).toBeUndefined();
  });
});

describe("deriveRowClasses / deriveRowStyle", () => {
  it("derives row classes from static name + rules with the whole row", () => {
    expect(
      deriveRowClasses<Row>(
        {
          rowClassName: "hbfs-grid-row-tone-neutral",
          rowClassRules: { "hbfs-grid-row-tone-danger": (r) => r.amount < 0 },
        },
        row,
        ctx,
      ),
    ).toEqual(["hbfs-grid-row-tone-neutral", "hbfs-grid-row-tone-danger"]);
  });

  it("derives row style from a callback receiving the row", () => {
    expect(
      deriveRowStyle<Row>({ rowStyle: (r) => (r.amount < 0 ? { opacity: 0.6 } : {}) }, row, ctx),
    ).toEqual({ opacity: 0.6 });
  });

  it("merges a static row style with a callback that overrides on conflict", () => {
    expect(
      deriveRowStyle<Row>(
        { rowStyle: [{ opacity: 1 }, (r) => (r.amount < 0 ? { opacity: 0.6 } : {})] },
        row,
        ctx,
      ),
    ).toEqual({ opacity: 0.6 });
  });

  it("ignores a rowClassName callback that returns undefined", () => {
    expect(deriveRowClasses<Row>({ rowClassName: () => undefined }, row, ctx)).toEqual([]);
  });
});

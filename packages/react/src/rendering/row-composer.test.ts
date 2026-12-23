// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { RowState } from "../store/grid-source";
import { createRowComposer } from "./row-composer";

const state = (highlights: readonly string[]): RowState => ({
  selected: false,
  focusedColumnId: undefined,
  open: false,
  highlights,
  rangeSpans: [],
  editing: false,
  band: "data",
});

describe("createRowComposer", () => {
  it("clears a highlight class when it leaves the state, and no class of others", () => {
    const row = document.createElement("div");
    row.className = "bmesh-row bmesh-row-tone-neutral";
    const composer = createRowComposer(row);
    composer.apply(state(["bmesh-paired-highlight"]), { rowIndex: 2 });
    expect(row.classList.contains("bmesh-paired-highlight")).toBe(true);
    composer.apply(state([]), { rowIndex: 2 });
    expect(row.className).toBe("bmesh-row bmesh-row-tone-neutral");
  });
});

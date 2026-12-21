// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createGrid } from "@bmesh/core";
import { makeCountingAdapter, testGetRowId, type TestRow } from "../hooks/test-adapters";
import { BMeshParts } from "./parts";

afterEach(() => cleanup());

describe("parts skeleton (Step 0)", () => {
  it("composes Root > Grid > Header/Body/Footer over today's GridView", () => {
    const { adapter } = makeCountingAdapter();
    const api = createGrid<TestRow>({ adapter, getRowId: testGetRowId, enabled: false });
    const { container } = render(
      <BMeshParts.Root api={api}>
        <BMeshParts.Grid aria-label="Items">
          <BMeshParts.Header />
          <BMeshParts.Body renderEmpty={() => "none"} />
          <BMeshParts.Footer />
        </BMeshParts.Grid>
        <BMeshParts.Overlay>overlay</BMeshParts.Overlay>
      </BMeshParts.Root>,
    );
    const root = container.querySelector('[data-bmesh-part="root"]');
    expect(root).not.toBeNull();
    const grid = root?.querySelector("[data-bmesh-root]");
    expect(grid?.getAttribute("role")).toBe("grid");
    expect(grid?.getAttribute("aria-label")).toBe("Items");
    expect(root?.querySelector('[data-bmesh-part="overlay"]')?.textContent).toBe("overlay");
    api.destroy();
  });
});

describe("P2 composition, geometry, chrome (pending)", () => {
  it.todo("T-CP-01 parts compose");
  it.todo("T-CP-02 one-piece <BMesh> equals the parts");
  it.todo("T-CP-03 body always mounted");
  it.todo("T-CP-04 geometry rects and onLayout");
  it.todo("T-CP-05 floating '+' positioned from geometry");
  it.todo("T-CP-06 overlay reserve keeps focus visible");
  it.todo("T-CP-07 portalContainer");
  it.todo("T-CP-08 test ids");
  it.todo("T-CP-09 tooltip only when truncated");
  it.todo("T-CP-10 actions reveal, coarse pointer, long-press");
  it.todo("T-CP-11 sticky banner row");
  it.todo("T-CP-12 pinned zones and edge class");
  it.todo("T-CP-13 resize guide and single commit");
  it.todo("T-CP-14 reorder within zone and menu");
  it.todo("T-CP-16 money floor on applied widths and wider blocks");
});

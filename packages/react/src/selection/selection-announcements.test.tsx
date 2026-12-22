import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { toggleGroupSelection } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { makeAdapter, makeGrid, settle } from "./test-grouped-grid";

afterEach(() => cleanup());

const said = (container: HTMLElement): string =>
  [...container.querySelectorAll("[aria-live]")].map((e) => e.textContent).join("|");

describe("what is announced about the selection", () => {
  it("T-SL-67 ticking a group without a count is not announced as 0 rows", async () => {
    const api = makeGrid(makeAdapter(false));
    const { container } = render(<BMesh api={api} />);
    await settle();
    const group = api.getSnapshot().rows.find((r) => r.kind === "group")!;
    act(() => void expect(toggleGroupSelection(api, group.rowId, "all").ok).toBe(true));
    await settle(400);
    expect(said(container)).not.toContain("0 rows selected");
    expect(said(container)).toContain("Rows selected");
    api.destroy();
  });

  it("T-SL-67 an approximate count is announced as one", async () => {
    const api = makeGrid(makeAdapter());
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => {
      api.selectAllMatching();
      api.deselectRows(["r30"]); // its group is not known yet
    });
    await settle(400);
    expect(said(container)).toContain("About 39 rows selected");
    api.destroy();
  });

  it("T-SL-60 ticked rows that a ticked group drops because the filter hides them are announced", async () => {
    const api = makeGrid(makeAdapter());
    const { container } = render(<BMesh api={api} />);
    await settle();
    act(() => void api.selectRows(["r1"])); // EUR
    await settle(400);
    act(() => {
      api.setFilter({ kind: "predicate", predicate: { field: "id", op: "neq", value: "r1" } });
    });
    await settle();
    const eur = api.getSnapshot().rows.find((r) => r.kind === "group" && r.group.key === "EUR")!;
    act(() => void toggleGroupSelection(api, eur.rowId, "all"));
    await settle(400);
    expect(said(container)).toContain(
      "19 rows selected. 1 selected row that the filter hides was deselected",
    );
    api.destroy();
  });
});

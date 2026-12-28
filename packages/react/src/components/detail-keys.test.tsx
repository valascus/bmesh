// @vitest-environment happy-dom
/** What has the focus in a detail row has its own keys (R-PRO-18). */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryAdapter, type ColumnDef, type GridApi } from "@bmesh/core";
import { settleReal } from "../hooks/test-adapters";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi } from "../hooks/use-grid-api";
import { BMesh } from "./bmesh";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Item {
  id: string;
  name: string;
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", width: 80 },
  { id: "name", field: "name", type: "string", width: 120 },
];
const rowsOf = (prefix: string): Item[] =>
  [1, 2, 3].map((n) => ({ id: `${prefix}${n}`, name: `Name ${n}` }));

let stub: ViewportStub;
beforeEach(() => (stub = stubViewportSize()));
afterEach(() => {
  cleanup();
  stub.restore();
});

const apis: Record<string, GridApi<Item>> = {};
const Grid = ({ name, detail }: { name: string; detail?: () => React.ReactNode }) => {
  const api = useGridApi<Item>({
    adapter: new InMemoryAdapter<Item>({ rows: rowsOf(name), columns, getRowId: (row) => row.id }),
    getRowId: (row) => row.id,
    ...(detail && { detailRows: true }),
  });
  apis[name] ??= api;
  return (
    <BMesh
      api={api}
      aria-label={name}
      {...(detail && { renderDetail: detail, detailRowMaxHeight: 400 })}
    />
  );
};

const settle = () => act(async () => settleReal(80));

/** Everything of one's own that an app may put in a detail row. */
const PLAIN = [
  ["a div with a tabindex", '[data-plain="div"]'],
  ["an element with a role", '[data-plain="role"]'],
  ["a summary", "summary"],
  ["a text that is edited in place", '[data-plain="editable"]'],
  ["a link", "a[data-plain]"],
  ["a button", "button[data-plain]"],
  ["an input", "input[data-plain]"],
  ["what says data-bmesh-interactive", "[data-bmesh-interactive]"],
] as const;
const KEYS = ["Enter", " ", "Home", "End", "ArrowDown", "ArrowUp", "ArrowRight", "PageDown"];

const open = async (inner = false) => {
  const detail = () => (
    <div>
      <div data-plain="div" tabIndex={0}>
        div
      </div>
      <span data-plain="role" role="switch" aria-checked="false" tabIndex={0}>
        switch
      </span>
      <details>
        <summary>More</summary>
      </details>
      <div data-plain="editable" contentEditable suppressContentEditableWarning>
        text
      </div>
      <a data-plain="" href="#x">
        link
      </a>
      <button data-plain="" type="button">
        button
      </button>
      <input data-plain="" aria-label="input" />
      <div data-bmesh-interactive="" tabIndex={0}>
        own
      </div>
      {inner ? <Grid name="inner" /> : null}
    </div>
  );
  const view = render(<Grid name="outer" detail={detail} />);
  await settle();
  const outer = apis.outer!;
  act(() => {
    (outer as GridApi<Item> & { toggleDetail(id: string): void }).toggleDetail("outer1");
  });
  await settle();
  act(() => {
    outer.focusCell("outer2", "name");
  });
  await settle();
  const one = (selector: string) => view.container.querySelector<HTMLElement>(selector)!;
  return { outer, one, view };
};

beforeEach(() => {
  delete apis.outer;
  delete apis.inner;
});

describe("a focused element in a detail row", () => {
  it.each(PLAIN)("%s keeps its keys", async (_, selector) => {
    const { outer, one } = await open();
    const element = one(`.bmesh-detail-content ${selector}`);
    act(() => element.focus());
    const taken: string[] = [];
    for (const key of KEYS) {
      let passed = true;
      act(() => {
        passed = fireEvent.keyDown(element, { key });
      });
      if (!passed) taken.push(key);
    }
    await settle();
    expect(taken).toEqual([]);
    expect(element.ownerDocument.activeElement).toBe(element);
    expect(outer.getSnapshot().focusedCell).toEqual({ rowId: "outer2", columnId: "name" });
    expect([...outer.getSnapshot().selection.include.keys()]).toEqual([]);
  });

  it.each(PLAIN)("%s keeps the focus when the grid publishes", async (_, selector) => {
    const { outer, one } = await open();
    const cell = one('[data-bmesh-row-id="outer2"] [data-bmesh-column-id="name"]');
    act(() => cell.focus());
    const element = one(`.bmesh-detail-content ${selector}`);
    act(() => element.focus());
    act(() => outer.selectRows(["outer3"]));
    await settle();
    expect(element.ownerDocument.activeElement).toBe(element);
  });

  it("gives the focus back to a cell when its detail row closes", async () => {
    const { outer, one } = await open();
    const cell = one('[data-bmesh-row-id="outer2"] [data-bmesh-column-id="name"]');
    act(() => cell.focus());
    act(() => one('.bmesh-detail-content [data-plain="div"]').focus());
    act(() => {
      (outer as GridApi<Item> & { toggleDetail(id: string): void }).toggleDetail("outer1");
    });
    await settle();
    const active = cell.ownerDocument.activeElement!;
    expect(active.getAttribute("data-bmesh-column-id")).toBe("name");
  });

  it("the keys of the grid act again on its own cells", async () => {
    const { outer, one } = await open();
    const cell = one('[data-bmesh-row-id="outer2"] [data-bmesh-column-id="name"]');
    act(() => cell.focus());
    act(() => void fireEvent.keyDown(cell, { key: "ArrowDown" }));
    expect(outer.getSnapshot().focusedCell).toEqual({ rowId: "outer3", columnId: "name" });
  });

  it("a grid in a detail row keeps its keys, and the outer one takes none of them", async () => {
    const { outer, one } = await open(true);
    const inner = apis.inner!;
    const cell = one('[data-bmesh-row-id="inner1"] [data-bmesh-column-id="name"]');
    act(() => cell.focus());
    await settle();
    act(() => void fireEvent.keyDown(cell, { key: "ArrowDown" }));
    expect(inner.getSnapshot().focusedCell).toEqual({ rowId: "inner2", columnId: "name" });
    // A key that the inner grid does not take comes up to the outer one.
    const next = one('[data-bmesh-row-id="inner2"] [data-bmesh-column-id="name"]');
    const spy = vi.spyOn(outer, "focusCell");
    act(() => void fireEvent.keyDown(next, { key: "Escape" }));
    expect(outer.getSnapshot().focusedCell).toEqual({ rowId: "outer2", columnId: "name" });
    expect(spy).not.toHaveBeenCalled();
  });
});

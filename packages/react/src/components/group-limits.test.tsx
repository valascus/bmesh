// @vitest-environment happy-dom
/** A group that no filter can say: its checkbox and its arrow say why they do nothing (item 4). */
import {
  createGrid,
  InMemoryAdapter,
  scopedSelection,
  type Adapter,
  type ColumnDef,
} from "@bmesh/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { selectionColumn } from "../selection/selection-column";
import type { GroupRowRenderContext } from "../types/bmesh-props";
import { BMesh } from "./bmesh";

interface Row {
  id: string;
  v: string;
}
afterEach(cleanup);

const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

const mount = async (
  isSayable: boolean,
  renderGroupRow?: (context: GroupRowRenderContext<Row>) => React.ReactNode,
) => {
  const columns: ColumnDef<Row>[] = [
    { id: "id", field: "id", type: "string" },
    {
      id: "v",
      field: "v",
      type: "string",
      ...(!isSayable && { filterOperators: ["contains"] as const }),
    },
  ];
  const memory = new InMemoryAdapter<Row>({
    rows: [
      { id: "a", v: "x" },
      { id: "b", v: "x" },
    ],
    columns,
    getRowId: (row) => row.id,
  });
  // A server without children of its own: a group opens by its filter.
  const adapter: Adapter<Row> = {
    columns,
    capabilities: memory.capabilities,
    getRows: (query, ctx) => memory.getRows(query, ctx),
  };
  const api = createGrid<Row>({
    adapter,
    getRowId: (row) => row.id,
    selection: scopedSelection(),
    columns: [selectionColumn(), { id: "id" }, { id: "v" }],
  });
  api.setGroupBy([{ field: "v" }]);
  const view = render(
    <BMesh api={api} aria-label="Rows" {...(renderGroupRow && { renderGroupRow })} />,
  );
  await settle();
  const toggle = view.container.querySelector<HTMLElement>(
    "[data-bmesh-group-toggle][title], .bmesh-group-toggle",
  )!;
  const box = view.container.querySelector<HTMLInputElement>("[data-bmesh-group-checkbox] input")!;
  return { api, toggle, box, view };
};

describe("T-GK-07 a group that no filter can say", () => {
  it("says why it cannot be opened or ticked, and a click changes nothing", async () => {
    const { api, toggle, box } = await mount(false);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(toggle.title).toBe(
      'The rows of this group cannot be shown on their own. Column "v" has no operator "eq".',
    );
    expect(box.getAttribute("aria-disabled")).toBe("true");
    expect(box.title).toBe("This group cannot be selected as a whole");
    fireEvent.click(toggle);
    fireEvent.click(box);
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(box.checked).toBe(false);
    expect(api.getSelectionCount().value).toBe(0);
  });

  it("one that a filter can say has neither, and both work", async () => {
    const { api, toggle, box } = await mount(true);
    for (const element of [toggle, box]) {
      expect(element.hasAttribute("aria-disabled")).toBe(false);
      expect(element.hasAttribute("title")).toBe(false);
    }
    fireEvent.click(box);
    fireEvent.click(toggle);
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(api.getSelectionCount()).toEqual({ value: 2, precision: "exact" });
  });

  it("an own group row is told", async () => {
    const seen: boolean[] = [];
    const { toggle } = await mount(false, (context) => {
      seen.push(context.canExpand);
      return <button type="button" {...context.toggleProps} />;
    });
    expect(new Set(seen)).toEqual(new Set([false]));
    expect(toggle.title).toBe(
      'The rows of this group cannot be shown on their own. Column "v" has no operator "eq".',
    );
  });
});

// @vitest-environment happy-dom
// Adversarial review of P5-d. A failing test here is a confirmed finding.
import { act, cleanup, render } from "@testing-library/react";
import {
  deferredLive,
  encodePathKey,
  InMemoryAdapter,
  querySurface,
  ROOT_PATH_KEY,
  triState,
  type Adapter,
  type GridApi,
} from "@bmesh/core";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { BMesh } from "../components/bmesh";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import type { BMeshChromeProps } from "../types/bmesh-props";
import { selectionColumn } from "./selection-column";

interface Row {
  id: string;
  name: string;
  ccy: string;
}
type Options = Partial<UseGridApiOptions<Row>>;
let viewport: ViewportStub;
beforeAll(() => {
  viewport = stubViewportSize();
});
afterAll(() => viewport.restore());
afterEach(cleanup);

const settle = (ms = 60) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const makeRows = (count: number, prefix = "r"): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    name: `Item ${i}`,
    ccy: i % 2 ? "EUR" : "GBP",
  }));
const getRowId = (row: Row) => row.id;
const makeAdapter = (rows: readonly Row[]) =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string", header: "Name", pinned: "start" },
      { id: "ccy", field: "ccy", type: "string", header: "Currency" },
    ],
    getRowId,
  });
const columns = [selectionColumn<Row>()];
const cellIn = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(
    `[data-bmesh-row-id="${id}"] [data-bmesh-column-type="selection"]`,
  )!;
const cell = (id: string) => cellIn(document, id);
const box = (id: string) => cell(id).querySelector("input")!;
const headerCell = () =>
  document.querySelector<HTMLElement>('[role="columnheader"][data-bmesh-column-type="selection"]')!;
const headerBox = () => headerCell().querySelector("input")!;
const stateOf = (b: HTMLInputElement) => (b.indeterminate ? "partial" : b.checked ? "all" : "none");
const click = async (element: Element, init: MouseEventInit = {}) => {
  await act(
    async () =>
      void element.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, ...init }),
      ),
  );
  await settle(5);
};
const press = async (element: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
  await act(async () => {
    element.focus();
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
  await settle(5);
};
const mount = async (
  options: Options & { adapter?: Adapter<Row> } = {},
  slots: Partial<BMeshChromeProps<Row>> = {},
) => {
  let api!: GridApi<Row>;
  let update!: (next: Options) => void;
  const adapter = options.adapter ?? makeAdapter(makeRows(10));
  const App = () => {
    const [over, setOver] = useState<Options>({});
    update = setOver;
    api = useGridApi<Row>({
      adapter,
      getRowId,
      columns,
      ...options,
      ...over,
    } as UseGridApiOptions<Row>);
    return <BMesh api={api} aria-label="Items" {...slots} />;
  };
  const view = render(<App />);
  await settle();
  return {
    api: () => api,
    view,
    set: async (next: Options) => {
      await act(async () => update(next));
      await settle();
    },
  };
};
const byCcy = { initialState: { groupBy: [{ field: "ccy" }] } as never };

describe("isRowSelectable", () => {
  it("a rule that the app changes (state in a closure): a locked row is not ticked by a click", async () => {
    const t = await mount({ interaction: { isRowSelectable: () => true } });
    await t.set({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    await press(cell("r1"), " ");
    expect(t.api().isRowSelected("r1")).toBe(false); // the key knows
    await click(cell("r1"));
    expect(t.api().isRowSelected("r1")).toBe(false); // the box does not
  });
  it("the box of it is disabled", async () => {
    const t = await mount({ interaction: { isRowSelectable: () => true } });
    await t.set({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    expect(box("r1").disabled).toBe(true);
  });
  it("a row that is unlocked can be ticked by a click", async () => {
    const t = await mount({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    await t.set({ interaction: { isRowSelectable: () => true } });
    await click(cell("r1"));
    expect(t.api().isRowSelected("r1")).toBe(true);
  });
  it("a refresh that locks a row disables its box", async () => {
    const inner = makeAdapter(makeRows(10));
    let locked = false;
    const adapter: Adapter<Row> = {
      capabilities: inner.capabilities,
      columns: inner.columns,
      async getRows(query, ctx) {
        const answer = await inner.getRows(query, ctx);
        if (!locked || !answer.ok || answer.value.kind !== "flat") return answer;
        const rows = answer.value.rows.map((r) => (r.id === "r1" ? { ...r, ccy: "LOCKED" } : r));
        return { ...answer, value: { ...answer.value, rows } };
      },
    };
    const t = await mount({
      adapter,
      interaction: { isRowSelectable: (row) => row.ccy !== "LOCKED" },
    });
    locked = true;
    await act(async () => void t.api().refresh());
    await settle(150);
    expect(t.api().getRow("r1")!.ccy).toBe("LOCKED");
    expect(box("r1").disabled).toBe(true);
    await click(cell("r1"));
    expect(t.api().isRowSelected("r1")).toBe(false);
  });
  it("in a grouped view a locked row is locked", async () => {
    const t = await mount({ ...byCcy, interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    await act(
      async () =>
        void t
          .api()
          .toggleGroup(
            document.querySelector<HTMLElement>(".bmesh-group-row")!.dataset.bmeshRowId!,
          ),
    );
    await settle();
    expect(box("r1").disabled).toBe(true);
  });
  it("rowName: a new function names the boxes again", async () => {
    const t = await mount({ interaction: { rowName: (row) => row.name } });
    await t.set({ interaction: { rowName: (row) => `Ref ${row.id}` } });
    expect(box("r1").getAttribute("aria-label")).toBe("Select Ref r1");
  });
});

describe("a nested grid in a detail row", () => {
  const nested = async (outer: Options = {}) => {
    let inner!: GridApi<Row>;
    const adapter = makeAdapter(makeRows(4, "n"));
    const Inner = () => {
      inner = useGridApi<Row>({
        adapter,
        getRowId,
        columns,
        interaction: { rowName: (row) => row.name, isRowSelectable: (row) => row.id !== "n1" },
      });
      return (
        <div data-inner="" style={{ height: 200 }}>
          <BMesh api={inner} aria-label="Inner" />
        </div>
      );
    };
    const renderDetail = () => <Inner />;
    const t = await mount({ detailRows: true, ...outer } as Options, { renderDetail });
    await act(
      async () =>
        void (t.api() as unknown as { toggleDetail(id: string): void }).toggleDetail("r0"),
    );
    await settle(150);
    const root = () => document.querySelector("[data-inner]")!;
    const boxOf = (id: string) => cellIn(root(), id).querySelector("input")!;
    expect(boxOf("n1").disabled).toBe(true);
    expect(boxOf("n2").getAttribute("aria-label")).toBe("Select Item 2");
    return { ...t, inner: () => inner, root, boxOf };
  };
  it("other words in the outer grid do not rename or unlock its boxes", async () => {
    const t = await nested();
    await act(async () => t.api().setMessages({ "bmesh.selection.row": "Outer {rowName}" }));
    await act(async () => t.api().selectRows(["r3"]));
    await settle();
    expect(t.boxOf("n2").getAttribute("aria-label")).toBe("Select Item 2");
    expect(t.boxOf("n1").disabled).toBe(true);
  });
  it("test ids and a sort of the outer grid do not unlock its boxes", async () => {
    const t = await nested({ getTestId: (part) => `o-${part}` });
    await act(async () => void t.api().setSort([{ field: "name", direction: "asc" }]));
    await settle(150);
    await click(cellIn(t.root(), "n1"));
    expect(t.inner().isRowSelected("n1")).toBe(false);
  });
  it("the outer column that goes leaves its boxes", async () => {
    const t = await nested();
    await act(async () => void t.api().setColumnOverlays([]));
    await settle(150);
    expect(cellIn(t.root(), "n2").querySelector("input")).not.toBeNull();
  });
});

describe("the box in the DOM", () => {
  it("a box that something removes comes back, and a click there does not drop the selection", async () => {
    const t = await mount();
    for (const id of ["r1", "r2", "r3"]) await click(cell(id));
    box("r5").remove();
    await settle();
    await click(cell("r5"));
    expect([...t.api().getSelection().include.keys()].sort()).toEqual(["r1", "r2", "r3", "r5"]);
  });
  it("a grid that is unmounted and mounted again", async () => {
    const adapter = makeAdapter(makeRows(10));
    let api!: GridApi<Row>;
    let show!: (on: boolean) => void;
    const App = () => {
      const [on, set] = useState(true);
      show = set;
      api = useGridApi<Row>({ adapter, getRowId, columns });
      return on ? <BMesh api={api} aria-label="Items" /> : null;
    };
    render(<App />);
    await settle();
    await click(cell("r1"));
    await act(async () => show(false));
    await act(async () => api.selectRows(["r2"]));
    await act(async () => show(true));
    await settle();
    expect(document.querySelectorAll(".bmesh-row input")).toHaveLength(10);
    expect(["r1", "r2", "r3"].map((id) => box(id).checked)).toEqual([true, true, false]);
    expect(stateOf(headerBox())).toBe("partial");
  });
  it("an own interactiveSelector: a click on the box does not replace the selection", async () => {
    const t = await mount({ interaction: { interactiveSelector: "[data-app-control]" } });
    await click(box("r1"));
    await click(box("r2"));
    expect([...t.api().getSelection().include.keys()].sort()).toEqual(["r1", "r2"]);
  });
  it("a new adapter", async () => {
    const t = await mount();
    await click(cell("r1"));
    await t.set({ adapter: makeAdapter(makeRows(6)) } as Options);
    await settle(100);
    for (const row of makeRows(6)) expect(box(row.id).checked).toBe(t.api().isRowSelected(row.id));
    expect(document.querySelectorAll(".bmesh-row[data-bmesh-row-id] input")).toHaveLength(6);
  });
});

describe("groups", () => {
  it("INV-23 with a search of the adapter a group box does not look usable and do nothing", async () => {
    const inner = makeAdapter(makeRows(10));
    const adapter: Adapter<Row> = {
      capabilities: { ...inner.capabilities, search: { fields: "any" } },
      columns: inner.columns,
      getRows: ({ search: _, ...query }, ctx) => inner.getRows(query, ctx),
    };
    const t = await mount({ ...byCcy, adapter, querySurface: querySurface() } as Options);
    await act(async () => t.api().setSearch("Item"));
    await settle(500);
    expect(headerBox().getAttribute("aria-label")).toBe("Select the loaded rows");
    const slot = document.querySelector<HTMLElement>(
      ".bmesh-group-row [data-bmesh-group-checkbox]",
    )!;
    const input = slot.querySelector("input")!;
    await click(slot);
    const did = stateOf(input) !== "none";
    expect(did || input.disabled || input.hasAttribute("aria-disabled")).toBe(true);
  });
  it("a ticked row that a live patch moves to another group: both group boxes follow", async () => {
    let rows = makeRows(10);
    const adapter = makeAdapter(rows);
    const t = await mount({ ...byCcy, adapter });
    const states = () => {
      const { selection } = t.api().getSnapshot();
      return [...document.querySelectorAll<HTMLElement>(".bmesh-group-row")].map((element) => {
        const row = t.api().getRenderRow(element.dataset.bmeshRowId!);
        if (row?.kind !== "group") throw new Error("no group");
        const key = encodePathKey(
          row.group.path.map((p) => ({ field: String(p.field), value: p.key })),
        );
        return {
          key,
          box: stateOf(element.querySelector("input")!),
          grid: triState(selection, key),
        };
      });
    };
    await act(async () => t.api().selectRows(["r1"]));
    await settle(300);
    await act(async () =>
      adapter.setData((rows = rows.map((r) => (r.id === "r1" ? { ...r, ccy: "GBP" } : r)))),
    );
    await settle(1000);
    const now = states();
    expect(now.map(({ grid }) => grid)).toEqual(["none", "partial"]);
    expect(now.map(({ box: b }) => b)).toEqual(["none", "partial"]);
  });
});

describe("soak: every box says what the grid says", () => {
  const random = (seed: number) => () =>
    (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (const live of [false, true])
    // Seeds 1 to 12 were run; 7 finds the group boxes.
    for (const seed of [1, 7])
      it(`seed ${seed}${live ? " deferredLive" : ""}`, async () => {
        const next = random(seed * 7919);
        const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
        let rows = makeRows(60);
        const adapter = makeAdapter(rows);
        const t = await mount({ adapter, ...(live ? { live: deferredLive() } : {}) });
        const api = t.api();
        const log: string[] = [];
        let made = 0;
        for (let step = 0; step < 40; step += 1) {
          const shown = [
            ...document.querySelectorAll<HTMLElement>(
              '.bmesh-row [data-bmesh-column-type="selection"]',
            ),
          ];
          const op = pick([
            "tick",
            "tick",
            "shift",
            "header",
            "group",
            "sort",
            "filter",
            "groupBy",
            "patch",
            "insert",
            "delete",
            "refresh",
            "toggle",
            "hide",
            "accept",
          ]);
          log.push(op);
          if (op === "tick" && shown.length) await click(pick(shown));
          else if (op === "shift" && shown.length) await click(pick(shown), { shiftKey: true });
          else if (op === "header" && headerCell()) await click(headerCell());
          else if (op === "group") {
            const slots = [...document.querySelectorAll("[data-bmesh-group-checkbox]")];
            if (slots.length) await click(pick(slots));
          } else if (op === "toggle") {
            const groups = [...document.querySelectorAll<HTMLElement>(".bmesh-group-row")];
            if (groups.length)
              await act(async () => void api.toggleGroup(pick(groups).dataset.bmeshRowId!));
          } else
            await act(async () => {
              if (op === "sort")
                api.setSort([
                  { field: pick(["name", "ccy"]) as never, direction: pick(["asc", "desc"]) },
                ]);
              if (op === "filter")
                api.setFilter(
                  next() < 0.5
                    ? undefined
                    : {
                        kind: "predicate",
                        predicate: {
                          field: "ccy",
                          op: "eq",
                          value: pick(["GBP", "EUR", "CHF"]),
                        } as never,
                      },
                );
              if (op === "groupBy") api.setGroupBy(next() < 0.5 ? [] : [{ field: "ccy" }]);
              if (op === "patch") {
                const id = pick(rows).id;
                adapter.setData(
                  (rows = rows.map((r) =>
                    r.id === id ? { ...r, ccy: pick(["GBP", "EUR", "CHF"]) } : r,
                  )),
                );
              }
              if (op === "insert")
                adapter.setData(
                  (rows = [{ id: `x${(made += 1)}`, name: `Item ${made}`, ccy: "GBP" }, ...rows]),
                );
              if (op === "delete" && rows.length > 3) {
                const id = pick(rows).id;
                adapter.setData((rows = rows.filter((r) => r.id !== id)));
              }
              if (op === "refresh") void api.refresh();
              if (op === "hide") {
                api.setColumnVisibility("bmesh:selection", false);
              }
              if (op === "accept") (api as unknown as { applyPending?(): void }).applyPending?.();
            });
          if (op === "hide") {
            await settle(30);
            await act(async () => api.setColumnVisibility("bmesh:selection", true));
          }
          await settle(260);
          const where = `${log.join(",")}`;
          for (const element of document.querySelectorAll<HTMLElement>(
            ".bmesh-row[data-bmesh-row-id]:not(.bmesh-group-row)",
          )) {
            const id = element.dataset.bmeshRowId!;
            const inputs = element.querySelectorAll("input");
            expect(inputs.length, `${where}: boxes of ${id}`).toBe(1);
            expect(inputs[0]!.checked, `${where}: ${id}`).toBe(api.isRowSelected(id));
          }
          const { selection, rows: drawn } = api.getSnapshot();
          expect(stateOf(headerBox()), `${where}: header`).toBe(triState(selection, ROOT_PATH_KEY));
          expect(headerBox().disabled, `${where}: header disabled`).toBe(drawn.length === 0);
          for (const element of document.querySelectorAll<HTMLElement>(".bmesh-group-row")) {
            const row = api.getRenderRow(element.dataset.bmeshRowId!);
            if (row?.kind !== "group") continue;
            const key = encodePathKey(
              row.group.path.map((p) => ({ field: String(p.field), value: p.key })),
            );
            expect(stateOf(element.querySelector("input")!), `${where}: group ${key}`).toBe(
              triState(selection, key),
            );
          }
        }
      }, 60_000);
});

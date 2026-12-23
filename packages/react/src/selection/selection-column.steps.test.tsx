// @vitest-environment happy-dom
// The checkboxes step by step: what changes around them while they are there.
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
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BMesh } from "../components/bmesh";
import { stubViewportSize, type ViewportStub } from "../hooks/test-viewport";
import { useGridApi, type UseGridApiOptions } from "../hooks/use-grid-api";
import type { BMeshChromeProps } from "../types/bmesh-props";
import { selectionColumn } from "./selection-column";
import { shownCount } from "./shown-count";

interface Row {
  id: string;
  name: string;
  ccy: string;
}
type Options = Partial<UseGridApiOptions<Row>>;
let viewport: ViewportStub;
beforeAll(() => {
  viewport = stubViewportSize();
  // happy-dom cannot read a quote with a backslash before it, and the ids of groups have quotes.
  vi.stubGlobal("CSS", { escape: (value: string) => value.replaceAll('"', "\\22 ") });
});
afterAll(() => {
  viewport.restore();
  vi.unstubAllGlobals();
});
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
  it("T-SL-82 a rule that the app changes (state in a closure): a locked row is not ticked by a click", async () => {
    const t = await mount({ interaction: { isRowSelectable: () => true } });
    await t.set({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    await press(cell("r1"), " ");
    expect(t.api().isRowSelected("r1")).toBe(false); // the key knows
    await click(cell("r1"));
    expect(t.api().isRowSelected("r1")).toBe(false); // the box does not
  });
  it("T-SL-82 the box of it is disabled", async () => {
    const t = await mount({ interaction: { isRowSelectable: () => true } });
    await t.set({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    expect(box("r1").disabled).toBe(true);
  });
  it("T-SL-82 a row that is unlocked can be ticked by a click", async () => {
    const t = await mount({ interaction: { isRowSelectable: (row) => row.id !== "r1" } });
    await t.set({ interaction: { isRowSelectable: () => true } });
    await click(cell("r1"));
    expect(t.api().isRowSelected("r1")).toBe(true);
  });
  it("T-SL-82 a refresh that locks a row disables its box", async () => {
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
  it("T-SL-82 in a grouped view a locked row is locked", async () => {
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
  it("T-SL-82 rowName: a new function names the boxes again", async () => {
    const t = await mount({ interaction: { rowName: (row) => row.name } });
    await t.set({ interaction: { rowName: (row) => `Ref ${row.id}` } });
    expect(box("r1").getAttribute("aria-label")).toBe("Select Ref r1");
  });
});

describe("a nested grid in a detail row", () => {
  const nested = async (outer: Options = {}) => {
    let inner!: GridApi<Row>;
    const adapter = makeAdapter(makeRows(4, "n"));
    // The same callbacks in every render: new ones would make the inner grid describe its boxes again.
    const interaction = {
      rowName: (row: Row) => row.name,
      isRowSelectable: (row: Row) => row.id !== "n1",
    };
    const Inner = () => {
      inner = useGridApi<Row>({
        adapter,
        getRowId,
        columns,
        interaction,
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
  it("T-SL-83 other words in the outer grid do not rename or unlock its boxes", async () => {
    const t = await nested();
    await act(async () => t.api().setMessages({ "bmesh.selection.row": "Outer {rowName}" }));
    await act(async () => t.api().selectRows(["r3"]));
    await settle();
    expect(t.boxOf("n2").getAttribute("aria-label")).toBe("Select Item 2");
    expect(t.boxOf("n1").disabled).toBe(true);
  });
  it("T-SL-83 test ids and a sort of the outer grid do not unlock its boxes", async () => {
    const t = await nested({ getTestId: (part) => `o-${part}` });
    await act(async () => void t.api().setSort([{ field: "name", direction: "asc" }]));
    await settle(150);
    await click(cellIn(t.root(), "n1"));
    expect(t.inner().isRowSelected("n1")).toBe(false);
  });
  it("T-SL-83 the outer column that goes leaves its boxes", async () => {
    const t = await nested();
    await act(async () => void t.api().setColumnOverlays([]));
    await settle(150);
    expect(cellIn(t.root(), "n2").querySelector("input")).not.toBeNull();
  });
});

describe("the box in the DOM", () => {
  it("T-SL-84 a box that something removes comes back, and a click there does not drop the selection", async () => {
    const t = await mount();
    for (const id of ["r1", "r2", "r3"]) await click(cell(id));
    box("r5").remove();
    await settle();
    await click(cell("r5"));
    expect([...t.api().getSelection().include.keys()].sort()).toEqual(["r1", "r2", "r3", "r5"]);
  });
  it("T-SL-84 a grid that is unmounted and mounted again", async () => {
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
  it("T-SL-84 an own interactiveSelector: a click on the box does not replace the selection", async () => {
    const t = await mount({ interaction: { interactiveSelector: "[data-app-control]" } });
    await click(box("r1"));
    await click(box("r2"));
    expect([...t.api().getSelection().include.keys()].sort()).toEqual(["r1", "r2"]);
  });
  it("T-SL-84 a new adapter", async () => {
    const t = await mount();
    await click(cell("r1"));
    await t.set({ adapter: makeAdapter(makeRows(6)) } as Options);
    await settle(100);
    for (const row of makeRows(6)) expect(box(row.id).checked).toBe(t.api().isRowSelected(row.id));
    expect(document.querySelectorAll(".bmesh-row[data-bmesh-row-id] input")).toHaveLength(6);
  });
});

describe("groups", () => {
  it("T-SL-85 INV-23 with a search of the adapter a group box does not look usable and do nothing", async () => {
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
  it("T-SL-86 a ticked row that a live patch moves to another group: both group boxes follow", async () => {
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

/** Two grids with the same row ids, one in a detail row of the other. */
const mountPair = async (inner: Options, outer: Options = {}) => {
  let innerApi!: GridApi<Row>;
  const adapter = makeAdapter(makeRows(6));
  const Inner = () => {
    innerApi = useGridApi<Row>({ adapter, getRowId, ...inner } as UseGridApiOptions<Row>);
    return (
      <div data-inner="" style={{ height: 200 }}>
        <BMesh api={innerApi} aria-label="Inner" />
      </div>
    );
  };
  const renderDetail = () => <Inner />;
  const t = await mount({ detailRows: true, ...outer } as Options, { renderDetail });
  await act(async () => void t.api().toggleDetail("r0"));
  await settle(150);
  return { ...t, inner: () => innerApi, root: () => document.querySelector("[data-inner]")! };
};

describe("one grid minds its own boxes", () => {
  it("T-SL-83 a click in the inner grid ticks a row there, not the row of that id outside", async () => {
    const t = await mountPair({ columns });
    await click(cellIn(t.root(), "r2"));
    expect(t.inner().isRowSelected("r2")).toBe(true);
    expect(t.api().isRowSelected("r2")).toBe(false);
  });
  it("T-SL-83 an inner grid without the column gets no boxes from the outer one", async () => {
    const t = await mountPair(byCcy);
    const slots = [...t.root().querySelectorAll<HTMLElement>("[data-bmesh-group-checkbox]")];
    expect(slots).toHaveLength(2);
    expect(slots.every((slot) => slot.hidden)).toBe(true);
    expect(t.root().querySelector("input")).toBeNull();
  });
});

describe("a click that changes nothing, or less than the browser thinks", () => {
  it("T-SL-84 a click on the box itself: the box shows what became of it", async () => {
    const t = await mount({ selectionPolicy: { rangeMode: "replace-layer" } });
    await click(box("r1"));
    await click(box("r3"), { shiftKey: true });
    await click(box("r3"), { shiftKey: true }); // the same range again
    expect(t.api().isRowSelected("r3")).toBe(true);
    expect(box("r3").checked).toBe(true);
  });
  it("T-SL-85 a group box says why it does nothing while groups are being read", async () => {
    const inner = makeAdapter(makeRows(2_000));
    let answer = () => {};
    const asked = new Promise<void>((resolve) => void (answer = resolve));
    const adapter: Adapter<Row> = {
      capabilities: inner.capabilities,
      columns: inner.columns,
      async getRows(query, ctx) {
        const { reason } = ctx as unknown as { reason?: { kind: string; op?: string } };
        if (reason?.kind === "aux" && reason.op === "resolve-paths") await asked;
        return inner.getRows(query, ctx);
      },
    };
    const t = await mount({ ...byCcy, adapter });
    await act(async () => t.api().selectRows(["r1999"]));
    await settle();
    const slot = document.querySelector<HTMLElement>("[data-bmesh-group-checkbox]")!;
    const input = slot.querySelector("input")!;
    expect(input.getAttribute("aria-disabled")).toBe("true");
    expect(input.title).toBe("Updating selection");
    const before = stateOf(input);
    await click(input);
    await click(slot);
    expect(stateOf(input)).toBe(before);
    expect(t.api().getSelection().rules.size).toBe(0);
    answer();
    await settle(150);
    expect(input.hasAttribute("aria-disabled")).toBe(false);
    expect(input.title).toBe("");
    await click(input);
    expect(stateOf(input)).toBe("all");
  });
  it("T-SL-85 a group box says why during a search of the adapter, and is back after it", async () => {
    const inner = makeAdapter(makeRows(10));
    const adapter: Adapter<Row> = {
      capabilities: { ...inner.capabilities, search: { fields: "any" } },
      columns: inner.columns,
      getRows: ({ search: _, ...query }, ctx) => inner.getRows(query, ctx),
    };
    const t = await mount({ ...byCcy, adapter, querySurface: querySurface() } as Options);
    const first = () => document.querySelector<HTMLInputElement>(".bmesh-group-row input")!;
    await act(async () => t.api().setSearch("Item"));
    await settle(500);
    expect(first().title).toBe("Whole groups cannot be selected during this search");
    await act(async () => t.api().setSearch(""));
    await settle(500);
    expect(first().hasAttribute("aria-disabled")).toBe(false);
  });
  it("T-SL-17 the header is empty when the ticked group has no rows any more", async () => {
    const rows = makeRows(10);
    const adapter = makeAdapter(rows);
    const t = await mount({ ...byCcy, adapter });
    await click(document.querySelector("[data-bmesh-group-checkbox]")!);
    expect(stateOf(headerBox())).toBe("partial");
    await act(async () => adapter.setData(rows.filter((row) => row.ccy !== "EUR")));
    await settle(400);
    expect(t.api().getSelectionCount()).toEqual({ value: 0, precision: "exact" });
    expect(stateOf(headerBox())).toBe("none");
  });
});

describe("T-SL-87 random steps: every box says what its grid says", () => {
  const random = (seed: number) => () =>
    (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const [from, to] = (process.env.SOAK_SEEDS ?? "1-4").split("-").map(Number);
  const steps = Number(process.env.SOAK_STEPS ?? 30);
  const OPS = [
    ..."tick tick tick shift header group group sort filter groupBy groupBy patch insert".split(
      " ",
    ),
    ..."delete refresh toggle toggle hide accept rule rule scroll scroll detail".split(" "),
  ];
  type Rule = (row: Row) => boolean;

  /** `root`: the grid's own element. */
  const check = (root: Element, api: GridApi<Row>, rule: Rule, where: string): void => {
    const own = <T extends Element>(selector: string): T[] =>
      [...root.querySelectorAll<T>(selector)].filter((e) => e.closest(".bmesh") === root);
    for (const place of own<HTMLElement>(
      '[data-bmesh-row-id] [data-bmesh-column-type="selection"]',
    )) {
      const row = place.closest<HTMLElement>("[data-bmesh-row-id]")!;
      const id = row.dataset.bmeshRowId!;
      const inputs = row.querySelectorAll("input");
      expect(inputs.length, `${where}: boxes of ${id}`).toBe(1);
      expect(inputs[0]!.checked, `${where}: ${id}`).toBe(api.isRowSelected(id));
      expect(inputs[0]!.disabled, `${where}: ${id} disabled`).toBe(!rule(api.getRow(id)!));
      expect(inputs[0]!.getAttribute("aria-label"), where).toBe(`Select ${api.getRow(id)!.name}`);
    }
    const { selection } = api.getSnapshot();
    for (const element of own<HTMLElement>(".bmesh-group-row")) {
      const row = api.getRenderRow(element.dataset.bmeshRowId!);
      if (row?.kind !== "group") continue;
      const key = encodePathKey(
        row.group.path.map((p) => ({ field: String(p.field), value: p.key })),
      );
      const input = element.querySelector("input")!;
      expect(stateOf(input), `${where}: group ${key}`).toBe(triState(selection, key));
    }
    const state = triState(selection, ROOT_PATH_KEY);
    const isNothing = state === "partial" && shownCount(api).count === 0;
    const [header] = own<HTMLInputElement>('[role="columnheader"] input.bmesh-checkbox');
    expect(stateOf(header!), `${where}: header`).toBe(isNothing ? "none" : state);
  };

  for (const live of [false, true]) {
    for (let seed = from!; seed <= to!; seed += 1) {
      it(`T-SL-87 seed ${seed}${live ? " deferredLive" : ""}`, async () => {
        const next = random(seed * 7919);
        const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
        const all: Rule = () => true;
        const rules: readonly Rule[] = [all, (r) => r.ccy !== "EUR", (r) => /[02468]$/.test(r.id)];
        const rule = [all, all];
        const interactionOf = (at: number) => ({
          interaction: { rowName: (row: Row) => row.name, isRowSelectable: rule[at]! },
        });
        const inner = { rows: makeRows(8), adapter: makeAdapter(makeRows(8)) };
        const outer = { rows: makeRows(80), adapter: makeAdapter(makeRows(80)) };
        const innerApi: { current?: GridApi<Row> } = {};
        const setInner: { current?: (next: Options) => void } = {};
        const Inner = () => {
          const [over, set] = useState<Options>(() => interactionOf(1));
          const api = useGridApi<Row>({ adapter: inner.adapter, getRowId, columns, ...over });
          innerApi.current = api;
          setInner.current = set;
          return <BMesh api={api} aria-label="Inner" />;
        };
        const renderDetail = () => <Inner />;
        const t = await mount(
          {
            adapter: outer.adapter,
            detailRows: true,
            ...interactionOf(0),
            ...(live ? { live: deferredLive() } : {}),
          } as Options,
          { renderDetail },
        );
        const log: string[] = [];
        let made = 0;
        const gridOf = (label: string) =>
          document.querySelector<HTMLElement>(`.bmesh[aria-label="${label}"]`);
        for (let step = 0; step < steps; step += 1) {
          const at = next() < 0.3 && gridOf("Inner") && innerApi.current ? 1 : 0;
          const root = gridOf(at ? "Inner" : "Items")!;
          const api = at ? innerApi.current! : t.api();
          const data = at ? inner : outer;
          const op = pick(OPS);
          log.push(at ? `${op}'` : op);
          const own = (selector: string) =>
            [...root.querySelectorAll<HTMLElement>(selector)].filter(
              (e) => e.closest(".bmesh") === root,
            );
          const cells = own('[data-bmesh-row-id] [data-bmesh-column-type="selection"]');
          const slots = own("[data-bmesh-group-checkbox]");
          const groups = own(".bmesh-group-row");
          if (op === "tick" && cells.length > 0) {
            const place = pick(cells);
            const id = place.closest<HTMLElement>("[data-bmesh-row-id]")!.dataset.bmeshRowId!;
            const was = api.isRowSelected(id);
            const may = rule[at]!(api.getRow(id)!);
            if (next() < 0.7) await click(next() < 0.5 ? place : place.firstElementChild!);
            else await press(place, " ");
            expect(api.isRowSelected(id), `${log.join()}: tick ${id}`).toBe(may ? !was : was);
          } else if (op === "shift" && cells.length > 0) {
            await click(pick(cells), { shiftKey: true });
          } else if (op === "header") {
            await click(own('[role="columnheader"][data-bmesh-column-type="selection"]')[0]!);
          } else if (op === "group" && slots.length > 0) await click(pick(slots));
          else {
            await act(async () => {
              const setData = (rows: Row[]) => data.adapter.setData((data.rows = rows));
              const id = pick(data.rows).id;
              const ccy = pick(["GBP", "EUR", "CHF"]);
              if (op === "toggle" && groups.length > 0) {
                api.toggleGroup(pick(groups).dataset.bmeshRowId!);
              } else if (op === "sort") {
                const field = pick(["name", "ccy"] as const);
                api.setSort([{ field, direction: pick(["asc", "desc"] as const) }]);
              } else if (op === "filter") {
                const predicate = { field: "ccy", op: "eq", value: ccy } as never;
                api.setFilter(next() < 0.5 ? undefined : { kind: "predicate", predicate });
              } else if (op === "groupBy") api.setGroupBy(next() < 0.4 ? [] : [{ field: "ccy" }]);
              else if (op === "patch") {
                const name = `Item ${(made += 1)}`;
                setData(data.rows.map((r) => (r.id === id ? { ...r, ccy, name } : r)));
              } else if (op === "insert") {
                setData([{ id: `x${(made += 1)}`, name: `Item ${made}`, ccy }, ...data.rows]);
              } else if (op === "delete" && data.rows.length > 3) {
                setData(data.rows.filter((r) => r.id !== id));
              } else if (op === "refresh") void api.refresh();
              else if (op === "hide") api.setColumnVisibility("bmesh:selection", false);
              else if (op === "accept" && live && !at) api.applyPending();
              else if (op === "detail" && !at) {
                // One inner grid at a time: the open row closes first.
                const open = api.getState().expandedDetail[0] ?? pick(api.getLoadedRowIds());
                if (open !== undefined) api.toggleDetail(open);
              } else if (op === "scroll") {
                const scroller = own(".bmesh-viewport")[0]!;
                scroller.scrollTop = Math.floor(next() * 1_500);
                scroller.dispatchEvent(new Event("scroll"));
              }
            });
            if (op === "rule") {
              rule[at] = pick(rules);
              if (at) await act(async () => setInner.current!(interactionOf(1)));
              else await t.set(interactionOf(0));
            }
            if (op === "hide") {
              await settle(20);
              await act(async () => void api.setColumnVisibility("bmesh:selection", true));
            }
          }
          await settle(/tick|shift|header|rule/.test(op) ? 30 : 160);
          check(gridOf("Items")!, t.api(), rule[0]!, log.join());
          const nested = gridOf("Inner");
          if (nested) check(nested, innerApi.current!, rule[1]!, `${log.join()} (inner)`);
        }
      }, 60_000);
    }
  }
});

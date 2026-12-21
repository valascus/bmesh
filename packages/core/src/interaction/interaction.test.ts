import { describe, expect, it } from "vitest";
import { editSeamsOf, type EditController } from "../editing/edit-seams";
import { createGrid } from "../grid/create-grid";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { DEFAULT_INTERACTION_OPTIONS, resolveInteractionOptions } from "./interaction-options";
import { interactionOf } from "./open-row";

interface Row {
  readonly id: string;
  readonly name: string;
  readonly amount: number;
  readonly locked?: boolean;
}
const rows: Row[] = [
  { id: "a", name: "Alpha", amount: 1 },
  { id: "b", name: "Beta", amount: 2, locked: true },
];

const setup = async () => {
  const scheduler = createManualScheduler();
  const adapter = new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "name", field: "name", type: "string", editable: true },
      { id: "amount", field: "amount", type: "number" },
    ],
    getRowId: (r) => r.id,
  });
  const grid = Object.assign(createGrid<Row>({ adapter, getRowId: (r) => r.id, scheduler }), {
    adapter,
    scheduler,
  });
  scheduler.tick();
  await Promise.resolve();
  await Promise.resolve();
  return grid;
};

const controller = (overrides: Partial<EditController<Row>> = {}): EditController<Row> => ({
  canEdit: () => true,
  activate: () => true,
  bind: () => {
    throw new Error("not used");
  },
  ...overrides,
});

describe("interaction options (D-22)", () => {
  it("applies the library defaults", () => {
    const resolved = resolveInteractionOptions(undefined);
    expect(resolved.rowClick).toBe("replace");
    expect(resolved.contextMenuSelection).toBe("preserve");
    expect(resolved.escape).toBe("clear-range");
    expect(resolved.selectionColumn).toMatchObject({ header: "checkbox", pin: "start" });
    expect(resolved.rangeLimit).toBe(1000);
    expect(resolved).toBe(DEFAULT_INTERACTION_OPTIONS);
  });

  it("keeps supplied values and rejects a non-positive range limit", () => {
    const resolved = resolveInteractionOptions<Row>({ rowClick: "open", rangeLimit: -1 });
    expect(resolved.rowClick).toBe("open");
    expect(resolved.rangeLimit).toBe(1000);
  });
});

describe("open row (§8.17)", () => {
  it("captures the row at open, emits openRow once and notifies on change only", async () => {
    const grid = await setup();
    const host = interactionOf(grid);
    const opened: string[] = [];
    let notified = 0;
    host.events.openRow.subscribe((e) => opened.push(`${e.rowId}:${e.source}`));
    host.subscribeOpenRow(() => (notified += 1));
    host.setOpenRow("a", "click");
    host.setOpenRow("a", "click");
    expect(host.getOpenRow()).toBe("a");
    expect(host.getOpenRowData()?.name).toBe("Alpha");
    expect(opened).toEqual(["a:click"]);
    expect(notified).toBe(1);
    host.setOpenRow(undefined);
    expect(host.getOpenRowData()).toBeUndefined();
    expect(notified).toBe(2);
    grid.destroy();
  });

  it("refreshes the open row's data from publications", async () => {
    const grid = await setup();
    const host = interactionOf(grid);
    host.setOpenRow("a");
    grid.adapter.setData([{ id: "a", name: "Alpha 2", amount: 1 }, rows[1] as Row]);
    grid.refetch();
    for (let i = 0; i < 5; i += 1) {
      grid.scheduler.tick();
      grid.scheduler.advance(50);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(host.getOpenRowData()?.name).toBe("Alpha 2");
    grid.destroy();
  });
});

describe("edit seams (§7.16)", () => {
  it("the one gate reports each reject reason and emits editRejected", async () => {
    const grid = await setup();
    const seams = editSeamsOf(grid);
    const rejected: string[] = [];
    interactionOf(grid).events.editRejected.subscribe((e) => rejected.push(e.reason));
    expect(seams.canEdit("a", "name")).toBe(false);
    expect(seams.rejectReason("a", "name")).toBe("no-controller");
    expect(seams.rejectReason("a", "amount")).toBe("column-not-editable");
    expect(seams.rejectReason("zz", "name")).toBe("not-a-data-row");
    seams.setRowLockedPredicate((row) => row.locked === true);
    expect(seams.rejectReason("b", "name")).toBe("row-locked");
    const detach = seams.attachEditController(controller());
    expect(detach.ok).toBe(true);
    expect(seams.canEdit("a", "name")).toBe(true);
    expect(seams.attachEditController(controller()).ok).toBe(false);
    expect(seams.startEdit("a", "amount").ok).toBe(false);
    expect(rejected).toEqual(["column-not-editable"]);
    if (detach.ok) detach.value();
    expect(seams.canEdit("a", "name")).toBe(false);
    grid.destroy();
  });

  it("startEdit activates the controller and emits cellActivate", async () => {
    const grid = await setup();
    const seams = editSeamsOf(grid);
    const calls: string[] = [];
    seams.attachEditController(
      controller({ activate: (r, c, t) => (calls.push(`${r}/${c}/${t}`), true) }),
    );
    const activated: string[] = [];
    interactionOf(grid).events.cellActivate.subscribe((e) => activated.push(e.trigger));
    expect(seams.startEdit("a", "name").ok).toBe(true);
    expect(seams.activate("a", "name", "f2")).toBe(true);
    expect(calls).toEqual(["a/name/api", "a/name/f2"]);
    expect(activated).toEqual(["api", "f2"]);
    grid.destroy();
  });

  it("setCellEditState has a single writer, notifies only that cell and retains the row", async () => {
    const grid = await setup();
    const seams = editSeamsOf(grid);
    let nameHits = 0;
    let otherHits = 0;
    seams.subscribeCellEdit("a", "name", () => (nameHits += 1));
    seams.subscribeCellEdit("b", "name", () => (otherHits += 1));
    seams.setCellEditState("a", "name", { phase: "editing", token: 1 });
    expect(seams.getCellEditState("a", "name")).toBeUndefined();
    seams.attachEditController(controller());
    seams.setCellEditState("a", "name", { phase: "editing", token: 1 });
    expect(seams.getCellEditState("a", "name")).toMatchObject({ rowId: "a", phase: "editing" });
    expect([...seams.getRetainedRowIds()]).toEqual(["a"]);
    seams.setCellEditState("a", "name", undefined);
    expect(seams.getRetainedRowIds().size).toBe(0);
    expect(nameHits).toBe(2);
    expect(otherHits).toBe(0);
    grid.destroy();
  });
});

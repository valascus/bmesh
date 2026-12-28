import { describe, expect, it } from "vitest";
import type { ViewQuery } from "../grid/internal/seams";
import { createDiagnostics } from "../diagnostics/diagnostics";
import { createGridEventChannels } from "../grid/internal/events";
import type { GroupRow } from "../grouping/group-rows";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createGroupTreeController } from "./group-tree-controller";
import { ROOT_PATH_KEY, encodePathKey } from "./path-key";

interface Row {
  id: string;
  region: string;
}
const group = (key: string, rowCount = 2): GroupRow<Row> => ({
  kind: "group",
  id: `group:region:string:"${key}"`,
  level: 0,
  field: "region",
  key,
  path: [{ field: "region", key }],
  rowCount,
  aggregations: {},
});
const pathKey = (key: string) => encodePathKey([{ field: "region", value: key }]);

const setup = () => {
  let key = "q1";
  const committed: ViewQuery<Row> = { groupBy: [{ field: "region" }] };
  const adapter = new InMemoryAdapter<Row>({ rows: [], columns: [], getRowId: (r) => r.id });
  const controller = createGroupTreeController<Row>({
    ctx: {
      adapter: () => adapter,
      capabilities: () => adapter.capabilities,
      schema: () => adapter.columns,
      events: createGridEventChannels<Row>(),
      diagnostics: createDiagnostics(),
      getRowId: (r) => r.id,
    },
    query: { rowKey: () => key, committed: () => committed, isGrouped: () => true },
    blockSize: () => 50,
    maxBlocks: 100,
    retained: () => false,
    isDestroyed: () => false,
    expansionChanged: () => {},
  });
  const land = (...groups: GroupRow<Row>[]): void => {
    controller.tree().request(ROOT_PATH_KEY, 0, 1);
    controller.landGroups(ROOT_PATH_KEY, 0, 1, groups, groups.length);
  };
  return {
    controller,
    land,
    setKey(next: string) {
      key = next;
      controller.reset("query");
    },
  };
};

describe("group tree controller", () => {
  it("frees the nodes and blocks of the old query and keeps the expansion (INV-19)", () => {
    const { controller, land, setKey } = setup();
    land(group("A"), group("B"));
    controller.api.toggleGroup(group("A").id);
    controller.tree().request(pathKey("A"), 0, 1);
    controller.landRows(pathKey("A"), 0, 1, [{ id: "a1", region: "A" }], 1);
    expect(controller.row("a1")).toBeDefined();

    setKey("q2");
    const { cache } = controller.tree();
    expect([...cache.blocks("q1"), ...cache.blocks("q2")]).toEqual([]);
    expect(controller.row("a1")).toBeUndefined();
    expect(controller.group(pathKey("A"))).toBeUndefined();
    expect(controller.api.toggleGroup(group("A").id).ok).toBe(false);

    land(group("B"), group("A"));
    expect(controller.rowAt(1)).toMatchObject({ rowId: group("A").id, expanded: true });
  });

  it("keeps the count the children reported over an equally old count from the parent", () => {
    const { controller, land } = setup();
    land(group("A", 10));
    controller.api.toggleGroup(group("A").id);
    controller.tree().request(pathKey("A"), 0, 1);
    controller.landRows(pathKey("A"), 0, 1, [{ id: "a1", region: "A" }], 1);
    expect(controller.size()).toBe(2);
    controller.tree().markAllStale();
    land(group("A", 10));
    expect(controller.size()).toBe(2);
  });

  it("keeps the identity of an unchanged group through a refresh (R-APP-11)", () => {
    const { controller, land } = setup();
    land({ ...group("A"), aggregations: { sum: 1 } }, { ...group("B"), aggregations: { sum: 2 } });
    const [a, b] = [controller.rowAt(0), controller.rowAt(1)];
    controller.tree().markAllStale();
    land({ ...group("A"), aggregations: { sum: 1 } }, { ...group("B"), aggregations: { sum: 3 } });
    expect(controller.rowAt(0)).toBe(a);
    expect(controller.rowAt(1)).not.toBe(b);
    expect(controller.rowAt(1)).toMatchObject({ group: { aggregations: { sum: 3 } } });
  });

  it("T-GT-07 a group-update changes one group in place; a count of 0 removes it", () => {
    const { controller, land } = setup();
    land(group("A"), group("B"));
    controller.api.toggleGroup(group("A").id);
    const b = controller.rowAt(3);
    const update = (patch: object) =>
      controller.update({ kind: "group-update", pathKey: pathKey("A"), ...patch });
    expect(update({ aggregates: { sum: 5 }, meta: { note: "x" } })).toBe(true);
    expect(controller.rowAt(0)).toMatchObject({
      expanded: true,
      group: { rowCount: 2, aggregations: { sum: 5 }, meta: { note: "x" } },
    });
    expect(controller.rowAt(3)).toBe(b);
    expect(update({ rowCount: 0 })).toBe(true);
    expect(controller.size()).toBe(1);
    expect(controller.update({ kind: "group-update", pathKey: pathKey("Z") })).toBe(false);
  });

  it("reports the parent group and the exact display size, or -1", () => {
    const { controller, land } = setup();
    expect(controller.api._groupedRowCount()).toBe(-1);
    land(group("A"), group("B"));
    expect(controller.api._groupedRowCount()).toBe(2);
    controller.api.toggleGroup(group("A").id);
    controller.tree().request(pathKey("A"), 0, 1);
    controller.landRows(pathKey("A"), 0, 1, [{ id: "a1", region: "A" }], 1);
    expect(controller.api._groupedRowCount()).toBe(3);
    expect(controller.api._parentGroupId("a1")).toBe(group("A").id);
    expect(controller.api._parentGroupId(group("A").id)).toBeUndefined();
  });

  it("reuses render rows until their content changes", () => {
    const { controller, land } = setup();
    land(group("A"), group("B"));
    const [a, b] = [controller.rowAt(0), controller.rowAt(1)];
    controller.api.toggleGroup(group("A").id);
    expect(controller.rowAt(0)).not.toBe(a);
    expect(controller.rowAt(3)).toBe(b);
    expect(controller.rowAt(1)).toBe(controller.rowAt(1));
  });
});

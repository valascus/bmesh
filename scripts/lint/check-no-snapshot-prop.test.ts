import { describe, expect, it } from "vitest";
import { findSnapshotProps, scanSnapshotProps } from "./check-no-snapshot-prop";

describe("check-no-snapshot-prop", () => {
  it("flags a Props type that mentions GridSnapshot", () => {
    const source = [
      "export interface PanelProps<TRow> {",
      "  snapshot: GridSnapshot<TRow>;",
      "}",
      "type OtherProps = { view: Pick<GridSnapshot<Row>, 'rows'> };",
    ].join("\n");
    expect(findSnapshotProps("a.tsx", source).map((v) => v.line)).toEqual([1, 4]);
  });

  it("flags a component given a snapshot prop", () => {
    const source = 'const x = <PinnedRowPanel position="top" snapshot={snap} />;';
    expect(findSnapshotProps("a.tsx", source)).toHaveLength(1);
  });

  it("ignores context types and plain variables", () => {
    const source = [
      "export interface ColumnHeaderSlotContext<TRow> { snapshot: GridSnapshot<TRow> }",
      "const snapshot = api.getSnapshot();",
      "export interface PanelProps { view: PinnedRowView<Row> }",
    ].join("\n");
    expect(findSnapshotProps("a.tsx", source)).toEqual([]);
  });

  it("the packages tree is clean", () => {
    expect(scanSnapshotProps("packages")).toEqual([]);
  });
});

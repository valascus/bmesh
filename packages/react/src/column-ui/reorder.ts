export type ColumnReorderZone = "visibleStart" | "visibleMain" | "visibleEnd";

export type ColumnReorderPlacement = "before" | "after";

export interface ColumnOrderApi {
  setColumnOrder(order: readonly string[]): unknown;
}

export interface ColumnReorderLayout {
  visibleStart: readonly string[];
  visibleMain: readonly string[];
  visibleEnd: readonly string[];
}

export interface ColumnReorderTarget {
  columnId: string;
  zone: ColumnReorderZone;
  left: number;
  right: number;
}

export interface GetColumnReorderDropInput {
  draggedColumnId: string;
  draggedZone: ColumnReorderZone;
  pointerClientX: number;
  targets: readonly ColumnReorderTarget[];
}

export interface ValidColumnReorderDrop {
  kind: "valid";
  zone: ColumnReorderZone;
  targetColumnId: string;
  placement: ColumnReorderPlacement;
}

export interface RejectedColumnReorderDrop {
  kind: "rejected";
  announcement: typeof crossZoneDropAnnouncement;
}

export type ColumnReorderDrop = ValidColumnReorderDrop | RejectedColumnReorderDrop;

export interface CommitColumnReorderInput {
  api: ColumnOrderApi;
  layout: ColumnReorderLayout;
  draggedColumnId: string;
  drop: ColumnReorderDrop;
}

export interface CommittedColumnReorder {
  committed: true;
  order: string[];
}

export interface RejectedColumnReorderCommit {
  committed: false;
  announcement: typeof crossZoneDropAnnouncement;
}

export type ColumnReorderCommit = CommittedColumnReorder | RejectedColumnReorderCommit;

export const crossZoneDropAnnouncement = "Cannot drop here. Use the column menu to change pinning.";

export const getColumnReorderDrop = (input: GetColumnReorderDropInput): ColumnReorderDrop => {
  const target = input.targets.find(
    (item) => input.pointerClientX >= item.left && input.pointerClientX <= item.right,
  );

  if (!target || target.zone !== input.draggedZone) {
    return { kind: "rejected", announcement: crossZoneDropAnnouncement };
  }

  const midpoint = target.left + (target.right - target.left) / 2;
  return {
    kind: "valid",
    zone: target.zone,
    targetColumnId: target.columnId,
    placement: input.pointerClientX < midpoint ? "before" : "after",
  };
};

export const commitColumnReorder = (input: CommitColumnReorderInput): ColumnReorderCommit => {
  if (input.drop.kind === "rejected") {
    return { committed: false, announcement: input.drop.announcement };
  }

  const zoneIds = input.layout[input.drop.zone];
  if (!zoneIds.includes(input.draggedColumnId) || !zoneIds.includes(input.drop.targetColumnId)) {
    return { committed: false, announcement: crossZoneDropAnnouncement };
  }

  const reorderedZone = zoneIds.filter((columnId) => columnId !== input.draggedColumnId);
  const targetIndex = reorderedZone.indexOf(input.drop.targetColumnId);
  const insertIndex =
    targetIndex === -1
      ? reorderedZone.length
      : targetIndex + (input.drop.placement === "after" ? 1 : 0);
  reorderedZone.splice(insertIndex, 0, input.draggedColumnId);

  const order = [
    ...(input.drop.zone === "visibleStart" ? reorderedZone : input.layout.visibleStart),
    ...(input.drop.zone === "visibleMain" ? reorderedZone : input.layout.visibleMain),
    ...(input.drop.zone === "visibleEnd" ? reorderedZone : input.layout.visibleEnd),
  ];

  input.api.setColumnOrder(order);
  return { committed: true, order };
};

export type ColumnReorderZone = "visibleStart" | "visibleMain" | "visibleEnd";

export type ColumnReorderPlacement = "before" | "after";

export interface ColumnOrderApi {
  setColumnOrder(order: readonly string[]): unknown;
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
  /** Every column id, hidden ones too: they keep their places. */
  order: readonly string[];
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

/** The order with one column moved next to another. */
export const placeColumn = (
  order: readonly string[],
  columnId: string,
  targetId: string,
  placement: ColumnReorderPlacement,
): string[] => {
  if (columnId === targetId) return [...order];
  const next = order.filter((id) => id !== columnId);
  next.splice(next.indexOf(targetId) + (placement === "after" ? 1 : 0), 0, columnId);
  return next;
};

export const commitColumnReorder = (input: CommitColumnReorderInput): ColumnReorderCommit => {
  if (input.drop.kind === "rejected") {
    return { committed: false, announcement: input.drop.announcement };
  }

  const { targetColumnId, placement } = input.drop;
  const order = placeColumn(input.order, input.draggedColumnId, targetColumnId, placement);
  input.api.setColumnOrder(order);
  return { committed: true, order };
};

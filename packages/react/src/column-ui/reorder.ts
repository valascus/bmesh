export type ColumnReorderZone = "visibleStart" | "visibleMain" | "visibleEnd";

export type ColumnReorderPlacement = "before" | "after";

export interface ColumnReorderTarget {
  columnId: string;
  zone: ColumnReorderZone;
  left: number;
  right: number;
}

export interface GetColumnReorderDropInput {
  draggedZone: ColumnReorderZone;
  pointerClientX: number;
  targets: readonly ColumnReorderTarget[];
}

/** Next to which column the dragged one goes. */
export interface ColumnReorderDrop {
  columnId: string;
  placement: ColumnReorderPlacement;
}

/** Undefined where the column cannot be dropped: outside of the header, or in another zone. */
export const getColumnReorderDrop = ({
  draggedZone,
  pointerClientX,
  targets,
}: GetColumnReorderDropInput): ColumnReorderDrop | undefined => {
  const target = targets.find(
    ({ left, right }) => pointerClientX >= left && pointerClientX <= right,
  );
  if (target?.zone !== draggedZone) return undefined;
  const midpoint = target.left + (target.right - target.left) / 2;
  return {
    columnId: target.columnId,
    placement: pointerClientX < midpoint ? "before" : "after",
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

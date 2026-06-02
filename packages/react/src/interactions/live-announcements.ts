import type { RangeSelection, Selection, SortClause } from "@bgrid/core";

export const blockedCopyAnnouncement =
  "Cannot copy across unloaded rows. Scroll to load them first.";
export const emptyCopyAnnouncement = "Nothing selected to copy.";

export type AnnouncementKey =
  | "grid.loading"
  | "grid.loadedRows"
  | "grid.sortChanged"
  | "grid.sortCleared"
  | "grid.selectedRows"
  | "grid.allMatchingSelected"
  | "grid.selectAllExact"
  | "grid.selectAllApproximate"
  | "grid.selectAllMatching"
  | "grid.rangeSelected"
  | "grid.copiedCells"
  | "grid.copiedCellsWithSkipped"
  | "grid.copyEmpty"
  | "grid.copyBlocked"
  | "grid.bulkActionRun"
  | "grid.bulkActionRunNoCount";

export interface AnnouncementFormatInput {
  messages?: Readonly<Record<string, string>> | undefined;
}

export type LiveAnnouncement<TRow> =
  | { kind: "loading" }
  | { kind: "loadedRows"; rowCount: number }
  | { kind: "sortChanged"; sort: readonly SortClause<TRow>[] | undefined }
  | { kind: "selectedRows"; rowCount: number | undefined; allMatching?: boolean }
  | { kind: "rangeSelected"; cellCount: number }
  | { kind: "copiedCells"; cellCount: number; skippedRowCount?: number }
  | { kind: "copyEmpty" }
  | { kind: "copyBlocked" }
  | { kind: "bulkActionRun"; label: string; rowCount: number | undefined };

const message = (
  messages: Readonly<Record<string, string>> | undefined,
  key: AnnouncementKey,
  fallback: string,
): string => messages?.[key] ?? fallback;

const interpolate = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{([a-zA-Z]+)\}/g, (match, key: string) => {
    const value = values[key];
    return value === undefined ? match : String(value);
  });

export const formatLoadingAnnouncement = (input: AnnouncementFormatInput = {}): string =>
  message(input.messages, "grid.loading", "Loading rows");

export const formatLoadedRowsAnnouncement = (
  rowCount: number,
  input: AnnouncementFormatInput = {},
): string =>
  interpolate(message(input.messages, "grid.loadedRows", "{rowCount} rows loaded"), { rowCount });

export const formatSortChangedAnnouncement = <TRow>(
  sort: readonly SortClause<TRow>[] | undefined,
  input: AnnouncementFormatInput = {},
): string => {
  const first = sort?.[0];
  if (first === undefined) {
    return message(input.messages, "grid.sortCleared", "Sort cleared");
  }
  const direction =
    first.direction === "asc" ? "ascending" : first.direction === "desc" ? "descending" : "";
  const fallback = `Sorted by ${String(first.field)} ${direction}`;
  return interpolate(message(input.messages, "grid.sortChanged", fallback), {
    field: String(first.field),
    direction,
  });
};

export const getSelectedRowCount = <TRow>(
  selection: Selection<TRow>,
  totalCount?: number,
): number | undefined => {
  if (selection.kind === "explicit") return selection.rowIds.size;
  if (totalCount === undefined) return undefined;
  return Math.max(0, (totalCount ?? 0) - selection.excludedRowIds.size);
};

export const formatSelectedRowsAnnouncement = <TRow>(
  selection: Selection<TRow>,
  input: AnnouncementFormatInput & { totalCount?: number } = {},
): string => {
  const rowCount = getSelectedRowCount(selection, input.totalCount);
  if (selection.kind === "all-matching" && rowCount === undefined) {
    return message(input.messages, "grid.allMatchingSelected", "All matching rows selected");
  }
  return interpolate(message(input.messages, "grid.selectedRows", "{rowCount} rows selected"), {
    rowCount: rowCount ?? 0,
  });
};

export const rangeCellCount = (
  range: RangeSelection,
  rowIds: readonly string[],
  columnIds: readonly string[],
): number => {
  const anchorRowIndex = rowIds.indexOf(range.anchor.rowId);
  const focusRowIndex = rowIds.indexOf(range.focus.rowId);
  const anchorColumnIndex = columnIds.indexOf(range.anchor.columnId);
  const focusColumnIndex = columnIds.indexOf(range.focus.columnId);
  if (
    anchorRowIndex === -1 ||
    focusRowIndex === -1 ||
    anchorColumnIndex === -1 ||
    focusColumnIndex === -1
  ) {
    return 1;
  }
  return (
    (Math.abs(anchorRowIndex - focusRowIndex) + 1) *
    (Math.abs(anchorColumnIndex - focusColumnIndex) + 1)
  );
};

export const formatRangeSelectedAnnouncement = (
  cellCount: number,
  input: AnnouncementFormatInput = {},
): string =>
  interpolate(message(input.messages, "grid.rangeSelected", "{cellCount} cells selected"), {
    cellCount,
  });

export const formatCopiedCellsAnnouncement = (
  cellCount: number,
  input: AnnouncementFormatInput & { skippedRowCount?: number | undefined } = {},
): string => {
  if (input.skippedRowCount !== undefined && input.skippedRowCount > 0) {
    return interpolate(
      message(
        input.messages,
        "grid.copiedCellsWithSkipped",
        "Copied {cellCount} cells; skipped {skippedRowCount} non-data rows",
      ),
      {
        cellCount,
        skippedRowCount: input.skippedRowCount,
      },
    );
  }
  return interpolate(message(input.messages, "grid.copiedCells", "Copied {cellCount} cells"), {
    cellCount,
  });
};

export const formatBlockedCopyAnnouncement = (input: AnnouncementFormatInput = {}): string =>
  message(input.messages, "grid.copyBlocked", blockedCopyAnnouncement);

export const formatLiveAnnouncement = <TRow>(
  announcement: LiveAnnouncement<TRow>,
  input: AnnouncementFormatInput = {},
): string => {
  switch (announcement.kind) {
    case "loading":
      return formatLoadingAnnouncement(input);
    case "loadedRows":
      return formatLoadedRowsAnnouncement(announcement.rowCount, input);
    case "sortChanged":
      return formatSortChangedAnnouncement(announcement.sort, input);
    case "selectedRows":
      if (announcement.allMatching === true && announcement.rowCount === undefined) {
        return message(input.messages, "grid.allMatchingSelected", "All matching rows selected");
      }
      return interpolate(message(input.messages, "grid.selectedRows", "{rowCount} rows selected"), {
        rowCount: announcement.rowCount ?? 0,
      });
    case "rangeSelected":
      return formatRangeSelectedAnnouncement(announcement.cellCount, input);
    case "copiedCells":
      return formatCopiedCellsAnnouncement(announcement.cellCount, {
        ...input,
        ...(announcement.skippedRowCount !== undefined
          ? { skippedRowCount: announcement.skippedRowCount }
          : {}),
      });
    case "copyEmpty":
      return message(input.messages, "grid.copyEmpty", emptyCopyAnnouncement);
    case "copyBlocked":
      return formatBlockedCopyAnnouncement(input);
    case "bulkActionRun":
      // For "none" precision (count unknown) we cannot honestly say "0 rows", so announce a
      // count-less variant instead.
      if (announcement.rowCount === undefined) {
        return interpolate(
          message(input.messages, "grid.bulkActionRunNoCount", "{label} applied to selected rows"),
          { label: announcement.label },
        );
      }
      return interpolate(
        message(input.messages, "grid.bulkActionRun", "{label} applied to {rowCount} rows"),
        { label: announcement.label, rowCount: announcement.rowCount },
      );
  }
};

export interface DebouncedAnnouncer {
  announce(message: string): void;
  flush(): void;
  cancel(): void;
}

export const createDebouncedAnnouncer = (
  delayMs: number,
  emit: (message: string) => void,
): DebouncedAnnouncer => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = "";
  const clear = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    announce(next) {
      pending = next;
      clear();
      timer = setTimeout(() => {
        timer = undefined;
        emit(pending);
      }, delayMs);
    },
    flush() {
      if (timer === undefined) return;
      clear();
      emit(pending);
    },
    cancel() {
      clear();
      pending = "";
    },
  };
};

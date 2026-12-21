import { defaultMessages, resolveMessage } from "@bmesh/core";
import type {
  BMeshMessageKey,
  BMeshMessages,
  RangeSelection,
  Selection,
  SortClause,
} from "@bmesh/core";

// Sourced from the core catalog so the inline announcements cannot drift from the defaults.
export const blockedCopyAnnouncement: string = defaultMessages["grid.copyBlocked"];
export const emptyCopyAnnouncement: string = defaultMessages["grid.copyEmpty"];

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
  messages?: BMeshMessages | undefined;
  locale?: string | undefined;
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
  messages: BMeshMessages | undefined,
  key: BMeshMessageKey,
  count?: number,
  locale = "en-US",
): string => resolveMessage(messages ?? {}, key, locale, count);

const interpolate = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{([a-zA-Z]+)\}/g, (match, key: string) => {
    const value = values[key];
    return value === undefined ? match : String(value);
  });

export const formatLoadingAnnouncement = (input: AnnouncementFormatInput = {}): string =>
  message(input.messages, "grid.loading", undefined, input.locale);

export const formatLoadedRowsAnnouncement = (
  rowCount: number,
  input: AnnouncementFormatInput = {},
): string =>
  interpolate(message(input.messages, "grid.loadedRows", rowCount, input.locale), { rowCount });

export const formatSortChangedAnnouncement = <TRow>(
  sort: readonly SortClause<TRow>[] | undefined,
  input: AnnouncementFormatInput = {},
): string => {
  const first = sort?.[0];
  if (first === undefined) {
    return message(input.messages, "grid.sortCleared", undefined, input.locale);
  }
  const direction =
    first.direction === "asc" ? "ascending" : first.direction === "desc" ? "descending" : "";
  return interpolate(message(input.messages, "grid.sortChanged", undefined, input.locale), {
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
    return message(input.messages, "grid.allMatchingSelected", undefined, input.locale);
  }
  return interpolate(message(input.messages, "grid.selectedRows", rowCount ?? 0, input.locale), {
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
  interpolate(message(input.messages, "grid.rangeSelected", cellCount, input.locale), {
    cellCount,
  });

export const formatCopiedCellsAnnouncement = (
  cellCount: number,
  input: AnnouncementFormatInput & { skippedRowCount?: number | undefined } = {},
): string => {
  if (input.skippedRowCount !== undefined && input.skippedRowCount > 0) {
    return interpolate(
      message(input.messages, "grid.copiedCellsWithSkipped", cellCount, input.locale),
      {
        cellCount,
        skippedRowCount: input.skippedRowCount,
      },
    );
  }
  return interpolate(message(input.messages, "grid.copiedCells", cellCount, input.locale), {
    cellCount,
  });
};

export const formatBlockedCopyAnnouncement = (input: AnnouncementFormatInput = {}): string =>
  message(input.messages, "grid.copyBlocked", undefined, input.locale);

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
        return message(input.messages, "grid.allMatchingSelected", undefined, input.locale);
      }
      return interpolate(
        message(input.messages, "grid.selectedRows", announcement.rowCount ?? 0, input.locale),
        { rowCount: announcement.rowCount ?? 0 },
      );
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
      return message(input.messages, "grid.copyEmpty", undefined, input.locale);
    case "copyBlocked":
      return formatBlockedCopyAnnouncement(input);
    case "bulkActionRun":
      // For "none" precision (count unknown) we cannot honestly say "0 rows", so announce a
      // count-less variant instead.
      if (announcement.rowCount === undefined) {
        return interpolate(
          message(input.messages, "grid.bulkActionRunNoCount", undefined, input.locale),
          { label: announcement.label },
        );
      }
      return interpolate(
        message(input.messages, "grid.bulkActionRun", announcement.rowCount, input.locale),
        { label: announcement.label, rowCount: announcement.rowCount },
      );
  }
};

export interface DebouncedAnnouncer {
  announce(message: string): void;
  flush(): void;
  cancel(): void;
}

/** The timer seam of the announcer: the grid scheduler, a test clock, or (default) `setTimeout`. */
export interface AnnouncerClock {
  scheduleAfter(delayMs: number, task: () => void): () => void;
}

export const systemAnnouncerClock: AnnouncerClock = {
  scheduleAfter(delayMs, task) {
    const id = setTimeout(task, delayMs);
    return () => clearTimeout(id);
  },
};

export const createDebouncedAnnouncer = (
  delayMs: number,
  emit: (message: string) => void,
  clock: AnnouncerClock = systemAnnouncerClock,
): DebouncedAnnouncer => {
  let cancelTimer: (() => void) | undefined;
  let pending = "";
  const clear = () => {
    if (cancelTimer === undefined) return;
    cancelTimer();
    cancelTimer = undefined;
  };
  return {
    announce(next) {
      pending = next;
      clear();
      cancelTimer = clock.scheduleAfter(delayMs, () => {
        cancelTimer = undefined;
        emit(pending);
      });
    },
    flush() {
      if (cancelTimer === undefined) return;
      clear();
      emit(pending);
    },
    cancel() {
      clear();
      pending = "";
    },
  };
};

import { gridMessages, resolveGridMessage } from "@bmesh/core";
import type { GridMessageKey, BMeshMessages, RangeSelection, SortClause } from "@bmesh/core";

// Sourced from the core catalog so the inline announcements cannot drift from the defaults.
export const blockedCopyAnnouncement: string = gridMessages["grid.copyBlocked"];
export const emptyCopyAnnouncement: string = gridMessages["grid.copyEmpty"];

export type AnnouncementKey =
  | "grid.loading"
  | "grid.loadedRows"
  | "grid.sortChanged"
  | "grid.sortCleared"
  | "grid.selectedRows"
  | "grid.selectedRowsApproximate"
  | "grid.selectedRowsUnknown"
  | "grid.hiddenRowsDeselected"
  | "grid.allMatchingSelected"
  | "grid.selectAllExact"
  | "grid.selectAllApproximate"
  | "grid.selectAllMatching"
  | "grid.rangeSelected"
  | "grid.rangeResolving"
  | "grid.rangeCapped"
  | "grid.rangeFailed"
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
  /** `rowCount: undefined`: the number is not known; `approximate`: it is not certain (INV-7). */
  | {
      kind: "selectedRows";
      rowCount: number | undefined;
      allMatching?: boolean;
      approximate?: boolean;
    }
  | { kind: "hiddenRowsDeselected"; rowCount: number }
  | { kind: "rangeSelected"; cellCount: number }
  /** A Shift-range over rows: it is being read, it is shorter than asked for, or it failed. */
  | { kind: "rangeResolving" }
  | { kind: "rangeCapped"; rowCount: number }
  | { kind: "rangeFailed" }
  | { kind: "copiedCells"; cellCount: number; skippedRowCount?: number }
  | { kind: "copyEmpty" }
  | { kind: "copyBlocked" }
  | { kind: "bulkActionRun"; label: string; rowCount: number | undefined };

/** A message of the catalog with its `{placeholders}` filled in; `count` picks the plural form. */
const message = (
  { messages = {}, locale = "en-US" }: AnnouncementFormatInput,
  key: GridMessageKey,
  values: Readonly<Record<string, string | number>> = {},
  count?: number,
): string =>
  resolveGridMessage(messages, key, locale, count).replace(
    /\{([a-zA-Z]+)\}/g,
    (match, name: string) => String(values[name] ?? match),
  );

export const formatLoadingAnnouncement = (input: AnnouncementFormatInput = {}): string =>
  message(input, "grid.loading");

export const formatLoadedRowsAnnouncement = (
  rowCount: number,
  input: AnnouncementFormatInput = {},
): string => message(input, "grid.loadedRows", { rowCount }, rowCount);

export const formatSortChangedAnnouncement = <TRow>(
  sort: readonly SortClause<TRow>[] | undefined,
  input: AnnouncementFormatInput = {},
): string => {
  const first = sort?.[0];
  if (first === undefined) {
    return message(input, "grid.sortCleared");
  }
  const direction =
    first.direction === "asc" ? "ascending" : first.direction === "desc" ? "descending" : "";
  return message(input, "grid.sortChanged", {
    field: String(first.field),
    direction,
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
  message(
    input,
    "grid.rangeSelected",
    {
      cellCount,
    },
    cellCount,
  );

export const formatCopiedCellsAnnouncement = (
  cellCount: number,
  input: AnnouncementFormatInput & { skippedRowCount?: number | undefined } = {},
): string => {
  const { skippedRowCount = 0 } = input;
  const key = skippedRowCount > 0 ? "grid.copiedCellsWithSkipped" : "grid.copiedCells";
  return message(input, key, { cellCount, skippedRowCount }, cellCount);
};

export const formatBlockedCopyAnnouncement = (input: AnnouncementFormatInput = {}): string =>
  message(input, "grid.copyBlocked");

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
      if (announcement.rowCount === undefined) {
        return message(
          input,
          announcement.allMatching ? "grid.allMatchingSelected" : "grid.selectedRowsUnknown",
        );
      }
      return message(
        input,
        announcement.approximate ? "grid.selectedRowsApproximate" : "grid.selectedRows",
        { rowCount: announcement.rowCount },
        announcement.rowCount,
      );
    case "hiddenRowsDeselected":
      return message(
        input,
        "grid.hiddenRowsDeselected",
        { rowCount: announcement.rowCount },
        announcement.rowCount,
      );
    case "rangeSelected":
      return formatRangeSelectedAnnouncement(announcement.cellCount, input);
    case "rangeCapped":
      return message(input, "grid.rangeCapped", announcement, announcement.rowCount);
    case "rangeResolving":
    case "rangeFailed":
      return message(input, `grid.${announcement.kind}`);
    case "copiedCells":
      return formatCopiedCellsAnnouncement(announcement.cellCount, {
        ...input,
        ...(announcement.skippedRowCount !== undefined
          ? { skippedRowCount: announcement.skippedRowCount }
          : {}),
      });
    case "copyEmpty":
      return message(input, "grid.copyEmpty");
    case "copyBlocked":
      return formatBlockedCopyAnnouncement(input);
    case "bulkActionRun":
      // For "none" precision (count unknown) we cannot honestly say "0 rows", so announce a
      // count-less variant instead.
      return message(
        input,
        announcement.rowCount === undefined ? "grid.bulkActionRunNoCount" : "grid.bulkActionRun",
        { label: announcement.label, rowCount: announcement.rowCount ?? 0 },
        announcement.rowCount,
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

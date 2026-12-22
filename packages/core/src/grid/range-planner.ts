import type { PaginationMode, TotalCountPrecision } from "../adapter/capabilities";
import type { Range } from "../adapter/query";

export type PlannerMode = "random-access" | "incremental-window";

export interface VisibleRangeInput {
  firstIndex: number;
  lastIndex: number;
  firstVisibleIndex: number;
  lastVisibleIndex: number;
}

export const selectPlanner = (caps: {
  pagination: PaginationMode;
  totalCount: TotalCountPrecision;
}): PlannerMode =>
  caps.pagination === "offset" && caps.totalCount !== "none"
    ? "random-access"
    : "incremental-window";

export interface RandomAccessPlanInput {
  visibleRange: VisibleRangeInput;
  maxRowsPerRequest: number;
  loadedRanges: readonly { offset: number; length: number }[];
}

export type IncrementalPlanInput =
  | {
      pagination: "cursor";
      direction: "next" | "prev";
      cursor?: string;
      maxRowsPerRequest: number;
      terminalReached?: boolean;
    }
  | {
      pagination: "offset";
      loadedRowCount: number;
      maxRowsPerRequest: number;
      terminalReached?: boolean;
    };

const intersect = (
  a: { start: number; end: number },
  b: { start: number; end: number },
): { start: number; end: number } | undefined => {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return start <= end ? { start, end } : undefined;
};

const planRandomAccess = (input: RandomAccessPlanInput): Range[] => {
  const { visibleRange, maxRowsPerRequest, loadedRanges } = input;
  if (visibleRange.lastIndex < visibleRange.firstIndex) return [];
  const want: { start: number; end: number }[] = [
    { start: visibleRange.firstIndex, end: visibleRange.lastIndex },
  ];

  // Subtract loaded ranges from want.
  for (const loaded of loadedRanges) {
    const loadedRange = { start: loaded.offset, end: loaded.offset + loaded.length - 1 };
    const next: { start: number; end: number }[] = [];
    for (const w of want) {
      const hit = intersect(w, loadedRange);
      if (!hit) {
        next.push(w);
        continue;
      }
      if (hit.start > w.start) next.push({ start: w.start, end: hit.start - 1 });
      if (hit.end < w.end) next.push({ start: hit.end + 1, end: w.end });
    }
    want.length = 0;
    want.push(...next);
  }

  // Chunk each gap into maxRowsPerRequest-sized requests.
  const out: Range[] = [];
  for (const gap of want) {
    let cursor = gap.start;
    while (cursor <= gap.end) {
      const remaining = gap.end - cursor + 1;
      const limit = Math.min(maxRowsPerRequest, remaining);
      out.push({ kind: "offset", offset: cursor, limit });
      cursor += limit;
    }
  }
  return out;
};

export const planIncremental = (input: IncrementalPlanInput): Range[] => {
  if (input.terminalReached) return [];
  if (input.pagination === "cursor") {
    const range: Range =
      input.cursor === undefined
        ? { kind: "cursor", direction: input.direction, limit: input.maxRowsPerRequest }
        : {
            kind: "cursor",
            cursor: input.cursor,
            direction: input.direction,
            limit: input.maxRowsPerRequest,
          };
    return [range];
  }
  // offset + totalCount: "none" — synthesize next offset.
  return [
    {
      kind: "offset",
      offset: input.loadedRowCount,
      limit: input.maxRowsPerRequest,
    },
  ];
};

export const planRanges = (
  mode: PlannerMode,
  input: RandomAccessPlanInput | IncrementalPlanInput,
): Range[] => {
  if (mode === "random-access") return planRandomAccess(input as RandomAccessPlanInput);
  return planIncremental(input as IncrementalPlanInput);
};

export const computeTotalForScrollExtent = (input: {
  precision: TotalCountPrecision;
  estimatedTotalCount?: number;
  observedTerminalCount?: number;
}): number | undefined => {
  if (input.precision === "none") return undefined;
  if (input.observedTerminalCount !== undefined) return input.observedTerminalCount;
  return input.estimatedTotalCount;
};

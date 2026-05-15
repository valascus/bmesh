export interface ViewportState {
  scrollTop: number;
  scrollLeft: number;
  containerHeight: number;
  containerWidth: number;
  rowHeight: number;
}

export interface VisibleRange {
  firstIndex: number;
  lastIndex: number;
  firstVisibleIndex: number;
  lastVisibleIndex: number;
}

export const computeVisibleRange = (
  viewport: Pick<ViewportState, "scrollTop" | "containerHeight" | "rowHeight">,
  opts: { totalRows: number; prefetchRows: number },
): VisibleRange => {
  const { scrollTop, containerHeight, rowHeight } = viewport;
  if (opts.totalRows <= 0) {
    return { firstIndex: 0, lastIndex: -1, firstVisibleIndex: 0, lastVisibleIndex: -1 };
  }
  const maxIndex = opts.totalRows - 1;
  const firstVisible = Math.min(maxIndex, Math.max(0, Math.floor(scrollTop / rowHeight)));
  const lastVisible = Math.min(
    maxIndex,
    Math.max(firstVisible, Math.ceil((scrollTop + containerHeight) / rowHeight) - 1),
  );
  return {
    firstVisibleIndex: firstVisible,
    lastVisibleIndex: lastVisible,
    firstIndex: Math.max(0, firstVisible - opts.prefetchRows),
    lastIndex: Math.min(maxIndex, lastVisible + opts.prefetchRows),
  };
};

export interface HorizontalWindow {
  firstIndex: number;
  lastIndex: number;
  offsets: Record<string, number>;
  totalWidth: number;
}

export interface ComputeHorizontalWindowInput {
  order: readonly string[];
  widths: Readonly<Record<string, number>>;
  scrollLeft: number;
  containerWidth: number;
  prefetchColumns: number;
}

export const computeHorizontalWindow = (input: ComputeHorizontalWindowInput): HorizontalWindow => {
  const { order, widths, scrollLeft, containerWidth, prefetchColumns } = input;
  const offsets: Record<string, number> = {};

  if (order.length === 0) {
    return { firstIndex: 0, lastIndex: -1, offsets, totalWidth: 0 };
  }

  const visibleStart = Math.max(0, scrollLeft);
  const visibleEnd = Math.max(visibleStart, visibleStart + Math.max(0, containerWidth));
  let running = 0;
  let firstVisible = -1;
  let lastVisible = -1;

  for (let i = 0; i < order.length; i += 1) {
    const id = order[i];
    if (id === undefined) continue;
    const width = Math.max(0, widths[id] ?? 0);
    offsets[id] = running;
    const columnStart = running;
    const columnEnd = running + width;
    if (firstVisible === -1 && columnEnd > visibleStart) {
      firstVisible = i;
    }
    if (columnStart < visibleEnd) {
      lastVisible = i;
    }
    running = columnEnd;
  }

  if (firstVisible === -1) firstVisible = order.length - 1;
  if (lastVisible === -1) lastVisible = firstVisible;

  return {
    firstIndex: Math.max(0, firstVisible - prefetchColumns),
    lastIndex: Math.min(order.length - 1, lastVisible + prefetchColumns),
    offsets,
    totalWidth: running,
  };
};

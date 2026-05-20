import { useEffect, useRef } from "react";
import { computeRenderRowMetrics } from "@bgrid/core";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import type { GridInteractionHandlers } from "../interactions/use-grid-interactions";
import { RowPool } from "./row-pool";

export interface ViewportProps {
  interactions: GridInteractionHandlers;
  prefetchColumns?: number | undefined;
}

export const Viewport = <TRow,>({ interactions, prefetchColumns = 3 }: ViewportProps) => {
  const api = useGridApiContext<TRow>();
  const snapshot = useGridSnapshot(api);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const updateSize = () => {
      api.setViewport({
        containerHeight: element.clientHeight,
        containerWidth: element.clientWidth,
      });
    };

    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [api]);

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const scrollTop = event.currentTarget.scrollTop;
    const scrollLeft = event.currentTarget.scrollLeft;
    api.setViewport({ scrollTop, scrollLeft });
  };

  const rowMetrics = computeRenderRowMetrics(snapshot.rows, () => snapshot.viewport.rowHeight);
  const knownTotalHeight =
    snapshot.totalCount !== undefined ? snapshot.totalCount * snapshot.viewport.rowHeight : 0;
  const innerHeight = Math.max(
    knownTotalHeight,
    snapshot.rowsStartIndex * snapshot.viewport.rowHeight + rowMetrics.totalHeight,
  );
  const innerWidth = snapshot.columnLayout.totalWidth;

  return (
    <div
      ref={containerRef}
      className="bgrid-viewport"
      role="rowgroup"
      tabIndex={0}
      onScroll={handleScroll}
      onKeyDown={interactions.onViewportKeyDown}
    >
      <div className="bgrid-viewport-spacer" style={{ height: innerHeight, width: innerWidth }}>
        <RowPool<TRow> interactions={interactions} prefetchColumns={prefetchColumns} />
      </div>
    </div>
  );
};

import { useEffect, useRef, useState } from "react";
import type { GridApi } from "@bgrid/core";
import { computeAriaColCount, gridAriaAttrs } from "../aria/aria-attrs";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { RowElementMapProvider } from "../intent/row-element-map";
import { usePendingIntents } from "../intent/pending-intents";
import type { BGridSlots } from "../types/bgrid-props";
import { Header } from "./header";
import { isGridBusy, renderGridOverlay } from "./slots";
import { Viewport } from "./viewport";

export interface GridViewProps<TRow> {
  api: GridApi<TRow>;
  slots: BGridSlots<TRow>;
  prefetchColumns?: number | undefined;
}

export const GridView = <TRow,>({ api, slots, prefetchColumns = 3 }: GridViewProps<TRow>) => {
  const snapshot = useGridSnapshot(api);
  const [rowMap] = useState(() => new Map<string, HTMLElement>());
  const [liveMessage, setLiveMessage] = useState("");
  const announcedInitialLoad = useRef(false);
  usePendingIntents(api, rowMap);

  useEffect(() => {
    if (snapshot.queryState.kind === "success" && !announcedInitialLoad.current) {
      announcedInitialLoad.current = true;
      const rowCount = snapshot.totalCount ?? snapshot.rows.length;
      setLiveMessage(`${rowCount} rows loaded`);
    }
  }, [snapshot.queryState, snapshot.totalCount, snapshot.rows.length]);

  useEffect(() => {
    if (liveMessage === "") return;
    const timeout = setTimeout(() => setLiveMessage(""), 1_000);
    return () => clearTimeout(timeout);
  }, [liveMessage]);

  const colCount = computeAriaColCount({
    start: snapshot.columnLayout.visibleStart.length,
    main: snapshot.columnLayout.visibleMain.length,
    end: snapshot.columnLayout.visibleEnd.length,
  });
  const overlay = renderGridOverlay({
    queryState: snapshot.queryState,
    rowCount: snapshot.rows.length,
    slots,
  });
  const showViewport = !(snapshot.rows.length === 0 && overlay != null);

  return (
    <RowElementMapProvider value={rowMap}>
      <>
        <div
          className="bgrid"
          role="grid"
          {...gridAriaAttrs({
            totalCount: snapshot.totalCount,
            colCount,
            busy: isGridBusy(snapshot.queryState),
          })}
        >
          <Header<TRow> prefetchColumns={prefetchColumns} />
          {showViewport ? <Viewport<TRow> prefetchColumns={prefetchColumns} /> : null}
          {overlay}
        </div>
        <div className="bgrid-status" role="status" aria-live="polite">
          {liveMessage}
        </div>
      </>
    </RowElementMapProvider>
  );
};

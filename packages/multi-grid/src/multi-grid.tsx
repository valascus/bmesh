import { useEffect, useRef, type ReactElement } from "react";
import { createMultiGrid } from "./coordinator";
import type {
  CreateMultiGridOptions,
  MultiGridCoordinator,
  MultiGridProps,
  PairEvent,
} from "./types";

export const MultiGrid = <TLeft = unknown, TRight = unknown>(
  props: MultiGridProps<TLeft, TRight>,
): ReactElement => {
  const {
    grids,
    matchSet,
    layout = "side-by-side",
    pairing,
    highlightClassName,
    scrollPartnerIntoView,
    onPair,
    onClearPair,
    children,
  } = props;

  // Hold the raw callbacks in a ref so prop changes take effect without re-creating the
  // coordinator. The wrappers passed into createMultiGrid read these (NOT each other).
  const callbacksRef = useRef<{
    onPair: ((event: PairEvent) => void) | undefined;
    onClearPair: (() => void) | undefined;
  }>({ onPair: undefined, onClearPair: undefined });
  callbacksRef.current = { onPair, onClearPair };

  const coordinatorRef = useRef<MultiGridCoordinator | undefined>(undefined);

  useEffect(() => {
    const options: CreateMultiGridOptions<TLeft, TRight> = {
      grids,
      matchSet,
      ...(pairing !== undefined ? { pairing } : {}),
      ...(highlightClassName !== undefined ? { highlightClassName } : {}),
      ...(scrollPartnerIntoView !== undefined ? { scrollPartnerIntoView } : {}),
      onPair: (event) => callbacksRef.current.onPair?.(event),
      onClearPair: () => callbacksRef.current.onClearPair?.(),
    };
    const coordinator = createMultiGrid(options);
    coordinatorRef.current = coordinator;
    return () => {
      coordinator.destroy();
      coordinatorRef.current = undefined;
    };
    // Re-create only when grid identities, the match set, or static config change.
  }, [
    grids[0].api,
    grids[1].api,
    grids[0].name,
    grids[1].name,
    matchSet,
    pairing,
    highlightClassName,
    scrollPartnerIntoView,
  ]);

  return (
    <div
      className="hbfs-grid-multi-grid"
      data-hbfs-grid-multi-grid-layout={layout}
      style={{
        display: "flex",
        flexDirection: layout === "stacked" ? "column" : "row",
        gap: 12,
        minBlockSize: 0,
        inlineSize: "100%",
        blockSize: "100%",
      }}
    >
      <div
        className="hbfs-grid-multi-grid-pane"
        style={{ flex: "1 1 0", minInlineSize: 0, minBlockSize: 0 }}
      >
        {children[0]}
      </div>
      <div
        className="hbfs-grid-multi-grid-pane"
        style={{ flex: "1 1 0", minInlineSize: 0, minBlockSize: 0 }}
      >
        {children[1]}
      </div>
    </div>
  );
};

import { memo } from "react";
import { useGridSelector } from "../../hooks/use-grid-selector";
import type { GridSelectorState } from "../../store/grid-source";

const selectBandSizes = <TRow,>(state: GridSelectorState<TRow>): number =>
  state.drafts.count * 65536 + state.keepOnTopIds.length;

/**
 * The non-virtual bands above the virtual window (§6.3): the Draft Band (editing, P12) and the
 * keep-on-top rows (P4). Both are empty placeholders until their phases land; they stay mounted
 * (hidden while empty) so the body structure does not change when the first draft appears.
 */
const BandsImpl = () => {
  const sizes = useGridSelector(selectBandSizes);
  const drafts = Math.floor(sizes / 65536);
  const keepOnTop = sizes % 65536;
  return (
    <>
      <div
        className="bmesh-band bmesh-band-draft"
        role="rowgroup"
        data-bmesh-band="draft"
        hidden={drafts === 0}
      />
      <div
        className="bmesh-band bmesh-band-keep-on-top"
        role="rowgroup"
        data-bmesh-band="keep-on-top"
        hidden={keepOnTop === 0}
      />
    </>
  );
};

export const Bands = /*#__PURE__*/ memo(
  /*#__PURE__*/ Object.assign(BandsImpl, { displayName: "Bands" }),
);

import { useShellMessages, type SelectionBannerContext } from "@bmesh/react";
import { countMessage } from "./count-message";
import { useFocusToGrid } from "./focus-grid";

export interface BMeshSelectAllBannerProps {
  context: SelectionBannerContext;
}

/** The offer to select every matching row. When it goes away with the focus in it, the grid gets the focus. */
export const BMeshSelectAllBanner = ({ context }: BMeshSelectAllBannerProps) => {
  const format = useShellMessages();
  const ref = useFocusToGrid(context.api);
  if (!context.visible) return null;
  return (
    <div ref={ref} className="bmesh-select-all-banner" role="status" aria-live="polite">
      <span className="bmesh-select-all-banner-summary">
        {context.isAllMatching
          ? format("bmesh.bulk.allMatching")
          : format(countMessage(context.selectedCountPrecision), {
              count: context.selectedCount ?? 0,
            })}
      </span>
      {context.isAllMatching ? (
        <button type="button" className="bmesh-select-all-banner-action" onClick={context.clear}>
          {format("bmesh.selection.clear")}
        </button>
      ) : context.canSelectAll ? (
        <button
          type="button"
          className="bmesh-select-all-banner-action"
          onClick={context.selectAll}
        >
          {context.selectAllLabel}
        </button>
      ) : (
        <span className="bmesh-select-all-banner-reason">{format("grid.selectLoadedOnly")}</span>
      )}
    </div>
  );
};

import { useGridMessages, type SelectionBannerContext } from "@bmesh/react";
import { countMessage } from "./count-message";

export interface BMeshSelectAllBannerProps {
  context: SelectionBannerContext;
}

export const BMeshSelectAllBanner = ({ context }: BMeshSelectAllBannerProps) => {
  const format = useGridMessages();
  if (!context.visible) return null;
  return (
    <div className="bmesh-select-all-banner" role="status" aria-live="polite">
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
      ) : null}
    </div>
  );
};

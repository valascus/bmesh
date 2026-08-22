import type { SelectionBannerContext } from "@bmesh/react";

export interface BMeshSelectAllBannerProps {
  context: SelectionBannerContext;
}

export const BMeshSelectAllBanner = ({ context }: BMeshSelectAllBannerProps) => {
  if (!context.visible) return null;
  return (
    <div className="bmesh-select-all-banner" role="status" aria-live="polite">
      <span className="bmesh-select-all-banner-summary">
        {context.isAllMatching
          ? "All matching rows selected"
          : `${context.selectedCount ?? 0} selected`}
      </span>
      {context.isAllMatching ? (
        <button type="button" className="bmesh-select-all-banner-action" onClick={context.clear}>
          Clear selection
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

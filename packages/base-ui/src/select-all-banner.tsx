import type { SelectionBannerContext } from "@hbfs-grid/react";

export interface HBFSGridSelectAllBannerProps {
  context: SelectionBannerContext;
}

export const HBFSGridSelectAllBanner = ({ context }: HBFSGridSelectAllBannerProps) => {
  if (!context.visible) return null;
  return (
    <div className="hbfs-grid-select-all-banner" role="status" aria-live="polite">
      <span className="hbfs-grid-select-all-banner-summary">
        {context.isAllMatching
          ? "All matching rows selected"
          : `${context.selectedCount ?? 0} selected`}
      </span>
      {context.isAllMatching ? (
        <button
          type="button"
          className="hbfs-grid-select-all-banner-action"
          onClick={context.clear}
        >
          Clear selection
        </button>
      ) : context.canSelectAll ? (
        <button
          type="button"
          className="hbfs-grid-select-all-banner-action"
          onClick={context.selectAll}
        >
          {context.selectAllLabel}
        </button>
      ) : null}
    </div>
  );
};

import type { ReactNode } from "react";

export interface PinnedColumnPaneProps {
  side: "start" | "end";
  children: ReactNode;
}

export const PinnedColumnPane = ({ side, children }: PinnedColumnPaneProps) => (
  <div className={`hbfs-grid-pane hbfs-grid-pane-${side}`} data-pinned-pane={side}>
    {children}
  </div>
);

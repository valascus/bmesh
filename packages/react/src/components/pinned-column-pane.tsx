import type { ReactNode } from "react";

export interface PinnedColumnPaneProps {
  side: "start" | "end";
  /** Of the row, for a data row: see .bmesh-row-placed in styles.css. */
  height?: number;
  children: ReactNode;
}

export const PinnedColumnPane = ({ side, height, children }: PinnedColumnPaneProps) => (
  <div className={`bmesh-pane bmesh-pane-${side}`} data-pinned-pane={side} style={{ height }}>
    {children}
  </div>
);

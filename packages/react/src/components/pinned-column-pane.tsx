import type { CSSProperties, ReactNode } from "react";

export interface PinnedColumnPaneProps {
  side: "start" | "end";
  /** At most the height of the row's place, for a data row: see .bmesh-row-positioner in styles.css. */
  style?: CSSProperties;
  children: ReactNode;
}

export const PinnedColumnPane = ({ side, style, children }: PinnedColumnPaneProps) => (
  <div className={`bmesh-pane bmesh-pane-${side}`} data-pinned-pane={side} style={style}>
    {children}
  </div>
);

import { useRef, useState } from "react";

export type Direction = "ltr" | "rtl";

/** The reading direction where an element stands: a popup is rendered elsewhere in the page. */
export const directionOf = (element: Element | null): Direction =>
  element !== null && getComputedStyle(element).direction === "rtl" ? "rtl" : "ltr";

/**
 * What the menus of a header cell share: the reading direction, and where the focus goes when one
 * closes. That is the header cell, unless an act takes the focus to another cell (`leave`).
 */
export const useHeaderMenu = () => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const hasLeft = useRef(false);
  const [direction, setDirection] = useState<Direction>("ltr");
  return {
    triggerRef,
    direction,
    onOpenChange: (open: boolean): void => {
      if (!open) return;
      hasLeft.current = false;
      setDirection(directionOf(triggerRef.current));
    },
    /** The act looks after the focus itself. Returns the grid, before the act takes the menu away. */
    leave: (): Element | null => {
      hasLeft.current = true;
      return triggerRef.current?.closest(".bmesh-root") ?? null;
    },
    finalFocus: (): HTMLElement | false =>
      (!hasLeft.current && triggerRef.current?.closest<HTMLElement>('[role="columnheader"]')) ||
      false,
  };
};

export type Direction = "ltr" | "rtl";

/** The reading direction where an element stands: a popup is rendered elsewhere in the page. */
export const directionOf = (element: Element | null): Direction =>
  element !== null && getComputedStyle(element).direction === "rtl" ? "rtl" : "ltr";

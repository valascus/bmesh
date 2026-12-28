import { activeElementOf } from "@bmesh/core/internal";
/**
 * Shows the message of a cell or a field below its box, or above it where there is no room; without a box
 * or a text it goes. In the top layer, where nothing clips it; browsers without it get a fixed element.
 */
export const placeTip = (tip: HTMLElement, box: DOMRect | undefined, text = ""): void => {
  const content = tip.firstElementChild!;
  if (content.textContent !== text) content.textContent = text;
  const isVisible = box !== undefined && text !== "";
  tip.toggleAttribute("data-visible", isVisible);
  const isLayer = tip.hasAttribute("popover") && typeof tip.showPopover === "function";
  if (!isVisible) {
    if (isLayer && tip.matches(":popover-open")) tip.hidePopover();
    return;
  }
  if (isLayer && !tip.matches(":popover-open")) tip.showPopover();
  const { innerWidth, innerHeight } = tip.ownerDocument.defaultView!;
  const { width, height } = tip.getBoundingClientRect();
  const isBelow = box.bottom + 2 + height <= innerHeight;
  tip.style.top = `${isBelow ? box.bottom + 2 : Math.max(0, box.top - 2 - height)}px`;
  tip.style.left = `${Math.max(0, Math.min(box.left, innerWidth - width))}px`;
};

export interface Notice {
  /** Below the field with the focus, and below its error; else at the grid. Until the user goes on. */
  show(text: string): void;
  dispose(): void;
}

/**
 * What a paste left out, for those who see the page; a live region says it to the others. It is not the message
 * of a field, which comes and goes with the focus. `tip`: that message.
 */
export const createNotice = (grid: HTMLElement, tip: HTMLElement): Notice => {
  const { ownerDocument: doc } = grid;
  const view = doc.defaultView!;
  const element = tip.cloneNode(true) as HTMLElement;
  element.classList.add("bmesh-edit-paste");
  const listening = new AbortController();
  const hide = (event?: Event): void => {
    // Who types on may still read it.
    if (event?.type === "keydown" && !/^(Tab|Enter|Escape)$/.test((event as KeyboardEvent).key))
      return;
    placeTip(element, undefined);
    element.remove();
  };
  for (const type of ["keydown", "pointerdown"]) {
    doc.addEventListener(type, hide, { capture: true, signal: listening.signal });
  }
  return {
    show(text) {
      tip.after(element);
      // Once the fields are drawn, and with them the error of the one with the focus.
      view.requestAnimationFrame(() => {
        const active = activeElementOf(grid);
        const isField = active !== null && grid.contains(active);
        const at = tip.hasAttribute("data-visible") ? tip : isField ? active : grid;
        if (element.isConnected) placeTip(element, at.getBoundingClientRect(), text);
      });
    },
    dispose() {
      listening.abort();
      hide();
    },
  };
};

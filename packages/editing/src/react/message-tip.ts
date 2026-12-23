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

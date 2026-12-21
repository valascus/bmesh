/**
 * happy-dom has no layout: every element reports a 0×0 client box, and a grid mounted at zero size
 * defers `initial` (`deferUntilSized`, E-5). Tests that need a running grid give the Body viewport
 * a size with this helper; `restore()` puts the prototype back.
 */
export interface ViewportStub {
  size: { height: number; width: number };
  restore(): void;
}

export const stubViewportSize = (height = 640, width = 900): ViewportStub => {
  const size = { height, width };
  const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  const widthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const isViewport = (el: Element): boolean => el.classList?.contains("bmesh-viewport") ?? false;
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? size.height : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return isViewport(this) ? size.width : 0;
    },
  });
  return {
    size,
    restore() {
      if (heightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "clientHeight", heightDescriptor);
      }
      if (widthDescriptor) {
        Object.defineProperty(HTMLElement.prototype, "clientWidth", widthDescriptor);
      }
    },
  };
};

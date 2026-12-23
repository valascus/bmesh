const CONTROLS = "a[href],button,input,select,textarea";

const isUsable = (element: HTMLElement): boolean =>
  element.isConnected && !element.matches(":disabled");

/**
 * A ref for a bar or a dialog. When the focused control goes away or is disabled, by its own act or by
 * another one, the browser drops the focus to the page. It goes to the next control instead, else to
 * the one before. It watches the DOM, because the grid publishes most acts a moment later.
 */
export const keepFocus = (root: HTMLElement | null): (() => void) | undefined => {
  if (root === null) return undefined;
  const { ownerDocument: document } = root;
  let controls: HTMLElement[] = [];
  /** The control with the focus, or the one that lost it by going away. */
  let focused: HTMLElement | undefined;
  /** Where the focus went a moment ago: a focus trap can still take it back to its dialog. */
  let restored: HTMLElement | undefined;
  const read = (): void => {
    controls = [...root.querySelectorAll<HTMLElement>(CONTROLS)];
  };
  /** Returns whether a focused control was gone, and with it the focus moved on. */
  const recover = (isLost: boolean): boolean => {
    if (focused === undefined || isUsable(focused)) return false;
    const at = controls.indexOf(focused);
    const next =
      controls.slice(at + 1).find(isUsable) ?? controls.slice(0, at).reverse().find(isUsable);
    focused = undefined;
    if (!isLost || next === undefined) return false;
    restored = next;
    setTimeout(() => {
      restored = undefined;
    }, 100);
    next.focus();
    return true;
  };
  const onFocusIn = ({ target }: FocusEvent): void => {
    // Right after the control went, before the observer hears of it, only a focus trap does this: it
    // takes the first control of its dialog.
    if (recover(true)) return;
    // It can also come a moment later, on a busy computer: it takes the dialog or its first control.
    if (restored && restored !== target && isUsable(restored)) {
      if (target === root || target === root.querySelector(CONTROLS)) {
        restored.focus();
        return;
      }
    }
    if (target instanceof HTMLElement && target.matches(CONTROLS)) focused = target;
  };
  const onFocusOut = ({ relatedTarget }: FocusEvent): void => {
    if (relatedTarget !== null) return;
    const left = focused;
    // The user clicked beside it, unless it is gone by then.
    setTimeout(() => {
      if (focused === left && left && isUsable(left) && document.activeElement !== left) {
        focused = undefined;
      }
    }, 0);
  };
  const observer = new MutationObserver(() => {
    const { activeElement, body } = document;
    recover(activeElement === null || [body, root, focused].includes(activeElement as HTMLElement));
    read();
  });
  read();
  root.addEventListener("focusin", onFocusIn);
  root.addEventListener("focusout", onFocusOut);
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["disabled"],
    childList: true,
    subtree: true,
  });
  return () => {
    observer.disconnect();
    root.removeEventListener("focusin", onFocusIn);
    root.removeEventListener("focusout", onFocusOut);
  };
};

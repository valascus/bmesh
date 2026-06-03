import type { CellStyleObject } from "@hbfs-grid/core";

export interface ComposerInput {
  classes: readonly string[];
  style: CellStyleObject | undefined;
}

export interface StyleComposer {
  /** Write the union of composed classes + inline style props to the public box. */
  apply(input: ComposerInput): void;
  /** Set the flash data-attribute and auto-clear after `durationMs`. Phase 13 supplies the value
   *  (`"up"`/`"down"` for numeric net change, `"neutral"` for a non-numeric change; equal net values
   *  emit no flash — Phase 13 simply does not call `flash`). Themes style all three. */
  flash(direction: "up" | "down" | "neutral", durationMs: number): void;
  /** Cancel any pending flash timer and drop the flash attribute, leaving classes/style intact.
   *  Used when an index-keyed pooled node recycles to a new rowId mid-flash (T0.4). */
  clearFlash(): void;
  /** Clear every class/style/flash this composer owns. Call before a pool node is reused. */
  recycle(): void;
}

const FLASH_ATTR = "data-hbfs-grid-cell-flash";

export const createStyleComposer = (element: HTMLElement): StyleComposer => {
  let ownedClasses = new Set<string>();
  let ownedStyleKeys = new Set<string>();
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  const clearFlash = (): void => {
    if (flashTimer !== undefined) {
      clearTimeout(flashTimer);
      flashTimer = undefined;
    }
    element.removeAttribute(FLASH_ATTR);
  };

  return {
    apply({ classes, style }) {
      const next = new Set(classes);
      for (const className of ownedClasses) {
        if (!next.has(className)) element.classList.remove(className);
      }
      for (const className of next) element.classList.add(className);
      ownedClasses = next;

      const nextKeys = new Set<string>();
      if (style) {
        for (const [key, value] of Object.entries(style)) {
          element.style.setProperty(toCssProp(key), String(value));
          nextKeys.add(key);
        }
      }
      for (const key of ownedStyleKeys) {
        if (!nextKeys.has(key)) element.style.removeProperty(toCssProp(key));
      }
      ownedStyleKeys = nextKeys;
    },
    flash(direction, durationMs) {
      if (flashTimer !== undefined) clearTimeout(flashTimer);
      element.setAttribute(FLASH_ATTR, direction);
      flashTimer = setTimeout(() => {
        flashTimer = undefined;
        element.removeAttribute(FLASH_ATTR);
      }, durationMs);
    },
    clearFlash,
    recycle() {
      clearFlash();
      for (const className of ownedClasses) element.classList.remove(className);
      ownedClasses = new Set();
      for (const key of ownedStyleKeys) element.style.removeProperty(toCssProp(key));
      ownedStyleKeys = new Set();
    },
  };
};

// camelCase JS style key -> CSS property; passes through `--custom-props` untouched.
const toCssProp = (key: string): string =>
  key.startsWith("--") ? key : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

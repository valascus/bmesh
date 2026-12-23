import type { CellStyleObject } from "@bmesh/core";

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

const FLASH_ATTR = "data-bmesh-cell-flash";

/**
 * The flashes that one task starts end together, on one timer: a stream of patches would otherwise set
 * and clear one per cell. Without flashes left the timer goes too.
 */
interface FlashBatch {
  readonly durationMs: number;
  readonly ends: Set<() => void>;
  readonly timer: ReturnType<typeof setTimeout>;
}
let openBatch: FlashBatch | undefined;
const batchFor = (durationMs: number): FlashBatch => {
  if (openBatch?.durationMs === durationMs) return openBatch;
  const ends = new Set<() => void>();
  const timer = setTimeout(() => {
    for (const end of ends) end();
  }, durationMs);
  const batch = { durationMs, ends, timer };
  openBatch = batch;
  queueMicrotask(() => {
    if (openBatch === batch) openBatch = undefined;
  });
  return batch;
};

export const createStyleComposer = (element: HTMLElement): StyleComposer => {
  let ownedClasses = new Set<string>();
  let ownedStyleKeys = new Set<string>();
  let batch: FlashBatch | undefined;

  const leaveBatch = (): void => {
    if (batch === undefined) return;
    batch.ends.delete(clearFlash);
    if (batch.ends.size === 0) {
      clearTimeout(batch.timer);
      if (openBatch === batch) openBatch = undefined;
    }
    batch = undefined;
  };
  const clearFlash = (): void => {
    leaveBatch();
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
      leaveBatch();
      element.setAttribute(FLASH_ATTR, direction);
      batch = batchFor(durationMs);
      batch.ends.add(clearFlash);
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

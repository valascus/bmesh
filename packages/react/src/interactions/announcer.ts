import { systemAnnouncerClock, type AnnouncerClock } from "./live-announcements";

/** How long an announcement stays in the live region before it is cleared. */
export const LIVE_REGION_CLEAR_MS = 1_000;

export interface SayOptions {
  /** Keep the text until the next announcement (no auto-clear). Used for "Loading rows". */
  readonly sticky?: boolean;
  /**
   * Write on the next timer turn instead of now, so a freshly mounted region is in the
   * accessibility tree before its text changes (screen readers ignore text present at insertion).
   */
  readonly defer?: boolean;
}

/**
 * The grid's polite live region, written imperatively (DV-00-8): an announcement sets
 * `textContent` on the attached element and never commits React state, so announcer timers
 * cannot add commits to a measurement. Every timer goes through the injected clock.
 */
export interface LiveRegion {
  /** Ref callback for the `role="status"` element. The element must have no React children. */
  readonly attach: (element: HTMLElement | null) => void;
  readonly say: (message: string, options?: SayOptions) => void;
  /** The text currently in the region ("" when cleared or detached). */
  readonly current: () => string;
  /** Cancels pending writes and clears; safe to call more than once. */
  readonly dispose: () => void;
}

export const createLiveRegion = (clock: AnnouncerClock = systemAnnouncerClock): LiveRegion => {
  let element: HTMLElement | null = null;
  let text = "";
  let cancelClear: (() => void) | undefined;
  let cancelDeferred: (() => void) | undefined;

  const write = (next: string): void => {
    text = next;
    if (element !== null && element.textContent !== next) element.textContent = next;
  };
  const stopClear = (): void => {
    cancelClear?.();
    cancelClear = undefined;
  };
  const stopDeferred = (): void => {
    cancelDeferred?.();
    cancelDeferred = undefined;
  };

  const apply = (message: string, sticky: boolean): void => {
    stopClear();
    write(message);
    if (message === "" || sticky) return;
    cancelClear = clock.scheduleAfter(LIVE_REGION_CLEAR_MS, () => {
      cancelClear = undefined;
      write("");
    });
  };

  return {
    attach(next) {
      element = next;
      if (element !== null && element.textContent !== text) element.textContent = text;
    },
    say(message, options) {
      stopDeferred();
      const sticky = options?.sticky === true;
      if (options?.defer === true) {
        cancelDeferred = clock.scheduleAfter(0, () => {
          cancelDeferred = undefined;
          apply(message, sticky);
        });
        return;
      }
      apply(message, sticky);
    },
    current: () => text,
    dispose() {
      stopDeferred();
      stopClear();
      write("");
    },
  };
};

import { frameClock } from "./delegated-events";
import { systemAnnouncerClock, type AnnouncerClock } from "./live-announcements";

/**
 * Timers that end in the next frame. What an announcer does then is write text, and in a frame the
 * layout comes right after it. Written between two frames, the text would leave its layout to the next
 * scroll event, which reads the offset (PF-SCROLL: no forced layout). A hidden page has no frames, and
 * does not scroll either: there the timer is enough.
 */
export const frameAnnouncerClock: AnnouncerClock = {
  scheduleAfter(delayMs, task) {
    let cancel = systemAnnouncerClock.scheduleAfter(delayMs, () => {
      if (document.hidden) return task();
      const frame = frameClock.request(task);
      cancel = () => frameClock.cancel(frame);
    });
    return () => cancel();
  },
};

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
 * One region per document (D-35, R-APP-35, E-134): every grid's region registers with its
 * document's hub on attach, and the first attached region speaks for all of them. Split mode's two
 * grids (and any other grid on the page) therefore announce through ONE element, and the same text
 * said by two grids in one burst is announced once. The other regions stay empty. When the speaker
 * detaches, the next attached region takes over.
 */
interface Hub {
  readonly regions: InternalRegion[];
}
interface InternalRegion extends LiveRegion {
  readonly receive: (message: string, options?: SayOptions) => void;
}
const hubs = new WeakMap<object, Hub>();
const hubOf = (element: HTMLElement): Hub | undefined => {
  const doc = (element as { ownerDocument?: Document | null }).ownerDocument;
  if (doc === null || doc === undefined) return undefined;
  let hub = hubs.get(doc);
  if (hub === undefined) {
    hub = { regions: [] };
    hubs.set(doc, hub);
  }
  return hub;
};

/** Regions currently sharing a hub with `region` (tests and diagnostics). */
export const sharedRegionCount = (element: HTMLElement): number =>
  hubOf(element)?.regions.length ?? 0;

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

export const createLiveRegion = (clock: AnnouncerClock = frameAnnouncerClock): LiveRegion => {
  let element: HTMLElement | null = null;
  let hub: Hub | undefined;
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

  const leave = (): void => {
    if (hub === undefined) return;
    const index = hub.regions.indexOf(self);
    if (index >= 0) hub.regions.splice(index, 1);
    hub = undefined;
  };

  const receive = (message: string, options?: SayOptions): void => {
    // Same text already showing (another grid said it in this burst): announce once.
    if (message !== "" && message === text && options?.sticky !== true) return;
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
  };

  const self: InternalRegion = {
    attach(next) {
      leave();
      element = next;
      if (element !== null) {
        hub = hubOf(element);
        hub?.regions.push(self);
      }
      if (element !== null && element.textContent !== text) element.textContent = text;
    },
    say(message, options) {
      const speaker = hub?.regions[0];
      if (speaker !== undefined && speaker !== self) {
        speaker.receive(message, options);
        return;
      }
      receive(message, options);
    },
    receive,
    current: () => text,
    dispose() {
      leave();
      stopDeferred();
      stopClear();
      write("");
    },
  };
  return self;
};

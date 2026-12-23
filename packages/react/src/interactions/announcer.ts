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

/**
 * One region per document (D-35, R-APP-35, E-134): every grid's region registers with its
 * document's hub on attach, and the first attached region speaks for all of them. Split mode's two
 * grids (and any other grid on the page) therefore announce through ONE element, and the same text
 * said by two grids in one burst is announced once. The other regions stay empty. When the speaker
 * detaches, the next attached region takes over.
 */
interface InternalRegion extends LiveRegion {
  readonly receive: (message: string) => void;
}
const hubs = new WeakMap<Document, InternalRegion[]>();

/**
 * The grid's polite live region, written imperatively (DV-00-8): an announcement sets
 * `textContent` on the attached element and never commits React state, so announcer timers
 * cannot add commits to a measurement. Every timer goes through the injected clock.
 */
export interface LiveRegion {
  /** Ref callback for the `role="status"` element. The element must have no React children. */
  readonly attach: (element: HTMLElement | null) => void;
  readonly say: (message: string) => void;
  /** Cancels pending writes and clears; safe to call more than once. */
  readonly dispose: () => void;
}

export const createLiveRegion = (clock: AnnouncerClock = frameAnnouncerClock): LiveRegion => {
  let element: HTMLElement | null = null;
  /** The regions of the document, this one among them while it is attached. */
  let hub: InternalRegion[] | undefined;
  let text = "";
  let cancelClear: (() => void) | undefined;

  const write = (next: string): void => {
    text = next;
    if (element !== null && element.textContent !== next) element.textContent = next;
  };
  const stopClear = (): void => {
    cancelClear?.();
    cancelClear = undefined;
  };
  const leave = (): void => {
    hub?.splice(hub.indexOf(self), 1);
    hub = undefined;
  };

  const self: InternalRegion = {
    attach(next) {
      leave();
      element = next;
      if (element === null) return;
      const { ownerDocument } = element;
      hub = hubs.get(ownerDocument);
      if (!hub) hubs.set(ownerDocument, (hub = []));
      hub.push(self);
      write(text);
    },
    say: (message) => (hub?.[0] ?? self).receive(message),
    receive(message) {
      // Same text already showing (another grid said it in this burst): announce once.
      if (message !== "" && message === text) return;
      stopClear();
      write(message);
      if (message === "") return;
      cancelClear = clock.scheduleAfter(LIVE_REGION_CLEAR_MS, () => {
        cancelClear = undefined;
        write("");
      });
    },
    dispose() {
      leave();
      stopClear();
      write("");
    },
  };
  return self;
};

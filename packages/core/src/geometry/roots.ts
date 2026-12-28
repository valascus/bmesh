/**
 * What a page answers wrongly for a grid in a shadow root. `document.activeElement` is the host there, `document` finds
 * nothing inside by id or by place, an event it hears seems to come from the host, and a focus that moves within the
 * root is not heard outside of it at all.
 */

type Root = Document | ShadowRoot;

/** The shadow root around `node`, those around that one, and the document: from the inside out. */
export const rootsOf = (node: Node): readonly [Root, ...Root[]] => {
  const root = node.getRootNode() as ShadowRoot;
  // An element that is in no document yet has a root of its own.
  return root.host ? [root, ...rootsOf(root.host)] : [node.ownerDocument ?? (node as Document)];
};

/** The element with the focus, as the tree of `node` has it. The body when nothing has it, or the last one is gone. */
export const activeElementOf = (node: Node): Element | null =>
  rootsOf(node).find(({ activeElement }) => activeElement)?.activeElement ?? null;

/** The nearest `dir` around `element`, also outside of its shadow root, is right to left. */
export const isRtlAt = (element: Element | null | undefined): boolean => {
  if (!element) return false;
  const nearest = element.closest("[dir]");
  return nearest
    ? nearest.getAttribute("dir") === "rtl"
    : isRtlAt((element.getRootNode() as ShadowRoot).host);
};

/**
 * Listens in each root around `node`, in the capture phase. An event is heard once, in the innermost one it is in.
 * One from inside seems to come from the host further out; one that is of the host itself, as a press on its padding,
 * is told from that by the host: it hears it last, and nobody has heard it yet.
 */
export const listenAround = (
  node: Node,
  type: string,
  listener: (event: Event) => void,
  signal: AbortSignal,
): void => {
  let heard: Event | undefined;
  const hear = (event: Event): void => {
    if (heard === event) return;
    heard = event;
    listener(event);
  };
  let host: Element | undefined;
  for (const root of rootsOf(node)) {
    const inner = host;
    root.addEventListener(type, (event) => void (event.target !== inner && hear(event)), {
      capture: true,
      signal,
    });
    inner?.addEventListener(type, hear, { signal });
    host = (root as ShadowRoot).host;
  }
};

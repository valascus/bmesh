/**
 * Deterministic React render counter for the perf gates (PF-COMMITS / PF-CELLS / INV-9).
 *
 * Installs a minimal React DevTools global hook BEFORE react-dom loads (import this module first).
 * On every commit it walks only the parts of the fiber tree that React actually re-rendered — the
 * same trick DevTools uses: a fiber whose `child` pointer is shared with its alternate bailed out
 * with its whole subtree, so the walk skips it. A function/memo component fiber "rendered" in this
 * commit when it mounted (no alternate) or carries the PerformedWork flag (flags are reset when a
 * fiber is cloned, so the flag is accurate for every fiber the walk visits).
 *
 * Counts are by component name, so `renders.Cell` is the number of Cell function calls committed.
 */

const PERFORMED_WORK = 0b1;
const FUNCTION_COMPONENT = 0;
const CLASS_COMPONENT = 1;
const FORWARD_REF = 11;
const MEMO_COMPONENT = 14;
const SIMPLE_MEMO_COMPONENT = 15;

interface Fiber {
  tag: number;
  type: unknown;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
}

interface FiberRoot {
  current: Fiber;
}

export interface RenderTally {
  commits: number;
  renders: Record<string, number>;
  mounts: Record<string, number>;
}

let tally: RenderTally = { commits: 0, renders: {}, mounts: {} };

const nameOf = (type: unknown): string | undefined => {
  if (typeof type === "function") {
    const fn = type as { displayName?: string; name?: string };
    return fn.displayName ?? fn.name;
  }
  if (type && typeof type === "object") {
    const wrapped = type as { displayName?: string; type?: unknown; render?: unknown };
    if (wrapped.displayName) return wrapped.displayName;
    if (wrapped.type !== undefined) return nameOf(wrapped.type);
    if (wrapped.render !== undefined) return nameOf(wrapped.render);
  }
  return undefined;
};

const isComponent = (tag: number): boolean =>
  tag === FUNCTION_COMPONENT ||
  tag === CLASS_COMPONENT ||
  tag === FORWARD_REF ||
  tag === MEMO_COMPONENT ||
  tag === SIMPLE_MEMO_COMPONENT;

const visit = (fiber: Fiber | null): void => {
  let node = fiber;
  while (node) {
    const mounted = node.alternate === null;
    if (isComponent(node.tag)) {
      const rendered = mounted || (node.flags & PERFORMED_WORK) === PERFORMED_WORK;
      if (rendered) {
        const name = nameOf(node.type) ?? "Anonymous";
        tally.renders[name] = (tally.renders[name] ?? 0) + 1;
        if (mounted) tally.mounts[name] = (tally.mounts[name] ?? 0) + 1;
      }
    }
    const subtreeBailedOut = !mounted && node.alternate!.child === node.child;
    if (!subtreeBailedOut) visit(node.child);
    node = node.sibling;
  }
};

const hook = {
  supportsFiber: true,
  isDisabled: false,
  renderers: new Map(),
  inject: () => 1,
  checkDCE: () => {},
  onScheduleFiberRoot: () => {},
  onCommitFiberUnmount: () => {},
  onPostCommitFiberRoot: () => {},
  onCommitFiberRoot: (_rendererId: number, root: FiberRoot) => {
    tally.commits += 1;
    const current = root.current;
    // The HostRoot itself: walk from its child, honouring bail-outs.
    const subtreeBailedOut =
      current.alternate !== null && current.alternate.child === current.child;
    if (!subtreeBailedOut) visit(current.child);
  },
};

(globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;

export const resetTally = (): void => {
  tally = { commits: 0, renders: {}, mounts: {} };
};

export const readTally = (): RenderTally => ({
  commits: tally.commits,
  renders: { ...tally.renders },
  mounts: { ...tally.mounts },
});

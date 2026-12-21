/**
 * ADR-0027 exemption: the Body viewport (`.bmesh-viewport`, the virtualised scroller) is exempt
 * from axe `scrollable-region-focusable` ONLY. The rule is a proxy for WCAG 2.1.1 (keyboard
 * access to scrolled content); the Grid meets 2.1.1 through roving focus (APG grid pattern), and
 * `keyboard.spec.ts` (T-KB-02, T-KB-04, the scrolled-out tab-stop test) replaces the proxy.
 *
 * The exemption is per node: any other node that trips the rule, or a viewport that is not an
 * explicit `tabindex="-1"` scroller, still fails.
 */
import type AxeBuilder from "@axe-core/playwright";

type Result = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"][number];

export const EXEMPT_RULE = "scrollable-region-focusable";
const BODY_SCROLLER = /^<div class="bmesh-viewport" role="rowgroup" tabindex="-1"[\s>]/;

const isBodyScroller = (node: Result["nodes"][number]): boolean =>
  node.target.length === 1 &&
  String(node.target[0]).includes(".bmesh-viewport") &&
  BODY_SCROLLER.test(node.html);

/** Violations minus the ADR-0027 Body-scroller node of `scrollable-region-focusable`. */
export const exemptBodyScroller = (violations: readonly Result[]): Result[] =>
  violations.flatMap((violation) => {
    if (violation.id !== EXEMPT_RULE) return [violation];
    const nodes = violation.nodes.filter((node) => !isBodyScroller(node));
    return nodes.length === 0 ? [] : [{ ...violation, nodes }];
  });

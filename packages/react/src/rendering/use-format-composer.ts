import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  deriveRowClasses,
  deriveRowStyle,
  type BMeshMessages,
  type FormatContext,
  type GridApi,
  type RowFormatConfig,
} from "@bmesh/core";
import { createStyleComposer, type StyleComposer } from "./style-composer";

export interface UseRowFormatComposerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  locale: string | undefined;
  messages: BMeshMessages | undefined;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  rowFormat: RowFormatConfig<TRow> | undefined;
  /** The row object the box rendered with; a new identity re-derives (row replaced in place). */
  row?: unknown;
}

/**
 * Wires the imperative style composer to a public row box. The returned ref is stable, so the
 * composer is created lazily (only once the row has a format or a highlight) and recycled on
 * detach/pool-reuse — it is NOT recreated on every render. Re-derivation happens through two
 * channels:
 *   - a `subscribeRow` tick (rebound whenever `rowId` changes for pool reuse; only while a
 *     `rowFormat` is configured, since highlights do not depend on row values), and
 *   - a layout effect that reflects non-tick input changes (highlights, rowFormat, locale,
 *     pool-reuse rowId). `apply` diffs against owned classes/styles, so anything the previous
 *     derivation emitted but this one does not is cleared — no stale formatting survives.
 */
export const useRowFormatComposer = <TRow>({
  api,
  rowId,
  locale,
  messages,
  highlights,
  rowFormat,
  row,
}: UseRowFormatComposerInput<TRow>): ((element: HTMLElement | null) => void) => {
  // Runs per row: refs and effects only, so the compiler has nothing to keep and adds 0.3 KB.
  "use no memo";
  const composerRef = useRef<StyleComposer | undefined>(undefined);
  const elementRef = useRef<HTMLElement | null>(null);

  // The committed derivation inputs, read by both re-derive channels. Written by the layout effect
  // below, never in render: a tick must not derive from a render that React discarded.
  const inputs = useRef({ rowId, locale, messages, highlights, rowFormat });

  const derive = useCallback((): void => {
    const current = inputs.current;
    const highlightClasses = current.highlights.get(current.rowId);
    let composer = composerRef.current;
    if (composer === undefined) {
      // Nothing owned and nothing to apply: skip creating a composer for a plain row.
      const element = elementRef.current;
      if (element === null || (current.rowFormat === undefined && !highlightClasses)) return;
      composer = createStyleComposer(element);
      composerRef.current = composer;
    }
    const row = api.getRow(current.rowId);
    const ctx: FormatContext = {
      locale: current.locale ?? "en-US",
      messages: current.messages ?? {},
      now: () => Date.now(),
    };
    const classes = row === undefined ? [] : deriveRowClasses(current.rowFormat, row, ctx);
    if (highlightClasses) {
      for (const className of highlightClasses) {
        if (!classes.includes(className)) classes.push(className);
      }
    }
    const style = row === undefined ? undefined : deriveRowStyle(current.rowFormat, row, ctx);
    composer.apply({ classes, style });
  }, [api]);

  // Composer lifecycle is bound to the DOM node only: create on attach, recycle on detach/reuse.
  const ref = useCallback((element: HTMLElement | null): void => {
    composerRef.current?.recycle();
    composerRef.current = undefined;
    elementRef.current = element;
  }, []);

  // Rebind the tick subscription whenever the represented rowId changes (pool reuse).
  const hasRowFormat = rowFormat !== undefined;
  useEffect(() => {
    if (!hasRowFormat) return;
    return api.subscribeRow(rowId, derive);
  }, [api, derive, rowId, hasRowFormat]);

  // Reflect non-tick input changes.
  useLayoutEffect(() => {
    inputs.current = { rowId, locale, messages, highlights, rowFormat };
    derive();
  }, [derive, rowId, locale, messages, highlights, rowFormat, row]);

  return ref;
};

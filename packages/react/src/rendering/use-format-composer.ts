import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import {
  deriveRowClasses,
  deriveRowStyle,
  type HBFSGridMessages,
  type FormatContext,
  type GridApi,
  type RowFormatConfig,
} from "@hbfs-grid/core";
import { createStyleComposer, type StyleComposer } from "./style-composer";

export interface UseRowFormatComposerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  locale: string | undefined;
  messages: HBFSGridMessages | undefined;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  rowFormat: RowFormatConfig<TRow> | undefined;
}

/**
 * Wires the imperative style composer to a public row box. The returned ref is stable, so the
 * composer is created once per DOM node and recycled on detach/pool-reuse — it is NOT recreated
 * on every render. Re-derivation happens through two channels:
 *   - a `subscribeRow` tick (rebound whenever `rowId` changes for pool reuse), and
 *   - a per-commit layout effect that reflects non-tick input changes (highlights, rowFormat,
 *     locale, pool-reuse rowId). `apply` diffs against owned classes/styles, so anything the
 *     previous derivation emitted but this one does not is cleared — no stale formatting survives.
 */
export const useRowFormatComposer = <TRow>({
  api,
  rowId,
  locale,
  messages,
  highlights,
  rowFormat,
}: UseRowFormatComposerInput<TRow>): ((element: HTMLElement | null) => void) => {
  const composerRef = useRef<StyleComposer | undefined>(undefined);

  // Latest derivation inputs; both re-derive channels read these so they never go stale.
  const inputs = useRef({ rowId, locale, messages, highlights, rowFormat });
  inputs.current = { rowId, locale, messages, highlights, rowFormat };

  const derive = useCallback((): void => {
    const composer = composerRef.current;
    if (composer === undefined) return;
    const current = inputs.current;
    const row = api.getRow(current.rowId);
    const ctx: FormatContext = {
      locale: current.locale ?? "en-US",
      messages: current.messages ?? {},
      now: () => Date.now(),
    };
    const classes = row === undefined ? [] : deriveRowClasses(current.rowFormat, row, ctx);
    const highlightClasses = current.highlights.get(current.rowId);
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
    composerRef.current = element === null ? undefined : createStyleComposer(element);
  }, []);

  // Rebind the tick subscription whenever the represented rowId changes (pool reuse).
  useEffect(() => api.subscribeRow(rowId, derive), [api, derive, rowId]);

  // Reflect non-tick input changes after every commit.
  useLayoutEffect(() => {
    derive();
  });

  return ref;
};

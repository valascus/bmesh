import { useCallback, useContext, useSyncExternalStore } from "react";
import { formatGridMessage, formatMessage } from "@bmesh/core";
import type {
  BMeshMessageKey,
  BMeshMessages,
  GridApi,
  GridMessageKey,
  MessageParams,
} from "@bmesh/core";
import { BMeshContext } from "../hooks/use-grid-api-context";

export type FormatGridMessage = (
  key: BMeshMessageKey,
  params?: MessageParams,
  count?: number,
) => string;

const noopSubscribe = (): (() => void) => () => undefined;

const useFormatter = <TRow, K extends string>(
  formatIn: (
    messages: BMeshMessages | undefined,
    key: K,
    locale: string,
    params?: MessageParams,
    count?: number,
  ) => string,
  apiOverride: GridApi<TRow> | undefined,
) => {
  const contextApi = useContext(BMeshContext)?.api as GridApi<TRow> | undefined;
  const api = apiOverride ?? contextApi;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof api?.subscribe !== "function") return noopSubscribe();
      // Every header cell listens, and most publications (a focus move) change neither: React's own
      // check of a store costs more. The values are kept, not the snapshot: `setLocale` writes into it.
      let { messages: seen, locale: seenLocale } = api.getSnapshot();
      return api.subscribe(() => {
        const next = api.getSnapshot();
        if (next.messages === seen && next.locale === seenLocale) return;
        ({ messages: seen, locale: seenLocale } = next);
        onChange();
      });
    },
    [api],
  );
  const messages = useSyncExternalStore<BMeshMessages | undefined>(
    subscribe,
    () => api?.getSnapshot?.().messages,
    () => undefined,
  );
  const locale = useSyncExternalStore<string>(
    subscribe,
    () => api?.getSnapshot?.().locale ?? "en-US",
    () => "en-US",
  );
  return useCallback(
    (key: K, params?: MessageParams, count?: number) =>
      formatIn(messages, key, locale, params, count),
    [formatIn, messages, locale],
  );
};

/** The formatter of the grid's own components: it bundles only the messages that they use. */
export const useOwnMessages = <TRow = unknown>(
  apiOverride?: GridApi<TRow>,
): ((key: GridMessageKey, params?: MessageParams, count?: number) => string) =>
  useFormatter(formatGridMessage, apiOverride);

/**
 * Catalog formatter bound to the grid's current `messages` and `locale` (R-NFR-04). Re-renders when
 * `setMessages`/`setLocale` change either. Outside a `<BMesh>` subtree (and without an `api`) it
 * resolves against the English defaults.
 */
export const useGridMessages = <TRow = unknown>(apiOverride?: GridApi<TRow>): FormatGridMessage =>
  useFormatter(formatMessage, apiOverride);

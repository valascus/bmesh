import { useCallback, useContext, useSyncExternalStore } from "react";
import { formatMessage } from "@bmesh/core";
import type { BMeshMessageKey, BMeshMessages, GridApi, MessageParams } from "@bmesh/core";
import { BMeshContext } from "../hooks/use-grid-api-context";

export type FormatGridMessage = (
  key: BMeshMessageKey,
  params?: MessageParams,
  count?: number,
) => string;

const noopSubscribe = (): (() => void) => () => undefined;

/**
 * Catalog formatter bound to the grid's current `messages` and `locale` (R-NFR-04). Re-renders when
 * `setMessages`/`setLocale` change either. Outside a `<BMesh>` subtree (and without an `api`) it
 * resolves against the English defaults.
 */
export const useGridMessages = <TRow = unknown>(apiOverride?: GridApi<TRow>): FormatGridMessage => {
  const contextApi = useContext(BMeshContext)?.api as GridApi<TRow> | undefined;
  const api = apiOverride ?? contextApi;
  const subscribe = useCallback(
    (onChange: () => void) =>
      typeof api?.subscribe === "function" ? api.subscribe(onChange) : noopSubscribe(),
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
  return useCallback<FormatGridMessage>(
    (key, params, count) => formatMessage(messages, key, locale, params, count),
    [messages, locale],
  );
};

import { useCallback, useContext, useSyncExternalStore } from "react";
import { formatMessage } from "@bmesh/core";
import { formatGridMessage, formatShellMessage } from "@bmesh/core/internal";
import type { BMeshMessageKey, BMeshMessages, GridApi, MessageParams } from "@bmesh/core";
import type { GridMessageKey, ShellMessageKey } from "@bmesh/core/internal";
import { BMeshContext } from "../hooks/use-grid-api-context";
import { gridSourceOf } from "../store/grid-source";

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
  // Every header cell and every actions cell listens: not to what a scroll or a focus move publishes.
  const subscribe =
    typeof api?.subscribe === "function" ? gridSourceOf(api).subscribeWords : noopSubscribe;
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

/** @internal The same for its menus, filters and toolbars: without the messages of the editors. */
export const useShellMessages = <TRow = unknown>(
  apiOverride?: GridApi<TRow>,
): ((key: ShellMessageKey, params?: MessageParams, count?: number) => string) =>
  useFormatter(formatShellMessage, apiOverride);

/**
 * Catalog formatter bound to the grid's current `messages` and `locale` (R-NFR-04). Re-renders when
 * `setMessages`/`setLocale` change either. Outside a `<BMesh>` subtree (and without an `api`) it
 * resolves against the English defaults.
 */
export const useGridMessages = <TRow = unknown>(apiOverride?: GridApi<TRow>): FormatGridMessage =>
  useFormatter(formatMessage, apiOverride);

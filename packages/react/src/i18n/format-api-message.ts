import { formatGridMessage } from "@bmesh/core";
import type { GridMessageKey, BMeshMessages, MessageParams } from "@bmesh/core";

interface ApiWithSnapshot {
  readonly getSnapshot?: () => { readonly messages?: BMeshMessages; readonly locale?: string };
}

/**
 * Format a catalog message against the api's current messages and locale, for non-React call sites
 * (warning events). Tolerates a partial `api` (tests, mocks) by falling back to the English defaults.
 */
export const formatApiMessage = (
  api: ApiWithSnapshot | undefined,
  key: GridMessageKey,
  params?: MessageParams,
): string => {
  const snapshot = api?.getSnapshot?.();
  return formatGridMessage(snapshot?.messages, key, snapshot?.locale ?? "en-US", params);
};

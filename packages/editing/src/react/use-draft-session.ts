import { useLayoutEffect, useMemo, useRef } from "react";
import {
  createDraftSession,
  type CreateDraftSessionOptions,
  type DraftSession,
} from "../draft/draft-session";

export type UseDraftSessionOptions<TRow> = CreateDraftSessionOptions<TRow>;

/**
 * One draft session for the grid's lifetime. The options may change on every render: the session reads the
 * newest ones, and only another `api` or `source` makes a new session. Make the `source` once, outside of
 * the component of the grid or in its state: it has what the user typed.
 */
export const useDraftSession = <TRow>(
  options: UseDraftSessionOptions<TRow>,
): DraftSession<TRow> => {
  const { api, source } = options;
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  return useMemo(
    () =>
      createDraftSession<TRow>({
        api,
        source,
        onCreate: (request) => latest.current.onCreate(request),
        confirmDiscard: (draftIds) => latest.current.confirmDiscard?.(draftIds) ?? true,
        get editors() {
          return latest.current.editors!;
        },
        get createTimeout() {
          return latest.current.createTimeout!;
        },
      }),
    [api, source],
  );
};

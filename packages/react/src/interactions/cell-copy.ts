import {
  COPIED_TYPE,
  copyMessages,
  gridError,
  readCells,
  type ApiExtension,
  type CopyCellsOptions,
  type CopyCellsResult,
  type GridApi,
  type ReadCellsResult,
} from "@bmesh/core";
import { formatGridMessage, type GridMessageKey } from "@bmesh/core/internal";

import { edgeScroll } from "./edge-scroll";
import { internalOf } from "../internal-api";

export interface CellCopyOptions {
  /** The most rows of one copy. Default 5,000. */
  readonly limit?: number;
  /** After each copy, whatever came of it: for a toast. */
  readonly onCopy?: (result: CopyCellsResult) => void;
}

/**
 * Fills the clipboard by a `copy` event, the only way to put a mark next to the text that a paste event can
 * read. False when the browser does not take it: not within a key press or a click, for one.
 */
const writeMarked = (text: string): boolean => {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  let isTaken = false;
  const onCopy = (event: ClipboardEvent): void => {
    event.preventDefault();
    event.stopImmediatePropagation(); // the grid would copy again
    event.clipboardData?.setData("text/plain", text);
    event.clipboardData?.setData(COPIED_TYPE, "1");
    isTaken = !!event.clipboardData;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    return document.execCommand("copy") && isTaken;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
};

/** Fills the clipboard. False: the browser has none for this page, or refused. */
const write = async (text: string | Promise<string>): Promise<boolean> => {
  if (typeof navigator === "undefined") return false;
  const { clipboard } = navigator;
  if (typeof text !== "string" && typeof ClipboardItem === "function" && clipboard?.write) {
    try {
      // The clipboard has to be asked within the key press; the text may come later.
      const blob = text.then((ready) => new Blob([ready], { type: "text/plain" }));
      await clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      writeMarked(await text);
      return true;
    } catch {
      // No text came of it, or a browser that takes no promise: tried again with the text.
    }
  }
  try {
    // Within the key press when the text is there: a browser may refuse it later.
    const ready = typeof text === "string" ? text : await text;
    if (writeMarked(ready)) return true;
    if (!clipboard?.writeText) return false;
    await clipboard.writeText(ready);
    return true;
  } catch {
    return false;
  }
};

/**
 * Copies the real values of a cell or a range (master plan §8.13.1): `useGridApi({ copier: cellCopy() })`.
 * Amounts have no grouping or rounding, dates are ISO, a status is its label, and `copyValue` or
 * `exportValue` of a column win. Rows that are not loaded are read first, up to `limit`; more are refused.
 * With it a drag near an edge of the grid scrolls. Without it Ctrl+C copies the text on screen, of loaded
 * rows only.
 */
export const cellCopy = ({ limit = 5_000, onCopy }: CellCopyOptions = {}): ApiExtension => ({
  extend<TRow>(api: GridApi<TRow>): void {
    internalOf(api)._dragAt = edgeScroll(api);
    let current: AbortController | undefined;
    /** The clipboard is being filled; it settles when that is over. */
    let filling: Promise<unknown> | undefined;
    /** As `write`; an older text that the browser is still writing does not stay on the clipboard. */
    const fill = (text: string | Promise<string>, signal: AbortSignal): Promise<boolean> => {
      const older = filling;
      const done = (async () => {
        const isWritten = await write(text);
        if (!older) return isWritten;
        await older;
        return isWritten && !signal.aborted ? write(await text) : isWritten;
      })();
      filling = done;
      void done.then(() => {
        if (filling === done) filling = undefined;
      });
      return done;
    };

    const copy = async (
      { onProgress, announce }: CopyCellsOptions,
      { signal }: AbortController,
    ): Promise<CopyCellsResult> => {
      const { cellRanges, focusedCell, locale = "en-US", messages } = api.getSnapshot();
      const say = (key: keyof typeof copyMessages | GridMessageKey, params = {}, count?: number) =>
        announce?.(
          formatGridMessage(
            { ...copyMessages, ...messages },
            key as GridMessageKey,
            locale,
            params,
            count,
          ),
        );
      const ended = (
        outcome: Exclude<CopyCellsResult["outcome"], "copied">,
        more: Pick<CopyCellsResult, "error" | "text"> = {},
      ): CopyCellsResult => ({ outcome, cells: 0, rows: 0, skippedRows: 0, ...more });

      const range = cellRanges?.[0] ?? (focusedCell && { anchor: focusedCell, focus: focusedCell });
      const options = { limit, signal, ...(onProgress && { onProgress }) };
      let reading: ReadCellsResult | Promise<ReadCellsResult>;
      try {
        reading = range ? readCells(api, range, options) : { status: "empty" };
      } catch (error) {
        reading = { status: "error", error: gridError("validation", String(error), error) };
      }
      let written: Promise<boolean> | undefined;
      if (reading instanceof Promise) {
        say("grid.copyReading");
        reading = reading.catch((error: unknown) => ({
          status: "error",
          error: gridError("validation", String(error), error),
        }));
        const text = reading.then((read) => {
          if (signal.aborted || read.status !== "ready") throw new Error("Nothing to copy.");
          return read.text;
        });
        written = fill(text, signal);
      } else if (reading.status === "ready") written = fill(reading.text, signal);

      const read = await reading;
      if (signal.aborted) return ended("aborted");
      switch (read.status) {
        case "empty":
          say("grid.copyEmpty");
          return ended("empty");
        case "over-limit":
          say("grid.copyRefused", { limit }, limit);
          return ended("refused");
        case "error": {
          const { kind, status } = read.error;
          const isAborted = kind === "aborted";
          // With a status it is the server that did not find something: scrolling loads nothing then.
          const isUnloaded = kind === "not-found" && status === undefined;
          say(isUnloaded ? "grid.copyBlocked" : "grid.copyFailed");
          return ended(isAborted ? "aborted" : "failed", { error: read.error });
        }
        case "ready": {
          const { text, cells, rows, skippedRows, newerThanScreen, unsavedCells } = read;
          const isWritten = await written;
          if (signal.aborted) return ended("aborted");
          if (!isWritten) {
            say("grid.copyDenied");
            return ended("blocked", { text });
          }
          const key = skippedRows > 0 ? "grid.copiedCellsWithSkipped" : "grid.copiedCells";
          if (unsavedCells)
            say("grid.copiedSaved", { cellCount: cells, unsavedCells }, unsavedCells);
          else say(key, { cellCount: cells, skippedRowCount: skippedRows }, cells);
          return {
            outcome: "copied",
            cells,
            rows,
            skippedRows,
            text,
            ...(newerThanScreen && { newerThanScreen }),
            ...(unsavedCells && { unsavedCells }),
          };
        }
      }
    };

    api.copyCells = async (options = {}) => {
      // The last one wins: an older one that still reads must not fill the clipboard later.
      current?.abort();
      const own = new AbortController();
      current = own;
      const abort = (): void => own.abort();
      if (options.signal?.aborted) abort();
      options.signal?.addEventListener("abort", abort, { once: true });
      const result = await copy(options, own);
      options.signal?.removeEventListener("abort", abort);
      if (current === own) current = undefined;
      onCopy?.(result);
      return result;
    };
  },
});

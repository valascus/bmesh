/** Persistence of a view (master plan §7.13, §8.14.6): a seam, and one for `localStorage`. */
import { useEffect, useRef } from "react";
import {
  decodeViewState,
  encodeViewState,
  gridError,
  ok,
  type AdapterResult,
  type GridError,
  type ViewState,
} from "@bmesh/core";
import { structuralKey } from "../hooks/grid-options";

/** Where a page keeps its view. Neither method throws. */
export interface ViewStorage<T> {
  /** What was saved last; undefined when there is nothing, or nothing that can be read. */
  load(): T | undefined;
  save(value: T): void;
}

export interface ViewCodec<T> {
  readonly encode: (value: T) => string;
  readonly decode: (text: string) => AdapterResult<T>;
}

export interface LocalStorageViewStorageOptions {
  /**
   * The storage is full, forbidden, or holds something that is no view. Default: `console.warn`, once
   * for each message.
   */
  readonly onError?: (error: GridError) => void;
}

const viewCodec: ViewCodec<ViewState> = {
  encode: encodeViewState,
  decode(text) {
    const decoded = decodeViewState(text);
    return decoded.ok ? ok(decoded.value.state) : decoded;
  },
};

/** What `usePersistedViewState` has not written yet, by storage: a `load` writes it first. */
const waiting = new WeakMap<object, () => void>();

/** Runs `save` after `ms`, or when `waiting` is asked to. Returns what stops the timer only. */
const saveLater = (storage: object, ms: number, save: () => void): (() => void) => {
  const write = (): void => {
    clearTimeout(timer);
    waiting.delete(storage);
    save();
  };
  const timer = setTimeout(write, ms);
  waiting.set(storage, write);
  return () => clearTimeout(timer);
};

/**
 * Keeps a view in `localStorage` under `key`. Without a codec the value is a `ViewState`. On a server,
 * and where the browser forbids it, there is nothing to load and `save` does nothing.
 */
export function createLocalStorageViewStorage(
  key: string,
  codec?: ViewCodec<ViewState>,
  options?: LocalStorageViewStorageOptions,
): ViewStorage<ViewState>;
export function createLocalStorageViewStorage<T>(
  key: string,
  codec: ViewCodec<T>,
  options?: LocalStorageViewStorageOptions,
): ViewStorage<T>;
export function createLocalStorageViewStorage<T>(
  key: string,
  codec: ViewCodec<T> = viewCodec as unknown as ViewCodec<T>,
  { onError }: LocalStorageViewStorageOptions = {},
): ViewStorage<T> {
  const said = new Set<string>();
  const report = (error: GridError): undefined => {
    if (onError) onError(error);
    else if (!said.has(error.message)) {
      said.add(error.message);
      console.warn(`[bmesh] ${error.message}`);
    }
  };
  const attempt = <R>(what: string, run: () => R): R | undefined => {
    try {
      return run();
    } catch (cause) {
      return report(gridError("unknown", `The view "${key}" could not be ${what}.`, cause));
    }
  };
  const storage: ViewStorage<T> = {
    load() {
      if (typeof window === "undefined") return undefined;
      waiting.get(storage)?.();
      return attempt("read", () => {
        const text = window.localStorage.getItem(key);
        if (text === null) return undefined;
        const decoded = codec.decode(text);
        return decoded.ok ? decoded.value : report(decoded.error);
      });
    },
    save(value) {
      if (typeof window === "undefined") return;
      attempt("saved", () => window.localStorage.setItem(key, codec.encode(value)));
    },
  };
  return storage;
}

export interface PersistedViewStateOptions {
  /** How long the value has to be still before it is written, in ms. Default 300. */
  readonly debounceMs?: number;
}

/**
 * Saves `value` whenever its content changes, also when the page closes or the component goes. The
 * value of the first render is not written: a page that only looks does not replace the view of
 * another tab. Of two tabs that change it, the last one wins.
 *
 * Reading is the other half, once for each grid and before its first request:
 * `viewState({ initial: storage.load })`.
 */
export const usePersistedViewState = <T>(
  storage: ViewStorage<T>,
  value: T,
  { debounceMs = 300 }: PersistedViewStateOptions = {},
): void => {
  const key = structuralKey(value);
  /** The storage, and the content it has as far as this component knows. */
  const saved = useRef<{ readonly storage: ViewStorage<T>; readonly key: string }>(undefined);

  useEffect(() => {
    if (saved.current?.storage !== storage) saved.current = { storage, key };
    if (saved.current.key === key) {
      waiting.delete(storage); // changed and changed back
      return undefined;
    }
    return saveLater(storage, debounceMs, () => {
      saved.current = { storage, key };
      storage.save(value);
    });
    // `key` is the content of `value`.
  }, [storage, key, debounceMs]);

  // After the effect above: its cleanup stops the timer, this one writes what waited.
  useEffect(() => {
    const flush = (): void => waiting.get(storage)?.();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [storage]);
};

export interface Observable<T> {
  subscribe(listener: (event: T) => void): () => void;
}

export interface Channel<T> {
  observable: Observable<T>;
  emit(event: T): void;
  hasSubscribers(): boolean;
}

export const createChannel = <T>(): Channel<T> => {
  const listeners = new Set<(event: T) => void>();
  return {
    observable: {
      subscribe(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emit(event) {
      // Iterate over a snapshot so unsubscribes inside listeners don't break iteration.
      for (const l of [...listeners]) l(event);
    },
    hasSubscribers() {
      return listeners.size > 0;
    },
  };
};

export interface KeyModifiers {
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
}

export interface RowClickEvent {
  rowId: string;
  modifiers: KeyModifiers;
}

// TRow generic kept for future shell integrations; the payload itself only needs rowId+source today.
export interface RowFocusEvent<TRow> {
  rowId: string;
  source: "keyboard" | "mouse" | "api";
}

export interface GridScrollEvent {
  scrollTop: number;
  scrollLeft: number;
  viewportRows: { firstIndex: number; lastIndex: number };
}

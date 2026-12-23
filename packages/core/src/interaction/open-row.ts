/**
 * Open row and interaction events (master plan §7.7 `OpenRowApi`, `InteractionEvents`; §8.17).
 *
 * Attached to an api from the outside (`interactionOf(api)`, WeakMap-cached) like `geometryOf`,
 * so the composition root needs no wiring until `GridApi` gains the methods. The open row's data
 * is captured at open and replaced whenever a publication carries a row with that id (INV-8).
 * The data outlives the row's block, and fetches and patches of the id still replace it (P5).
 * `rowRemoved` and the request for a row that a refresh did not bring are in `track-open-row.ts`.
 */
import { createChannel, type Observable } from "../grid/events";
import type { GridApi } from "../grid/grid-api";
import type { LivePatch } from "../live/patch";
import type { EditRejectReason, EditTrigger } from "../editing/edit-seams";

export type OpenRowSource = "click" | "enter" | "menu" | "api";

export interface OpenRowEvent {
  readonly rowId: string;
  readonly source: OpenRowSource;
}
export interface RowDoubleClickEvent {
  readonly rowId: string;
  readonly columnId: string;
}
export interface CellActivateEvent {
  readonly rowId: string;
  readonly columnId: string;
  readonly trigger: EditTrigger;
}
export interface EditRejectedEvent {
  readonly rowId: string;
  readonly columnId: string;
  readonly reason: EditRejectReason;
  readonly trigger: EditTrigger;
}

/** §7.7 events this module owns (the rest of `InteractionEvents` lands with P5/P8). */
export interface InteractionEventsHost {
  readonly openRow: Observable<OpenRowEvent>;
  readonly rowDoubleClick: Observable<RowDoubleClickEvent>;
  readonly cellActivate: Observable<CellActivateEvent>;
  readonly editRejected: Observable<EditRejectedEvent>;
}

export interface OpenRowApi<TRow> {
  setOpenRow(rowId: string | undefined, source?: OpenRowSource): void;
  getOpenRow(): string | undefined;
  /** Captured at open, replaced by every publication carrying its id. */
  getOpenRowData(): TRow | undefined;
}

export interface InteractionHost<TRow> extends OpenRowApi<TRow> {
  readonly events: InteractionEventsHost;
  /** Open-row changes only (one notification per change). */
  subscribeOpenRow(listener: () => void): () => void;
  /** @internal The grid passes every fetched row and patch, also of rows it no longer holds. */
  noteRows(rows: readonly TRow[]): void;
  /** @internal */
  notePatch(patch: LivePatch<TRow>): void;
  emitRowDoubleClick(event: RowDoubleClickEvent): void;
  emitCellActivate(event: CellActivateEvent): void;
  emitEditRejected(event: EditRejectedEvent): void;
  dispose(): void;
}

export const createInteractionHost = <TRow>(api: GridApi<TRow>): InteractionHost<TRow> => {
  const openRow = createChannel<OpenRowEvent>();
  const rowDoubleClick = createChannel<RowDoubleClickEvent>();
  const cellActivate = createChannel<CellActivateEvent>();
  const editRejected = createChannel<EditRejectedEvent>();
  const listeners = new Set<() => void>();
  let openId: string | undefined;
  let openData: TRow | undefined;
  let unsubscribeApi: (() => void) | undefined;

  const refresh = (): void => {
    if (openId === undefined) return;
    const row = api.getRow(openId);
    if (row !== undefined) openData = row;
  };

  const notify = (): void => {
    for (const listener of Array.from(listeners)) listener();
  };

  return {
    events: {
      openRow: openRow.observable,
      rowDoubleClick: rowDoubleClick.observable,
      cellActivate: cellActivate.observable,
      editRejected: editRejected.observable,
    },
    setOpenRow(rowId, source = "api") {
      if (rowId === openId) return;
      openId = rowId;
      openData = rowId === undefined ? undefined : api.getRow(rowId);
      if (rowId === undefined) {
        unsubscribeApi?.();
        unsubscribeApi = undefined;
      } else if (unsubscribeApi === undefined) {
        unsubscribeApi = api.subscribe(refresh);
      }
      notify();
      if (rowId !== undefined) openRow.emit({ rowId, source });
    },
    getOpenRow: () => openId,
    getOpenRowData: () => openData,
    subscribeOpenRow(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    noteRows(rows) {
      if (openId === undefined) return;
      const row = rows.find((candidate) => api.getRowId(candidate) === openId);
      if (row !== undefined) openData = row;
    },
    notePatch(patch) {
      if (patch.kind === "group-update" || patch.rowId !== openId || openData === undefined) return;
      if (patch.kind === "cell-update") openData = { ...openData, [patch.field]: patch.value };
      else if (patch.kind === "row-update" || patch.kind === "row-insert") openData = patch.row;
    },
    emitRowDoubleClick: (event) => rowDoubleClick.emit(event),
    emitCellActivate: (event) => cellActivate.emit(event),
    emitEditRejected: (event) => editRejected.emit(event),
    dispose() {
      unsubscribeApi?.();
      unsubscribeApi = undefined;
      listeners.clear();
      openId = undefined;
      openData = undefined;
    },
  };
};

const hosts = /* @__PURE__ */ new WeakMap<object, InteractionHost<unknown>>();

/** The interaction host of an api (created on first use; collected with the api). */
export const interactionOf = <TRow>(api: GridApi<TRow>): InteractionHost<TRow> => {
  let host = hosts.get(api) as InteractionHost<TRow> | undefined;
  if (host === undefined) {
    host = createInteractionHost(api);
    hosts.set(api, host as InteractionHost<unknown>);
  }
  return host;
};

/** The interaction host of an api when one is attached; never creates one (INV-8 retention). */
export const attachedInteractionOf = <TRow>(
  api: GridApi<TRow>,
): InteractionHost<TRow> | undefined => hosts.get(api) as InteractionHost<TRow> | undefined;

import { useColumnLayout, useGridApiContext, useGridSelector } from "@bmesh/react";
import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { isCopiedCells } from "@bmesh/core";
import { rowsAboveOf } from "@bmesh/core/internal";
import type { DraftColumn, DraftSession } from "../draft/draft-session";
import { draftMessage } from "../messages";
import { isGridPaste } from "../paste";
import { DRAFT, DraftField, FIELD } from "./draft-field";
import { createBandHost, type BandHost } from "./draft-host";
import { createNotice } from "./message-tip";

export interface DraftBandProps<TRow> {
  readonly session: DraftSession<TRow>;
  /**
   * What a cell shows that cannot be filled in. Default: the value that the draft began with, and "New" in
   * the first of them.
   */
  readonly renderReadOnly?: (context: {
    readonly draftId: string;
    readonly row: TRow;
    readonly columnId: string;
    /** From 1, in the order of the band. */
    readonly number: number;
  }) => ReactNode;
}

interface Words {
  readonly label: (header: string, number: number) => string;
  readonly remove: (number: number) => string;
  readonly duplicate: (number: number) => string;
  readonly status: string;
  readonly item: (number: number) => string;
}

interface RowProps<TRow> {
  readonly session: DraftSession<TRow>;
  readonly draftId: string;
  readonly columns: readonly DraftColumn<TRow>[];
  readonly widths: Readonly<Record<string, number>>;
  readonly height: number;
  readonly prefix: string;
  readonly words: Words;
  readonly renderReadOnly: DraftBandProps<TRow>["renderReadOnly"];
  /** The column with the two buttons, and the first one that says "New". */
  readonly actionsIn: string | undefined;
  readonly statusIn: string | undefined;
  readonly headerRows: number;
  readonly host: BandHost;
}

const PANES = ["start", "main", "end"] as const;
const PANE_CLASS = {
  start: "bmesh-pane bmesh-pane-start",
  main: "bmesh-draft-main",
  end: "bmesh-pane bmesh-pane-end",
};

const DraftRowImpl = <TRow,>({
  session,
  draftId,
  columns,
  widths,
  height,
  prefix,
  words,
  renderReadOnly,
  actionsIn,
  statusIn,
  headerRows,
  host,
}: RowProps<TRow>): ReactElement => {
  const { number, isLocked, message } = useSyncExternalStore(
    useCallback(
      (listener: () => void) => session.subscribeRow(draftId, listener),
      [session, draftId],
    ),
    () => session.getRow(draftId),
  );
  const id = `${prefix}-${draftId}`;
  const element = useRef<HTMLDivElement>(null);
  // A paste of 500 rows has 5,000 fields: those far below come when they are near, and stay.
  const [isDrawn, setDrawn] = useState(() => host.isNear(number));
  useLayoutEffect(() => {
    if (!isDrawn) return host.whenNear(element.current!, () => setDrawn(true));
    host.drawn();
    return undefined;
  }, [host, isDrawn]);
  const cellOf = (column: DraftColumn<TRow>, index: number): ReactElement => {
    let content: ReactNode;
    if (column.field !== undefined) {
      content = (
        <DraftField
          session={session}
          draftId={draftId}
          column={column}
          id={`${id}-${column.id}`}
          label={words.label(column.header, number)}
          onError={host.explain}
        />
      );
    } else if (renderReadOnly !== undefined) {
      const row = session.source.getRow(draftId);
      content = renderReadOnly({ draftId, row, columnId: column.id, number });
    } else {
      const { text } = session.getCell(draftId, column.id);
      content = (
        <span className="bmesh-draft-text">
          {text || (column.id === statusIn ? words.status : "\u2013")}
        </span>
      );
    }
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={index + 1}
        className="bmesh-draft-cell"
        data-bmesh-interactive="" // what has the focus in it, whatever its tag, has its own keys
        style={{ width: widths[column.id] ?? 120 }}
      >
        {content}
        {column.id === actionsIn ? (
          <span className="bmesh-draft-actions">
            <button
              type="button"
              tabIndex={-1}
              data-bmesh-draft-action="duplicate"
              aria-label={words.duplicate(number)}
              title={words.duplicate(number)}
              aria-disabled={isLocked || undefined}
              onClick={() => void session.duplicateDraft(draftId)}
            >
              {"\u29C9"}
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-bmesh-draft-action="remove"
              aria-label={words.remove(number)}
              title={words.remove(number)}
              aria-disabled={isLocked || undefined}
              onClick={() => void session.removeDraft(draftId)}
            >
              {"\u00D7"}
            </button>
          </span>
        ) : null}
      </div>
    );
  };
  return (
    <div
      ref={element}
      role="row"
      // After the header rows (INV-18).
      aria-rowindex={headerRows + number}
      aria-busy={isLocked || undefined}
      aria-describedby={message === undefined ? undefined : `${id}-message`}
      className="bmesh-draft-row"
      {...{ [DRAFT]: draftId }}
    >
      <div role="presentation" className="bmesh-draft-cells" style={{ height }}>
        {isDrawn ? (
          PANES.map((pane) => (
            <div key={pane} role="presentation" className={PANE_CLASS[pane]}>
              {columns.map((column, index) =>
                column.pane === pane ? cellOf(column, index) : null,
              )}
            </div>
          ))
        ) : (
          <div role="gridcell" aria-colspan={columns.length} className="bmesh-draft-text">
            {words.item(number)}
          </div>
        )}
      </div>
      {message === undefined ? null : (
        <div
          id={`${id}-message`}
          role="gridcell"
          aria-colspan={columns.length}
          className="bmesh-draft-message"
        >
          {message}
        </div>
      )}
    </div>
  );
};
const DraftRow = /*#__PURE__*/ memo(DraftRowImpl) as typeof DraftRowImpl;

/** The rows, in the element between the header and the list. */
const DraftRows = <TRow,>({
  session,
  host,
  renderReadOnly,
}: Pick<RowProps<TRow>, "session" | "renderReadOnly"> & {
  readonly host: BandHost;
}): ReactElement => {
  const api = useGridApiContext<TRow>();
  // No snapshot for a server here and below: the band is drawn after the grid has mounted.
  const { draftIds, columns } = useSyncExternalStore(session.subscribe, session.getView);
  const { widths, totalWidth } = useColumnLayout(api);
  const height = useGridSelector(
    api,
    (state) => (state.density as { readonly rowHeight?: number }).rowHeight ?? 32,
  );
  const headerRows = useGridSelector(api, () =>
    rowsAboveOf({ ...api.getSnapshot(), drafts: undefined }),
  );
  const prefix = useId();
  const { locale = "en-US", messages } = api.getSnapshot();
  const words = useMemo<Words>(() => {
    const text = { locale, messages: messages ?? {} };
    return {
      label: (header, number) => draftMessage("editing.draftLabel", { header, number }, text),
      remove: (number) => draftMessage("editing.draftRemove", { number }, text),
      duplicate: (number) => draftMessage("editing.draftDuplicate", { number }, text),
      status: draftMessage("editing.draftStatus", {}, text),
      item: (number) => draftMessage("editing.draftAdded", { number }, text),
    };
  }, [locale, messages]);

  const typeOf = ({ column }: DraftColumn<TRow>): string | undefined =>
    column.kind === "schema" ? column.column.type : column.overlay.type;
  const readOnly = columns.filter(({ field }) => field === undefined);
  const actionsIn = (
    columns.find((column) => typeOf(column) === "actions") ??
    readOnly.at(-1) ??
    columns.at(-1)
  )?.id;
  const statusIn = readOnly.find((column) => {
    const type = typeOf(column);
    return type !== "actions" && type !== "selection";
  })?.id;

  // After every commit that can have moved the focus, or brought the field that waits for it.
  useLayoutEffect(() => host.settle(), [host, draftIds, columns]);

  /** Puts the focused field back to what it was when it got the focus, or after a paste. */
  const back = useRef<(() => boolean) | undefined>(undefined);
  const fieldAt = (target: EventTarget) => {
    const element = (target as Element).closest(`[${FIELD}]`);
    const draftId = element?.closest(`[${DRAFT}]`)?.getAttribute(DRAFT);
    const columnId = element?.getAttribute(FIELD);
    return element && draftId && columnId ? { element, draftId, columnId } : undefined;
  };

  const onFocus = (event: FocusEvent): void => {
    const field = fieldAt(event.target);
    const draftId = event.target.closest(`[${DRAFT}]`)?.getAttribute(DRAFT);
    if (draftId) host.focused(field ?? { draftId }); // a button of the draft too
    back.current = field && session.remember(field.draftId, field.columnId);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const draftId = (event.target as Element).closest(`[${DRAFT}]`)?.getAttribute(DRAFT);
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      consume();
      void session.create();
      return;
    }
    if (event.altKey && event.shiftKey && draftId && /^(Enter|Backspace)$/.test(event.key)) {
      consume();
      if (event.key === "Enter") session.duplicateDraft(draftId);
      else session.removeDraft(draftId);
      return;
    }
    const field = fieldAt(event.target);
    if (event.key === "Escape") {
      consume(); // a dialog around the grid stays open
      if (field !== undefined && back.current?.() === true) return;
      host.leave();
      return;
    }
    if (event.key !== "Enter" || event.altKey || field === undefined) return;
    const { element } = field;
    // A list and a custom editor have their own keys.
    if (!element.matches(event.shiftKey ? "input" : "input,textarea")) return;
    event.preventDefault();
    const next = draftIds[draftIds.indexOf(field.draftId) + 1];
    if (next !== undefined) host.focus({ draftId: next, columnId: field.columnId });
  };
  const onPaste = (event: ClipboardEvent): void => {
    const field = fieldAt(event.target);
    if (field === undefined) return;
    const text = event.clipboardData.getData("text/plain");
    const copied = isCopiedCells(event.clipboardData);
    const { kind, multiline } = columns.find(({ id }) => id === field.columnId)!;
    // Lines without a tab are a text of several lines there, and not the rows of a sheet.
    if (multiline && !copied && !text.includes("\t")) return;
    // One amount of a grid has a point in every locale; a text goes in where the caret is.
    if (!isGridPaste(text) && !(copied && kind !== "text")) return;
    event.preventDefault();
    session.paste({ rowId: field.draftId, columnId: field.columnId }, text, { copied });
    back.current = session.remember(field.draftId, field.columnId);
  };

  return (
    <div
      role="presentation"
      className="bmesh-draft-rows"
      style={{ minWidth: totalWidth }}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    >
      {draftIds.map((draftId) => (
        <DraftRow
          key={draftId}
          session={session}
          draftId={draftId}
          columns={columns}
          widths={widths}
          height={height}
          prefix={prefix}
          words={words}
          renderReadOnly={renderReadOnly}
          actionsIn={actionsIn}
          statusIn={statusIn}
          headerRows={headerRows}
          host={host}
        />
      ))}
    </div>
  );
};

/**
 * Draws the items that are being created, in rows between the header and the list. Put it inside
 * `<BMesh.Root>`, or in the `overlay` of the one-piece `<BMesh>`; it attaches the session to the grid while
 * it is mounted.
 */
export const DraftBand = <TRow,>({
  session,
  renderReadOnly,
}: DraftBandProps<TRow>): ReactElement => {
  const api = useGridApiContext<TRow>();
  const anchor = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<BandHost>();
  const isShown = useSyncExternalStore(
    session.subscribe,
    () => session.getView().draftIds.length > 0,
    () => false,
  );

  useLayoutEffect(() => {
    const grid = anchor
      .current!.closest(".bmesh-root")
      ?.querySelector<HTMLElement>("[data-bmesh-root]");
    if (!grid) throw new Error("<DraftBand> must be inside <BMesh.Root>, next to a <BMesh.Grid>.");
    const { locale = "en-US", messages = {} } = api.getSnapshot();
    const own = createBandHost(
      grid,
      api,
      draftMessage("editing.draftBand", {}, { locale, messages }),
      tip.current!,
    );
    const notice = createNotice(grid, tip.current!);
    const offEvents = session.onEvent((event) => {
      if (event.kind === "focus-draft") own.focus(event);
      else if (event.kind === "created") {
        const rowIds = event.rows.map((row) => api.getRowId(row));
        own.created(rowIds, event.draftIds);
      } else {
        // The same words twice are two announcements: the region has to change.
        const region = status.current!;
        region.textContent =
          region.textContent === event.message ? `${event.message}\u00a0` : event.message;
        if (event.isNotice) notice.show(event.message);
      }
    });
    setHost(own);
    const { source } = session;
    // Before the session hears of it, and React by it.
    const offSource = source.subscribe(() => own.count(source.getRowIds().length));
    const detach = session.attach();
    return () => {
      offSource();
      detach();
      offEvents();
      own.dispose();
      notice.dispose();
    };
  }, [api, session]);

  // Shown before its rows are drawn, and taken away after the focus has left them.
  useLayoutEffect(() => host?.show(isShown), [host, isShown]);

  return (
    <div ref={anchor} className="bmesh-edit-anchor">
      <div ref={status} className="bmesh-edit-status" role="status" aria-live="polite" />
      <div ref={tip} className="bmesh-edit-message" popover="manual" aria-hidden="true">
        <span />
      </div>
      {host === undefined || !isShown
        ? null
        : createPortal(
            <DraftRows session={session} host={host} renderReadOnly={renderReadOnly} />,
            host.element,
          )}
    </div>
  );
};

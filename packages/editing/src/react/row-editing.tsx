import { isCopiedCells } from "@bmesh/core";
import { useGridApiContext, useGridSelector } from "@bmesh/react";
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
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import type { DraftColumn } from "../draft/draft-session";
import { rowMessage } from "../messages";
import { isGridPaste } from "../paste";
import type { RowSession, RowState } from "../row/row-session";
import { DraftField, FIELD } from "./draft-field";
import { createNotice } from "./message-tip";
import { createRowSurface, keyOf, noteIdOf, type Hosts, type RowSurface } from "./row-surface";

/** What an editor of a whole row gets. */
export interface RowEditorContext<TRow> extends RowState {
  readonly row: TRow;
  readonly rowId: string;
  /** The error of a column. */
  error(columnId: string): string | undefined;
  setValue(columnId: string, value: unknown): void;
  /**
   * For the element that takes the focus, unless the field of the first column has its `fieldProps`. It may
   * come later than the editor, as after its data: the focus comes with it.
   */
  readonly ref: Ref<HTMLElement>;
  /** Spread these on the element around the fields. */
  readonly groupProps: {
    readonly role: "group";
    readonly "aria-label": string;
    readonly "aria-busy"?: true;
    readonly "aria-describedby"?: string;
  };
  /** Spread these on the field of a column. */
  fieldProps(columnId: string): {
    readonly id: string;
    readonly "aria-label": string;
    readonly "aria-required"?: true;
    readonly "aria-invalid"?: true;
    /** `errorId` of the column: give it to the element that says the error. */
    readonly "aria-describedby"?: string;
  };
  errorId(columnId: string): string;
  commit(): void;
  cancel(): void;
}

export interface RowEditingProps<TRow> {
  readonly session: RowSession<TRow>;
  /** Draws an open row as a whole, instead of a field in each cell. It has the height of the row. */
  readonly renderRowEditor?: (context: RowEditorContext<TRow>) => ReactNode;
}

interface Shared<TRow> {
  readonly session: RowSession<TRow>;
  readonly hosts: Hosts;
  /** Of the ids. */
  readonly prefix: string;
  readonly surface: { readonly current: RowSurface | undefined };
}
type Say = (
  key: Parameters<typeof rowMessage>[0],
  vars?: Parameters<typeof rowMessage>[1],
) => string;

const NOBODY: readonly string[] = [];

/** React keeps the outer element, which stays where it is; the surface moves the inner one into the grid. */
const Held = <TRow,>({
  shared: { hosts, surface },
  rowId,
  columnId,
  className,
  standsFor,
  children,
}: {
  readonly shared: Shared<TRow>;
  readonly rowId: string;
  readonly columnId?: string;
  readonly className: string;
  /** The cell that an editor of the whole row stands for: the grid keeps the row of the cell with the focus. */
  readonly standsFor?: string | undefined;
  readonly children: ReactNode;
}): ReactElement => {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const own = element.current!;
    const key = keyOf(rowId, columnId);
    hosts.set(key, own);
    return () => {
      hosts.delete(key);
      surface.current?.release(own);
    };
  }, [hosts, surface, rowId, columnId]);
  return (
    <div hidden>
      <div
        ref={element}
        className={className}
        data-bmesh-editor=""
        data-bmesh-interactive=""
        data-bmesh-column-id={standsFor}
      >
        {children}
      </div>
    </div>
  );
};

const FIELD_HOST = "bmesh-edit-host bmesh-row-field";
interface OpenRowProps<TRow> {
  readonly shared: Shared<TRow>;
  readonly rowId: string;
  readonly columns: readonly DraftColumn<TRow>[];
  readonly renderRowEditor: RowEditingProps<TRow>["renderRowEditor"];
}

/** An open row: its fields, and what is said of the row. A key renders one field and not this. */
const OpenRowImpl = <TRow,>({
  shared,
  rowId,
  columns,
  renderRowEditor,
}: OpenRowProps<TRow>): ReactElement => {
  const { session, prefix, surface } = shared;
  const api = useGridApiContext<TRow>();
  const state = useSyncExternalStore(
    useCallback((listener: () => void) => session.subscribeRow(rowId, listener), [session, rowId]),
    () => session.getRow(rowId),
  );
  const { number, isChecking, message } = state;
  const { locale = "en-US", messages = {} } = api.getSnapshot();
  const say: Say = (key, vars = {}) => rowMessage(key, vars, { locale, messages });
  const id = `${prefix}-${rowId}`;
  const settled = useCallback(() => surface.current?.explain(), [surface]);
  const words = message ?? (isChecking ? say("editing.row.checking") : undefined);
  useLayoutEffect(() => {
    if (words !== undefined) surface.current?.place(); // the mark is new
    settled();
  }, [surface, settled, words]);
  const note =
    words === undefined ? null : (
      <span
        id={noteIdOf(prefix, rowId)}
        className={message === undefined ? "bmesh-row-checking" : "bmesh-draft-error"}
        title={words}
      >
        {words}
      </span>
    );
  if (renderRowEditor !== undefined) {
    return (
      <Held shared={shared} rowId={rowId} className="bmesh-edit-host" standsFor={columns[0]?.id}>
        <WholeRow
          shared={shared}
          rowId={rowId}
          columns={columns}
          renderRowEditor={renderRowEditor}
          state={state}
          say={say}
        />
        {note}
      </Held>
    );
  }
  return (
    <>
      {columns.map((column) =>
        column.field === undefined ? null : (
          <Held
            key={column.id}
            shared={shared}
            rowId={rowId}
            columnId={column.id}
            className={FIELD_HOST}
          >
            <DraftField
              session={session}
              draftId={rowId}
              column={column}
              id={`${id}-${column.id}`}
              label={say("editing.row.field", { header: column.header, number })}
              onError={settled}
            />
          </Held>
        ),
      )}
      {note === null ? null : (
        <Held shared={shared} rowId={rowId} className="bmesh-row-note">
          {note}
        </Held>
      )}
    </>
  );
};
const OpenRow = /*#__PURE__*/ memo(OpenRowImpl) as typeof OpenRowImpl;

const WholeRow = <TRow,>({
  shared: { session, prefix, surface },
  rowId,
  columns,
  renderRowEditor,
  state,
  say,
}: OpenRowProps<TRow> & { readonly state: RowState; readonly say: Say }): ReactNode => {
  const [last] = useState(() => ({ row: session.source.getRow(rowId) }));
  const subscribe = useCallback(
    (listener: () => void) => session.subscribeRow(rowId, listener),
    [session, rowId],
  );
  // Drawn again for each error that comes or goes.
  useSyncExternalStore(subscribe, () =>
    columns.map((column) => session.getCell(rowId, column.id).error ?? "").join("\u0000"),
  );
  const row = useSyncExternalStore(
    subscribe,
    // A row that is gone is drawn once more before React takes its editor away.
    () => (session.isOpen(rowId) ? (last.row = session.source.getRow(rowId)) : last.row),
  );
  const ref = useCallback(
    (element: HTMLElement | null) => {
      element?.setAttribute(FIELD, "");
      surface.current?.place();
    },
    [surface],
  );
  const id = `${prefix}-${rowId}`;
  const { number, isChecking, message } = state;
  const errorId = (columnId: string): string => `${id}-${columnId}-error`;
  return renderRowEditor!({
    ...state,
    row,
    rowId,
    error: (columnId) => session.getCell(rowId, columnId).error,
    setValue: (columnId, value) => void session.setValue(rowId, columnId, value),
    ref,
    groupProps: {
      role: "group",
      "aria-label": say("editing.row.label", { number }),
      ...(isChecking && { "aria-busy": true as const }),
      ...(message !== undefined && { "aria-describedby": noteIdOf(prefix, rowId) }),
    },
    fieldProps(columnId) {
      const column = columns.find((each) => each.id === columnId);
      const header = column?.header ?? columnId;
      const { error } = session.getCell(rowId, columnId);
      return {
        id: `${id}-${columnId}`,
        "aria-label": say("editing.row.field", { header, number }),
        ...(column?.required && { "aria-required": true as const }),
        ...(error !== undefined && {
          "aria-invalid": true as const,
          "aria-describedby": errorId(columnId),
        }),
      };
    },
    errorId,
    commit: () => void session.commitRow(rowId),
    cancel: () => session.cancelRow(rowId),
  });
};

/**
 * Draws the fields of the open rows into the cells of the grid. Put it inside `<BMesh.Root>`, or in the
 * `overlay` of the one-piece `<BMesh>`; it attaches the session to the grid while it is mounted.
 *
 * Fields are there for the rows that the grid draws: those of its window and the one with the focus. Those of
 * other rows come again when they are scrolled in, with what was typed.
 */
export const RowEditing = <TRow,>({
  session,
  renderRowEditor,
}: RowEditingProps<TRow>): ReactElement => {
  const api = useGridApiContext<TRow>();
  const prefix = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const surface = useRef<RowSurface>(undefined);
  const [hosts] = useState((): Hosts => new Map());
  const shared = useMemo(
    (): Shared<TRow> => ({ session, hosts, prefix, surface }),
    [session, hosts, prefix],
  );
  const { openIds, columns, formError } = useSyncExternalStore(
    session.subscribe,
    session.getView,
    session.getView,
  );
  // Known in the same commit in which the grid draws the rows: one commit for a frame of a scroll.
  const windowIds = useGridSelector(api, ({ windowRowIds }) =>
    openIds.length === 0 ? NOBODY : windowRowIds,
  );
  const focusedId = useGridSelector(api, ({ focusedCell }) =>
    focusedCell !== undefined && openIds.includes(focusedCell.rowId)
      ? focusedCell.rowId
      : undefined,
  );
  const isWhole = renderRowEditor !== undefined;
  /** An editor of a whole row has a state of its own, as the data that it loaded: once drawn it stays. */
  const [seen] = useState(() => new Set<string>());
  const inWindow = new Set(windowIds);
  const drawn = openIds.filter(
    (rowId) => inWindow.has(rowId) || rowId === focusedId || (isWhole && seen.has(rowId)),
  );

  useLayoutEffect(() => {
    const grid = anchor
      .current!.closest(".bmesh-root")
      ?.querySelector<HTMLElement>("[data-bmesh-root]");
    if (!grid) throw new Error("<RowEditing> must be inside <BMesh.Root>, next to a <BMesh.Grid>.");
    const own = createRowSurface(grid, api, session, hosts, prefix, tip.current!);
    const notice = createNotice(grid, tip.current!);
    surface.current = own;
    const offEvents = session.onEvent((event) => {
      if (event.kind === "focus-field") own.focus(event.rowId, event.columnId);
      else if (event.kind === "closed") own.focusCell(event.rowId, event.columnId);
      else {
        // The same words twice are two announcements: the region has to change.
        const region = status.current!;
        region.textContent =
          region.textContent === event.message ? `${event.message}\u00a0` : event.message;
        if (event.isNotice) notice.show(event.message);
      }
    });
    const detach = session.attach();
    own.place();
    return () => {
      detach();
      offEvents();
      own.dispose();
      notice.dispose();
    };
  }, [api, session, hosts, prefix]);

  // The cells of this commit are in the page: also those of rows that had no field before.
  useLayoutEffect(() => {
    if (isWhole) for (const rowId of drawn) seen.add(rowId);
    surface.current?.place();
  });

  const placeOf = (target: EventTarget) => {
    const element = target as Element;
    const rowId = element.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    const columnId = element.closest(`[${FIELD}]`)?.getAttribute(FIELD) || undefined;
    return rowId ? { rowId, columnId } : undefined;
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const at = placeOf(event.target);
    if (at === undefined) return;
    const { rowId, columnId } = at;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // a dialog around the grid stays open
      session.cancelRow(rowId, columnId);
    } else if (event.key === "Enter") {
      const { tagName } = event.target as Element;
      if (tagName === "BUTTON" || (event.shiftKey && tagName === "TEXTAREA")) return;
      event.preventDefault(); // nor is the form around the grid sent
      void session.commitRow(rowId, columnId);
    } else if (event.key === "Tab") {
      const step = event.shiftKey ? -1 : 1;
      const next = columnId && session.next(rowId, columnId, step);
      if (next || surface.current!.step(event.target as Element, step)) {
        event.preventDefault();
        if (next) session.focusField(next.rowId, next.columnId);
        return;
      }
      // Out of the grid, which is one tab stop: that is the cell around this field, and not a step on the way.
      const stop = (event.target as Element).closest<HTMLElement>('[tabindex="0"]');
      if (stop === null) return;
      stop.tabIndex = -1;
      event.target.addEventListener("blur", () => void (stop.tabIndex = 0), { once: true });
    }
  };
  const onPaste = (event: ClipboardEvent): void => {
    const { rowId, columnId } = placeOf(event.target) ?? {};
    if (rowId === undefined || columnId === undefined) return;
    const text = event.clipboardData.getData("text/plain");
    const copied = isCopiedCells(event.clipboardData);
    const { kind, multiline } = columns.find(({ id }) => id === columnId)!;
    // Lines without a tab are a text of several lines there, and not the rows of a sheet.
    if (multiline && !copied && !text.includes("\t")) return;
    // One amount of a grid has a point in every locale; a text goes in where the caret is.
    if (!isGridPaste(text) && !(copied && kind !== "text")) return;
    event.preventDefault();
    session.paste({ rowId, columnId }, text, { copied });
  };
  const explain = (): void => surface.current?.explain();

  return (
    <div
      ref={anchor}
      className="bmesh-edit-anchor"
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onFocus={explain}
      onBlur={explain}
    >
      <div ref={status} className="bmesh-edit-status" role="status" aria-live="polite" />
      <div ref={tip} className="bmesh-edit-message" popover="manual" aria-hidden="true">
        <span />
      </div>
      <div role="alert" className="bmesh-row-form-error">
        {formError}
      </div>
      {drawn.map((rowId) => (
        <OpenRow
          key={rowId}
          shared={shared}
          rowId={rowId}
          columns={columns}
          renderRowEditor={renderRowEditor}
        />
      ))}
    </div>
  );
};

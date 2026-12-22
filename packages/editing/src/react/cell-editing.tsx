import { useGridApiContext, type EditorRenderContext, type ReactColumnOverlay } from "@bmesh/react";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import type { CellEditView, EditSession, OpenCellEditor } from "../cell/cell-session";
import { PickedOption, sameValue } from "../cell/cell-values";
import { editingMessage } from "../messages";
import { createCellSurface, EDITOR_ATTR, type CellSurface } from "./cell-surface";

export interface CellEditingProps<TRow> {
  readonly session: EditSession<TRow>;
}

type FieldProps = EditorRenderContext<unknown>["fieldProps"];

/** The built-in editors: text, money, number and date are text fields, because the locale decides
 * how a value is typed and the session reads it back exactly. */
const DefaultEditor = <TRow,>({
  editor,
  fieldProps,
  setDraft,
  commit,
}: {
  editor: OpenCellEditor<TRow>;
  fieldProps: FieldProps;
  setDraft: (value: unknown) => void;
  commit: () => void;
}): ReactElement => {
  const { kind, seed, options, required, value, multiline } = editor;
  const byPointer = useRef(false);
  if (kind === "select") {
    // By position: two options may have one label.
    const start = value instanceof PickedOption ? value.value : value;
    const index = options.findIndex((option) => sameValue(option.value, start));
    return (
      <select
        {...fieldProps}
        className="bmesh-edit-input"
        defaultValue={index < 0 ? "" : String(index)}
        onPointerDown={() => void (byPointer.current = true)}
        onKeyDown={() => void (byPointer.current = false)}
        onChange={(event) => {
          const option = options[Number(event.currentTarget.value)];
          const isEmpty = event.currentTarget.value === "" || option === undefined;
          setDraft(isEmpty ? "" : new PickedOption(option.value, option.label));
          // Picked from the list. The arrow keys only pass over the options: there Enter commits.
          if (byPointer.current) commit();
        }}
      >
        {required && index >= 0 ? null : <option value="" />}
        {options.map(({ label }, at) => (
          <option key={at} value={String(at)}>
            {label}
          </option>
        ))}
      </select>
    );
  }
  if (multiline) {
    return (
      <textarea
        {...fieldProps}
        className="bmesh-edit-input"
        rows={1}
        defaultValue={seed}
        onInput={(event) => setDraft(event.currentTarget.value)}
      />
    );
  }
  const isNumber = kind === "money" || kind === "number";
  return (
    <input
      {...fieldProps}
      className={isNumber ? "bmesh-edit-input bmesh-edit-number" : "bmesh-edit-input"}
      type="text"
      inputMode={isNumber ? "decimal" : undefined}
      placeholder={kind === "date" ? "yyyy-mm-dd" : undefined}
      autoComplete="off"
      spellCheck={kind === "text"}
      defaultValue={seed}
      onInput={(event) => setDraft(event.currentTarget.value)}
    />
  );
};

/** What is not saved and cannot be seen on its cell. It stays until it is saved or discarded. */
const EditNotice = <TRow,>({
  element,
  session,
  view: { hidden, note },
}: {
  element: Ref<HTMLDivElement>;
  session: EditSession<TRow>;
  view: CellEditView<TRow>;
}): ReactElement | null => {
  const api = useGridApiContext<TRow>();
  if (hidden.length === 0 && note === undefined) return null;
  const { locale = "en-US", messages = {} } = api.getSnapshot();
  const text = { locale, messages };
  const count = hidden.length;
  const discard = editingMessage("editing.discard", {}, text);
  const title = editingMessage("editing.hidden", { count }, text, count);
  return (
    <div
      ref={element}
      className="bmesh-edit-notice"
      popover="manual"
      role="group"
      aria-label={count > 0 ? title : note}
    >
      {note === undefined ? null : (
        <div className="bmesh-edit-notice-row">
          <span>{note}</span>
          <button type="button" onClick={() => session.dismiss("note")}>
            {editingMessage("editing.dismiss", {}, text)}
          </button>
        </div>
      )}
      {count === 0 ? null : <strong>{title}</strong>}
      {hidden.map(({ id, label, text: value, message, phase }) => (
        <div key={id} className="bmesh-edit-notice-row">
          <span>{`${label}: ${value}${message === undefined ? "" : ` (${message})`}`}</span>
          {phase === "draft" || phase === "error" ? (
            <button
              type="button"
              aria-label={`${discard}: ${label}`}
              onClick={() => session.dismiss(id)}
            >
              {discard}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
};

/**
 * Draws the open editor and the pending and failed cells of an edit session. Put it inside
 * `<BMesh.Root>`, or in the `overlay` of the one-piece `<BMesh>`; it attaches the session to the
 * grid while it is mounted.
 */
export const CellEditing = <TRow,>({ session }: CellEditingProps<TRow>): ReactElement => {
  const api = useGridApiContext<TRow>();
  const anchor = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const surface = useRef<CellSurface<TRow> | undefined>(undefined);
  const id = useId();
  const [host, setHost] = useState<HTMLElement>();
  const view = useSyncExternalStore(session.subscribe, session.getView, session.getView);

  useLayoutEffect(() => {
    const root = anchor.current!.closest(".bmesh-root");
    const grid = root?.querySelector<HTMLElement>("[data-bmesh-root]");
    if (!grid)
      throw new Error("<CellEditing> must be inside <BMesh.Root>, next to a <BMesh.Grid>.");
    const element = grid.ownerDocument.createElement("div");
    element.className = "bmesh-edit-host";
    element.setAttribute(EDITOR_ATTR, "");
    element.setAttribute("data-bmesh-interactive", "");
    const own = createCellSurface<TRow>({
      api,
      grid,
      session,
      host: element,
      alert: alert.current!,
      tip: tip.current!,
      notice: () => notice.current,
    });
    surface.current = own;
    setHost(element);
    const offEvents = session.onEvent((event) => {
      if (event.kind === "focus-cell") {
        own.focusCell(event);
        return;
      }
      // The same words twice are two announcements: the region has to change.
      const region = status.current!;
      region.textContent =
        region.textContent === event.message ? `${event.message}\u00a0` : event.message;
    });
    const detach = session.attach();
    return () => {
      detach();
      offEvents();
      own.dispose();
      surface.current = undefined;
    };
  }, [api, session]);

  useLayoutEffect(() => {
    surface.current?.show(view.editor, view.marks);
  }, [view, host]);

  const { editor } = view;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      if (event.shiftKey && event.target instanceof HTMLTextAreaElement) return; // a new line
      event.preventDefault();
      void session.commit("enter");
    } else if (event.key === "Tab") {
      event.preventDefault();
      void session.commitAndMove(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // a dialog around the grid stays open (E-80)
      session.cancel();
    }
  };

  const onBlur = (event: FocusEvent): void => {
    if (host === undefined) return;
    const openId = editor?.id;
    const isInside = (element: Element | null): boolean =>
      element !== null && (host.contains(element) || element.closest(`[${EDITOR_ATTR}]`) !== null);
    const next = event.relatedTarget;
    const leave = (): void => {
      if (session.getView().editor?.id !== openId) return;
      const why = surface.current?.leaving();
      if (why === "user") void session.commit("blur");
      else if (why === "app") session.park();
      else queueMicrotask(() => surface.current?.focusEditor());
    };
    if (next !== null) {
      if (isInside(next) || next === host.parentElement) return;
      leave();
      return;
    }
    // No next element: a click on the page, the window lost the focus, or the cell was taken out of
    // the document (a scroll, a refresh). Only the first one leaves the editor.
    queueMicrotask(() => {
      if (host.isConnected && !isInside(host.ownerDocument.activeElement)) leave();
    });
  };

  const setControl = useCallback((element: HTMLElement | null) => {
    if (element !== null) surface.current?.focusEditor();
  }, []);

  let content: ReactElement | undefined;
  if (editor !== undefined) {
    const fieldProps: FieldProps = {
      id: `bmesh-edit-${id}`,
      "aria-label": editor.label,
      ...(editor.error !== undefined ? { "aria-invalid": true as const } : {}),
      ...(editor.error !== undefined || editor.hint !== undefined
        ? { "aria-describedby": `${id}-alert` }
        : {}),
      ...(editor.required ? { "aria-required": true as const } : {}),
    };
    const { renderEditor } = (editor.column.overlay ?? {}) as ReactColumnOverlay<TRow>;
    content = (
      <div
        key={editor.id}
        className="bmesh-edit-form"
        aria-busy={editor.checking || undefined}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
      >
        {renderEditor === undefined ? (
          <DefaultEditor
            editor={editor}
            fieldProps={fieldProps}
            setDraft={session.setDraft}
            commit={() => void session.commit("enter")}
          />
        ) : (
          renderEditor({
            row: editor.row,
            rowId: editor.rowId,
            column: editor.column,
            value: editor.value,
            setValue: session.setDraft,
            setField: () => {},
            error: editor.error,
            disabled: false,
            ref: setControl as Ref<HTMLElement>,
            fieldProps,
            commit: () => void session.commit("enter"),
            cancel: () => session.cancel(),
          })
        )}
      </div>
    );
  }

  return (
    <div ref={anchor} className="bmesh-edit-anchor">
      <div ref={status} className="bmesh-edit-status" role="status" aria-live="polite" />
      <div ref={alert} className="bmesh-edit-message" popover="manual">
        <span id={`${id}-alert`} role="alert" />
      </div>
      <div ref={tip} className="bmesh-edit-message" popover="manual" aria-hidden="true">
        <span />
      </div>
      <EditNotice<TRow> element={notice} session={session} view={view} />
      {host === undefined || content === undefined ? null : createPortal(content, host)}
    </div>
  );
};

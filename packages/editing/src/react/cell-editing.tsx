import { activeElementOf } from "@bmesh/core/internal";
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
import { cellMessage } from "../messages";
import { createCellSurface, EDITOR_ATTR, type CellSurface } from "./cell-surface";
import type { GridCellEditing } from "./grid-editing";

export interface CellEditingProps<TRow> {
  /** What `useCellEditing` returned, or a session of `createEditSession`. */
  readonly session: EditSession<TRow>;
}

type FieldProps = EditorRenderContext<unknown>["fieldProps"];

/** The built-in editors: text, money, number and date are text fields, because the locale decides
 * how a value is typed and the session reads it back exactly. */
const DefaultEditor = <TRow,>({
  editor,
  fieldProps,
  setDraft,
  setText,
  commit,
}: {
  editor: OpenCellEditor<TRow>;
  fieldProps: FieldProps;
  setDraft: (value: unknown) => void;
  setText: (text: string) => void;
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
        onInput={(event) => setText(event.currentTarget.value)}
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
      onInput={(event) => setText(event.currentTarget.value)}
    />
  );
};

/** What is not saved and cannot be seen on its cell. It stays until it is saved or discarded. */
const EditNotice = <TRow,>({
  element,
  session,
  hidden,
  leave,
}: {
  element: Ref<HTMLDivElement>;
  session: EditSession<TRow>;
  hidden: CellEditView<TRow>["hidden"];
  /** Moves the focus to the grid. */
  leave: () => void;
}): ReactElement | null => {
  const api = useGridApiContext<TRow>();
  if (hidden.length === 0) return null;
  const { locale = "en-US", messages = {} } = api.getSnapshot();
  const text = { locale, messages };
  const count = hidden.length;
  const discard = cellMessage("editing.discard", {}, text);
  const title = cellMessage("editing.hidden", { count }, text, count);
  const dismiss = (id: string, button: HTMLElement): void => {
    // The button goes, and must not take the focus with it.
    if (button === activeElementOf(button)) {
      const buttons = [...button.closest(".bmesh-edit-notice")!.querySelectorAll("button")];
      const other = buttons[buttons.indexOf(button as HTMLButtonElement) + 1] ?? buttons.at(-2);
      if (other === undefined || other === button) leave();
      else other.focus();
    }
    session.dismiss(id);
  };
  return (
    <div
      ref={element}
      className="bmesh-edit-notice"
      popover="manual"
      role="group"
      aria-label={title}
    >
      <strong>{title}</strong>
      {hidden.map(({ id, label, text: value, message, canDiscard }) => (
        <div key={id} className="bmesh-edit-notice-row">
          <span>{`${label}: ${value}${message === undefined ? "" : ` (${message})`}`}</span>
          {canDiscard ? (
            <button
              type="button"
              aria-label={`${discard}: ${label}`}
              onClick={(event) => dismiss(id, event.currentTarget)}
            >
              {discard}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
};

/** Development only. */
const warned = /* @__PURE__ */ new WeakSet<object>();

/**
 * Draws the open editor and the pending and failed cells of an edit session. Put it inside
 * `<BMesh.Root>`, or in the `overlay` of the one-piece `<BMesh>`; it attaches the session to the
 * grid while it is mounted.
 */
export const CellEditing = <TRow,>({ session }: CellEditingProps<TRow>): ReactElement | null => {
  const api = useGridApiContext<TRow>();
  const own = "_on" in session ? (session as GridCellEditing<TRow>)._on(api)?.session : session;
  // A dev server puts the value in place and defines no `process`: so not asked for first.
  try {
    if (process.env.NODE_ENV !== "production" && own === undefined && !warned.has(api)) {
      warned.add(api);
      console.error(
        "[bmesh] <CellEditing> is in a grid that was made without its `editing`, so no cell can be edited. Give it to the grid: useGridApi({ editing }).",
      );
    }
  } catch {
    // Neither a bundler nor Node: no warnings.
  }
  return own ? <SessionEditing<TRow> session={own} /> : null;
};

const SessionEditing = <TRow,>({ session }: CellEditingProps<TRow>): ReactElement => {
  const api = useGridApiContext<TRow>();
  const anchor = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const surface = useRef<CellSurface<TRow> | undefined>(undefined);
  const movesTo = useRef<{ readonly rowId: string; readonly columnId: string }>(undefined);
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
      if (event.kind === "focus-moved") {
        if (own.hasFocus()) movesTo.current = event;
        return;
      }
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
    // The commit that took the row with the focus away has drawn the one in its place.
    if (movesTo.current) surface.current?.focusCell(movesTo.current);
    movesTo.current = undefined;
  }, [view, host]);

  const { editor } = view;
  /** Ties a callback to this editor: it does nothing once the editor is closed. */
  const ofEditor =
    <TArgs extends unknown[]>(run: (...args: TArgs) => unknown) =>
    (...args: TArgs): void => {
      if (session.getView().editor?.id === editor?.id) run(...args);
    };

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
    const isInside = (element: Element | null): boolean =>
      element !== null && (host.contains(element) || element.closest(`[${EDITOR_ATTR}]`) !== null);
    const next = event.relatedTarget;
    const leave = (): void => surface.current?.leave();
    if (next !== null) {
      if (!isInside(next) && next !== host.parentElement) leave();
      return;
    }
    // No next element: a click on the page, the window lost the focus, or the cell was taken out of
    // the document (a scroll, a refresh). Only the first one leaves the editor.
    queueMicrotask(() => {
      if (host.isConnected && !isInside(activeElementOf(host))) leave();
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
        onKeyDown={ofEditor(onKeyDown)}
        onBlur={ofEditor(onBlur)}
      >
        {renderEditor === undefined ? (
          <DefaultEditor
            editor={editor}
            fieldProps={fieldProps}
            setDraft={ofEditor(session.setDraft)}
            setText={ofEditor(session.setText)}
            commit={ofEditor(() => session.commit("enter"))}
          />
        ) : (
          renderEditor({
            row: editor.row,
            rowId: editor.rowId,
            column: editor.column,
            value: editor.value,
            setValue: ofEditor(session.setDraft),
            setField: () => {},
            error: editor.error,
            disabled: false,
            ref: setControl as Ref<HTMLElement>,
            fieldProps,
            commit: ofEditor(() => session.commit("enter")),
            cancel: ofEditor(session.cancel),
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
      <EditNotice<TRow>
        element={notice}
        session={session}
        hidden={view.hidden}
        leave={() => surface.current?.focusGrid()}
      />
      {host === undefined || content === undefined ? null : createPortal(content, host)}
    </div>
  );
};

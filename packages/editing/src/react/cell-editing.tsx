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
import type { EditSession, OpenCellEditor } from "../cell/cell-session";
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
}: {
  editor: OpenCellEditor<TRow>;
  fieldProps: FieldProps;
  setDraft: (value: string) => void;
}): ReactElement => {
  const { kind, seed, options, required } = editor;
  if (kind === "select") {
    return (
      <select
        {...fieldProps}
        className="bmesh-edit-input"
        defaultValue={seed}
        onChange={(event) => setDraft(event.currentTarget.value)}
      >
        {required && seed !== "" ? null : <option value="" />}
        {options.map(({ label }) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
      </select>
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
      if (session.getView().editor?.id === openId) void session.commit("blur");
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
          <DefaultEditor editor={editor} fieldProps={fieldProps} setDraft={session.setDraft} />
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
      {host === undefined || content === undefined ? null : createPortal(content, host)}
    </div>
  );
};

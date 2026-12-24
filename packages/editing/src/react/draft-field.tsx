import type { EditorRenderContext, ReactColumnOverlay } from "@bmesh/react";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useSyncExternalStore,
  type ChangeEvent,
  type ReactElement,
  type Ref,
} from "react";
import { sameValue } from "../cell/cell-values";
import type { DraftCell, DraftColumn, DraftSession } from "../draft/draft-session";

type FieldProps = EditorRenderContext<unknown>["fieldProps"];

export const FIELD = "data-bmesh-draft-field";
export const DRAFT = "data-bmesh-draft-id";

/** What a field asks of its session: that of new items, or that of open rows. */
export type FieldSession<TRow> = Pick<
  DraftSession<TRow>,
  "getCell" | "setText" | "setValue" | "subscribeCell"
> & { readonly source: { getRow(rowId: string): TRow } };

export interface DraftFieldProps<TRow> {
  readonly session: FieldSession<TRow>;
  readonly draftId: string;
  readonly column: DraftColumn<TRow>;
  readonly id: string;
  /** "Amount, new item 3". */
  readonly label: string;
  /** The error came, went or changed. */
  readonly onError: () => void;
}

/** The list keeps what was pasted and is none of its options, until the user picks one. */
const SelectField = <TRow,>({
  session,
  draftId,
  column,
  cell,
  fieldProps,
}: Pick<DraftFieldProps<TRow>, "session" | "draftId" | "column"> & {
  cell: DraftCell;
  fieldProps: FieldProps;
}): ReactElement => {
  const { options } = column;
  const index = options.findIndex((option) => sameValue(option.value, cell.value));
  const onChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    const { value } = event.currentTarget;
    if (value === "?") return;
    session.setValue(draftId, column.id, value === "" ? null : options[Number(value)]!.value);
  };
  return (
    <select
      {...fieldProps}
      {...{ [FIELD]: column.id }}
      className="bmesh-draft-input"
      value={cell.isBroken ? "?" : index < 0 ? "" : String(index)}
      onChange={onChange}
      aria-disabled={cell.isLocked || undefined}
    >
      <option value="" />
      {cell.isBroken ? <option value="?">{cell.text}</option> : null}
      {options.map(({ label }, at) => (
        <option key={at} value={String(at)}>
          {label}
        </option>
      ))}
    </select>
  );
};

/**
 * One field of a draft. It hears of its own changes only, so a keystroke renders this and nothing else. A
 * field of a draft that is being created is read-only and not disabled: a disabled one loses the focus.
 */
const DraftFieldImpl = <TRow,>({
  session,
  draftId,
  column,
  id,
  label,
  onError,
}: DraftFieldProps<TRow>): ReactElement => {
  const cell = useSyncExternalStore(
    useCallback(
      (listener: () => void) => session.subscribeCell(draftId, column.id, listener),
      [session, draftId, column.id],
    ),
    () => session.getCell(draftId, column.id),
  );
  const { error, isLocked, text } = cell;
  useLayoutEffect(onError, [onError, error]);
  const fieldProps: FieldProps = {
    id,
    "aria-label": label,
    ...(error !== undefined
      ? { "aria-invalid": true as const, "aria-describedby": `${id}-error` }
      : {}),
    ...(column.required ? { "aria-required": true as const } : {}),
  };
  const { renderEditor } = (column.column.overlay ?? {}) as ReactColumnOverlay<TRow>;
  let field: ReactElement;
  if (renderEditor !== undefined) {
    const mark = (element: HTMLElement | null): void => {
      element?.setAttribute(FIELD, column.id);
    };
    field = (
      <>
        {renderEditor({
          row: session.source.getRow(draftId),
          rowId: draftId,
          column: column.column,
          value: cell.isBroken ? text : cell.value,
          setValue: (value) => void session.setValue(draftId, column.id, value),
          setField: (columnId, value) => void session.setValue(draftId, columnId, value),
          error,
          disabled: isLocked,
          ref: mark as Ref<HTMLElement>,
          fieldProps,
          commit: () => {},
          cancel: () => {},
        })}
      </>
    );
  } else if (column.kind === "select") {
    field = (
      <SelectField
        session={session}
        draftId={draftId}
        column={column}
        cell={cell}
        fieldProps={fieldProps}
      />
    );
  } else {
    const isNumber = column.kind === "money" || column.kind === "number";
    const shared = {
      ...fieldProps,
      [FIELD]: column.id,
      className: isNumber ? "bmesh-draft-input bmesh-edit-number" : "bmesh-draft-input",
      value: text,
      readOnly: isLocked,
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void =>
        void session.setText(draftId, column.id, event.currentTarget.value),
    };
    field =
      column.multiline || /[\r\n]/.test(text) ? (
        // A field of one line would drop the line ends that were pasted.
        <textarea {...shared} rows={1} />
      ) : (
        <input
          {...shared}
          type="text"
          inputMode={isNumber ? "decimal" : undefined}
          placeholder={column.kind === "date" ? "yyyy-mm-dd" : undefined}
          autoComplete="off"
          spellCheck={column.kind === "text"}
        />
      );
  }
  return (
    <>
      {field}
      {error === undefined ? null : (
        <span id={`${id}-error`} className="bmesh-draft-error" title={error}>
          {error}
        </span>
      )}
    </>
  );
};

export const DraftField = /*#__PURE__*/ memo(DraftFieldImpl) as typeof DraftFieldImpl;

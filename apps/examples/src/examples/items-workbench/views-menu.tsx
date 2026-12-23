import { BMeshToolbarPopover } from "@bmesh/base-ui";
import type { GridApi } from "@bmesh/core";
import { useId, useState } from "react";
import type { Item } from "./data";
import { DEFAULT_VIEW, fromShareString, type PageView, type ViewBook } from "./page-view";

/** The named views: the app stores, names and compares them; the grids read and apply them. */
export const ViewsMenu = ({
  api,
  book,
  isDirty,
  canSave,
  onDefault,
  onApply,
  onSave,
  onDelete,
}: {
  /** Any list of the page: they share the words and the place of the dialogs. */
  api: GridApi<Item>;
  book: ViewBook;
  isDirty: boolean;
  canSave: boolean;
  onDefault: () => void;
  onApply: (name: string) => void;
  onSave: (name: string) => void;
  onDelete: (name: string) => void;
}) => {
  const [name, setName] = useState("");
  const id = useId();
  const isSaved = book.saved.some((view) => view.name === book.name);
  return (
    <BMeshToolbarPopover api={api} label={`View: ${book.name}${isDirty ? " *" : ""}`} title="Views">
      {(close) => (
        <>
          <ul role="list">
            {[DEFAULT_VIEW, ...book.saved.map((view) => view.name)].map((view, i) => (
              <li key={view}>
                <button
                  type="button"
                  aria-current={view === book.name || undefined}
                  onClick={() => {
                    if (i === 0) onDefault();
                    else onApply(view);
                    close();
                  }}
                >
                  {view}
                </button>
                {i === 0 ? null : (
                  <button
                    type="button"
                    aria-label={`Delete view ${view}`}
                    onClick={() => onDelete(view)}
                  >
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
          {isDirty && isSaved ? (
            <button
              type="button"
              disabled={!canSave}
              onClick={() => {
                onSave(book.name);
                close();
              }}
            >
              Save view
            </button>
          ) : null}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const chosen = name.trim();
              if (chosen === "" || chosen === DEFAULT_VIEW) return;
              onSave(chosen);
              setName("");
              close();
            }}
          >
            <label htmlFor={id}>Save as new view</label>
            <input
              id={id}
              value={name}
              maxLength={40}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <button type="submit" disabled={!canSave || name.trim() === ""}>
              Save
            </button>
          </form>
        </>
      )}
    </BMeshToolbarPopover>
  );
};

/** The view as text, to send to a colleague, and the place for the one that came. */
export const ShareMenu = ({
  api,
  text,
  onApply,
  notify,
}: {
  api: GridApi<Item>;
  /** `undefined`: the view has a part that the text cannot carry. */
  text: string | undefined;
  onApply: (view: PageView) => void;
  notify: (message: string) => void;
}) => {
  const [received, setReceived] = useState("");
  const [isRefused, setRefused] = useState(false);
  const id = useId();
  return (
    <BMeshToolbarPopover api={api} label="Share view" title="Share view">
      {(close) => (
        <>
          {text === undefined ? (
            <p>This view has filters that cannot be written as text.</p>
          ) : (
            <>
              <h3>This view as text</h3>
              <code data-testid="view-string">{text}</code>
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard.writeText(text).then(
                    () => notify("View copied"),
                    () => notify("Copy was blocked by the browser"),
                  )
                }
              >
                Copy
              </button>
            </>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const read = fromShareString(received);
              if (!read.ok) return setRefused(true);
              const { view, dropped } = read.value;
              onApply(view);
              setReceived("");
              close();
              notify(
                dropped === 0
                  ? "View applied"
                  : `View applied. ${dropped} ${dropped === 1 ? "column" : "columns"} in it no longer exist and were ignored.`,
              );
            }}
          >
            <label htmlFor={id}>Open a view sent to you</label>
            <input
              id={id}
              value={received}
              aria-invalid={isRefused || undefined}
              aria-describedby={isRefused ? `${id}-error` : undefined}
              onChange={(event) => {
                setReceived(event.currentTarget.value);
                setRefused(false);
              }}
            />
            {isRefused ? (
              <small id={`${id}-error`} role="alert">
                This is not a view of this page
              </small>
            ) : null}
            <button type="submit" disabled={received.trim() === ""}>
              Apply
            </button>
          </form>
        </>
      )}
    </BMeshToolbarPopover>
  );
};

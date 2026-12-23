---
title: Managing columns
summary: The column chooser, the column menu, the + that inserts a hidden column, and a toolbar model for your own design system.
group: features
order: 17
---

Users show, hide, move, pin and resize columns in three places: the menu of a header, the "+" at its
edge, and a column chooser. `@bmesh/base-ui` has all three. They are imports of their own, so a grid
without them does not pay for them.

```tsx
import { BMeshColumnChooser, BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { BMesh, useGridApi } from "@bmesh/react";

const Accounts = () => {
  const api = useGridApi({ adapter, getRowId });
  return (
    <>
      <BMeshColumnChooser api={api} />
      <BMesh
        api={api}
        aria-label="Accounts"
        renderColumnHeaderControls={(context) => (
          <BMeshColumnHeaderControls context={context} insert />
        )}
      />
    </>
  );
};
```

The example `?example=columns` of the examples app shows them together.

## What a column says

| Column definition                    | Effect                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `lockVisible: true`                  | Cannot be hidden: `setColumnVisibility` returns a `validation` error, and menu and chooser say "(always shown)".    |
| `system: true`, or `type: "actions"` | Not in the chooser, no menu and no "+".                                                                             |
| `pinned: "start"` in the definition  | Can be pinned to the other side, but not unpinned. Leave `pinned` out and set it in the initial state if users may. |

The last visible column cannot be hidden either. System columns do not count.

## The column menu

`BMeshColumnMenu` opens with a click or with Alt+ArrowDown on the header cell.

- **Move left, Move right** are the directions of the screen, also with `dir="rtl"`. They pass the next
  visible column, and are disabled at the ends and at the border of a pinned zone.
- **Narrower, Wider** change the width by 20 px and leave the menu open. Change the limits with
  `width={{ min: 60, max: 600, step: 10 }}`. An amount column never gets narrower than its widest loaded
  amount.
- **Pin, Unpin, Hide**, sort and group, and **Add a column after**, the "+" for the keyboard.

After an act the focus is on the header cell of the column, wherever it is now; after Hide it is on the
neighbour. The grid's live region says what happened.

`BMeshColumnInsert` is the "+" alone.

## Requests

None of this asks the adapter for anything, with one exception: showing a
[computed column](/bmesh/query-surface/) that no sort, filter or group used asks once. With
[linked tables](/bmesh/multi-grid/) each act is one change in the other tables.

## Your own chooser

`useColumnChooser(api, options)` is the chooser without its looks. It renders again only when the
columns change.

```tsx
import { useColumnChooser } from "@bmesh/react";

const Chooser = ({ api }) => {
  const chooser = useColumnChooser(api, { defaults: { hidden: ["segment"] } });
  return (
    <>
      <input value={chooser.search} onChange={(e) => chooser.setSearch(e.target.value)} />
      <ul>
        {chooser.items.map((item) => (
          <li key={item.id}>
            <button
              aria-label={item.moveLabel} // "Move Amount, position 3 of 9"
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" && item.canMoveUp) chooser.move(item.id, -1);
                if (e.key === "ArrowDown" && item.canMoveDown) chooser.move(item.id, 1);
              }}
            />
            <label>
              <input
                type="checkbox"
                checked={item.visible}
                disabled={item.alwaysShown}
                onChange={(e) => chooser.setVisible(item.id, e.target.checked)}
              />
              {item.label}
            </label>
          </li>
        ))}
      </ul>
      <button disabled={!chooser.canReset} onClick={() => chooser.reset()}>
        Reset columns
      </button>
      <p role="status">{chooser.announcement}</p>
    </>
  );
};
```

- `items` (`ColumnChooserItem`) stand in the order of the screen: `zone` is `start`, `main` or `end`. A
  hidden column stands where it would appear.
- `move` goes one place within the zone, `moveTo(id, targetId, "before" | "after")` is a drop.
- `reset()` puts order, visibility, pins and widths back, as one change: to the grid's defaults, with
  `defaults` (`ColumnDefaults`) on top. If the grid starts with hidden columns, name them there.
- `isLinked` marks the columns that a linked table shares.
- The types are `ColumnChooserModel` and `ColumnChooserOptions`; the props of the default one are
  `BMeshColumnChooserProps`.
- Keep the focus on the button that was moved: the browser drops it when the element changes its place.

## Acts without a component

| Function                                                    | What it does                                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `listColumns(api)`                                          | The columns in the order of the screen (`ColumnEntry[]`: `label`, `zone` (`ColumnZone`), `visible`, `alwaysShown`). |
| `showColumn(api, id, visible)`                              | Shows or hides; the focused cell moves to `neighbourOf(api, id)`.                                                   |
| `moveColumn(api, id, step)`, `canMoveColumn(api, id, step)` | One place towards the start (`-1`) or the end (`1`), past the next visible column; `"all"` counts hidden ones.      |
| `moveColumnTo(api, id, targetId, placement)`                | Next to another column of the zone.                                                                                 |
| `insertColumnAfter(api, afterId, hiddenId)`                 | Shows a hidden column right after another, in its zone, as one change.                                              |
| `resizeColumn(api, id, direction, options)`                 | One step narrower or wider (`ColumnWidthOptions`).                                                                  |
| `columnWidthFacts(api, id, options)`                        | The width on screen and what a step would give (`ColumnWidthFacts`).                                                |
| `resetColumns(api, defaults)`                               | The columns as they were at first.                                                                                  |
| `focusColumnHeader(api, root, id)`                          | Focuses a header cell once it is drawn, and scrolls it in.                                                          |
| `isSystemColumn(column)`                                    | Whether a column stays out of menus and choosers.                                                                   |

`useGridAnnouncer()` returns a function that says a message through the grid's live region. It works
inside `<BMesh.Root>`, for example in a header control.

## A toolbar

`useToolbarModel(api)` gives a toolbar what it shows, as data, and the acts. It renders again when a
filter, the search, the groups, the columns or the look change, never with the rows. Opening a popover
renders nothing of the grid.

```tsx
import {
  BMeshToolbarCustomise,
  BMeshToolbarFilters,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
} from "@bmesh/base-ui";
import { useToolbarModel } from "@bmesh/react";

const Toolbar = ({ api }) => {
  const model = useToolbarModel(api);
  return (
    <div role="toolbar" aria-label="Accounts">
      <BMeshToolbarSearch api={api} model={model} />
      <BMeshToolbarFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
      <BMeshToolbarCustomise api={api} model={model} />
      <button
        disabled={model.exporting.isPending}
        onClick={() => model.exporting.run({ format: "csv" })}
      >
        Export
      </button>
    </div>
  );
};
```

| Part of `ToolbarModel` | Data                                                                                          | Acts                     |
| ---------------------- | --------------------------------------------------------------------------------------------- | ------------------------ |
| `filters`              | `columns` (`ToolbarFilter`: label and `clear`), `slots`, `hasUserFilter`, `count`, `isActive` | `clearAll`               |
| `grouping`             | `levels` and `available` (`ToolbarGroupColumn`)                                               | `add`, `remove`, `clear` |
| `search`               | `text`, as typed                                                                              | `set`, `commit`          |
| `look`                 | `rowHeight`, `banded`, `lines`, and whether an option of the grid controls them               | `setRowHeight`, `set`    |
| `exporting`            | `formats`, `isPending`                                                                        | `run`                    |

- `clearAll` clears the filters and the search with one request. The `scope` slot stays.
- `slots` are the names of the filter slots that your app filled: you have the words for them.
- Search needs the `querySurface` option; without it `set` returns an error.
- `run` returns the file. Save it with `downloadBlob`.
- Props of the parts: `BMeshToolbarPartProps` and `BMeshToolbarCustomiseProps`. `BMeshColumnInsertProps`
  has the header context.

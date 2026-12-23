import {
  composeViewString,
  decodeViewState,
  decodeViewToken,
  encodeViewState,
  encodeViewToken,
  err,
  gridError,
  ok,
  parseViewString,
  type AdapterResult,
  type ViewState,
} from "@bmesh/core";
import { createLocalStorageViewStorage } from "@bmesh/react";
import { schemaOf } from "./columns";
import { PANES, type PaneKind } from "./data";
import { toLook, type Look } from "./look";

export type Layout = "standard" | "split" | "stack";
export const LAYOUTS = ["standard", "split", "stack"] as const satisfies readonly Layout[];
/** The grids of a layout. */
export const panesOf = (layout: Layout): readonly PaneKind[] =>
  layout === "standard" ? ["standard"] : ["bank", "ledger"];

export interface Shell {
  readonly layout: Layout;
  readonly linked: boolean;
}
export type Views = Readonly<Partial<Record<PaneKind, ViewState>>>;
/** What a view of this page is: the layout, the look, and one view for each grid that it shows. */
export interface PageView {
  readonly shell: Shell;
  readonly look: Look;
  readonly views: Views;
}

const toLayout = (value: unknown): Layout => LAYOUTS.find((l) => l === value) ?? "standard";

// ── The string that users send each other ──────────────────────────────────────────────────────

/** `undefined` when a view has a part that the string cannot carry: then it is not offered. */
export const toShareString = ({ shell, look, views }: PageView): string | undefined => {
  const tokens = panesOf(shell.layout).map((pane) => encodeViewToken(views[pane]!));
  if (
    tokens.some(({ omitted }) =>
      omitted.some((f) => f === "filterSlots" || f === "computedColumns"),
    )
  )
    return undefined;
  return composeViewString({
    version: "v1",
    shell: [
      shell.layout,
      shell.linked ? "1" : "0",
      [look.density, look.banded ? "1" : "0", look.lines].join("."),
    ],
    tokens: tokens.map(({ token }) => token),
  });
};

/** Reads a string, with the number of columns in it that do not exist any more. */
export const fromShareString = (
  text: string,
): AdapterResult<{ readonly view: PageView; readonly dropped: number }> => {
  const parsed = parseViewString(text.trim(), 3);
  if (!parsed.ok) return parsed;
  const [layoutText, linked, lookText = ""] = parsed.value.shell;
  const layout = toLayout(layoutText);
  const [density, banded, lines] = lookText.split(".");
  const panes = panesOf(layout);
  if (layoutText !== layout || parsed.value.tokens.length !== panes.length) {
    return err(gridError("validation", "Not a view of this page."));
  }
  const views: Partial<Record<PaneKind, ViewState>> = {};
  const gone = new Set<string>();
  for (const [i, pane] of panes.entries()) {
    const columns = schemaOf(pane);
    const decoded = decodeViewToken(parsed.value.tokens[i]!, {
      knownColumns: columns.map(({ id }) => id),
      lockVisible: new Set(columns.filter((c) => c.lockVisible).map(({ id }) => id)),
      minWidth: 40,
    });
    if (!decoded.ok) return decoded;
    views[pane] = decoded.value.state;
    for (const { ref } of decoded.value.dropped) {
      if (!columns.some(({ id }) => id === ref)) gone.add(`${pane}:${ref}`);
    }
  }
  return ok({
    view: {
      shell: { layout, linked: linked === "1" },
      look: toLook({ density, banded: banded === "1", lines }),
      views,
    },
    dropped: gone.size,
  });
};

// ── What the browser remembers ─────────────────────────────────────────────────────────────────

/** The page as the user left it. The look is kept apart: it belongs to all pages. */
export interface Remembered {
  readonly shell: Shell;
  readonly views: Views;
}
const encodeViews = (views: Views): Partial<Record<PaneKind, string>> =>
  Object.fromEntries(Object.entries(views).map(([pane, view]) => [pane, encodeViewState(view)]));
const decodeViews = (stored: unknown): Views => {
  const views: Partial<Record<PaneKind, ViewState>> = {};
  for (const pane of PANES) {
    const decoded = decodeViewState((stored as Record<string, unknown> | undefined)?.[pane]);
    if (decoded.ok) views[pane] = decoded.value.state;
  }
  return views;
};
export const pageStorage = createLocalStorageViewStorage<Remembered>("bmesh-items-workbench", {
  encode: ({ shell, views }) => JSON.stringify({ shell, views: encodeViews(views) }),
  decode: (text) => {
    try {
      const { shell, views } = JSON.parse(text) as { shell?: Partial<Shell>; views?: unknown };
      return ok({
        shell: { layout: toLayout(shell?.layout), linked: shell?.linked === true },
        views: decodeViews(views),
      });
    } catch (cause) {
      return err(gridError("validation", "The stored page is no page.", cause));
    }
  },
});

/** The named views of the user, and the one in use with what the grids made of it. */
export interface ViewBook {
  readonly saved: readonly { readonly name: string; readonly text: string }[];
  readonly name: string;
  readonly baseline: PageView | undefined;
}
export const DEFAULT_VIEW = "Default view";
const BOOK = "bmesh-items-workbench-views";
export const readBook = (): ViewBook => {
  try {
    const book = JSON.parse(localStorage.getItem(BOOK) ?? "{}") as Partial<ViewBook>;
    const { baseline } = book;
    return {
      saved: Array.isArray(book.saved) ? book.saved : [],
      name: book.name ?? DEFAULT_VIEW,
      baseline: baseline && {
        shell: baseline.shell,
        look: toLook(baseline.look),
        views: decodeViews(baseline.views),
      },
    };
  } catch {
    return { saved: [], name: DEFAULT_VIEW, baseline: undefined };
  }
};
export const writeBook = (book: ViewBook): void => {
  try {
    const { baseline } = book;
    localStorage.setItem(
      BOOK,
      JSON.stringify({
        ...book,
        baseline: baseline && { ...baseline, views: encodeViews(baseline.views) },
      }),
    );
  } catch {
    // Full or forbidden: the views last as long as the page.
  }
};

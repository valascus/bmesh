/**
 * Composition parts (master plan §7.8) — SKELETON (phase v2-02 Step 0). Internal: not exported
 * from the package index.
 *
 * The shapes exist so streams can code against them; the implementation is a thin layer over
 * today's `GridView`. `Grid` reads its `Header`/`Body`/`Footer` children's props and renders one
 * `GridView`; the part components render nothing themselves. Stream (b) replaces this with real
 * parts (Grid owns the role, Body always mounted, Footer content, Overlay `reserve`), switches the
 * Body render props to the final §7.8 signatures, and deletes `grid-view.tsx`.
 */
import { Children, isValidElement, useMemo, type ReactElement, type ReactNode } from "react";
import type { GridApi } from "@bmesh/core";
import { BMeshProvider, useGridApiContext } from "../hooks/use-grid-api-context";
import type { BMeshSlots, CustomRendererRegistry } from "../types/bmesh-props";
import { GridView } from "./grid-view";

/** No ARIA role: context, stacking context, flex column, density and look data attributes. */
export interface BMeshRootProps<TRow> {
  readonly api: GridApi<TRow>;
  readonly className?: string;
  readonly children: ReactNode;
}

/** The element with role="grid" | "treegrid". Children: Header, Body, Footer only. */
export interface BMeshGridProps {
  /** One is required (R-NFR-02); stream (b) adds the dev error. */
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly children: ReactNode;
}

export type BMeshHeaderProps<TRow> = Pick<
  BMeshSlots<TRow>,
  "renderColumnHeaderControls" | "renderColumnFilterControl"
>;

/** Today's slot signatures; §7.8's `renderError`/`renderEmpty` contexts arrive with stream (b). */
export interface BMeshBodyProps<TRow> extends Omit<
  BMeshSlots<TRow>,
  "renderColumnHeaderControls" | "renderColumnFilterControl"
> {
  readonly customRenderers?: CustomRendererRegistry<TRow>;
  readonly prefetchColumns?: number;
}

export interface BMeshFooterProps {
  readonly mode?: "auto" | "totals" | "count" | "none";
}

export interface BMeshOverlayProps {
  readonly anchor?: "root" | "header" | "body"; // default "root"
  /** Edges covered; the measured size becomes scroll padding there (stream (b)). */
  readonly reserve?: {
    readonly top?: boolean;
    readonly right?: boolean;
    readonly bottom?: boolean;
    readonly left?: boolean;
  };
  readonly children: ReactNode;
}

const EMPTY_CUSTOM_RENDERERS = Object.freeze({}) as CustomRendererRegistry<never>;

/** Root: provides the grid context; app chrome, Overlay and the live region sit inside it. */
const Root = <TRow,>({ api, className, children }: BMeshRootProps<TRow>): ReactElement => {
  const context = useMemo(
    () => ({
      api,
      customRenderers: EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>,
    }),
    [api],
  );
  return (
    <BMeshProvider value={context as never}>
      <div className={className ? `bmesh-root ${className}` : "bmesh-root"} data-bmesh-part="root">
        {children}
      </div>
    </BMeshProvider>
  );
};

/** Marker parts: their props are read by `Grid`. Rendered on their own they output nothing. */
const Header = <TRow,>(_props: BMeshHeaderProps<TRow>): ReactElement => <></>;
const Body = <TRow,>(_props: BMeshBodyProps<TRow>): ReactElement => <></>;
const Footer = (_props: BMeshFooterProps): ReactElement => <></>;

const propsOf = <P,>(children: ReactNode, type: unknown): P | undefined => {
  let found: P | undefined;
  Children.forEach(children, (child) => {
    if (found === undefined && isValidElement(child) && child.type === type) {
      found = child.props as P;
    }
  });
  return found;
};

const Grid = <TRow,>({
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: BMeshGridProps): ReactElement => {
  const api = useGridApiContext<TRow>();
  const header = propsOf<BMeshHeaderProps<TRow>>(children, Header);
  const body = propsOf<BMeshBodyProps<TRow>>(children, Body);
  const { customRenderers, prefetchColumns, ...bodySlots } = body ?? {};
  const slots: BMeshSlots<TRow> = { ...bodySlots, ...header };
  const renderers =
    customRenderers ?? (EMPTY_CUSTOM_RENDERERS as unknown as CustomRendererRegistry<TRow>);
  const context = useMemo(() => ({ api, customRenderers: renderers }), [api, renderers]);
  return (
    <BMeshProvider value={context as never}>
      <GridView
        api={api}
        slots={slots}
        prefetchColumns={prefetchColumns}
        aria={{ "aria-label": ariaLabel, "aria-labelledby": ariaLabelledBy }}
      />
    </BMeshProvider>
  );
};

const Overlay = ({ anchor = "root", children }: BMeshOverlayProps): ReactElement => (
  <div className="bmesh-overlay-part" data-bmesh-part="overlay" data-anchor={anchor}>
    {children}
  </div>
);

/** `BMesh.Root` … `BMesh.Overlay`; stream (b) attaches these to the `BMesh` export. */
export const BMeshParts = { Root, Grid, Header, Body, Footer, Overlay } as const;

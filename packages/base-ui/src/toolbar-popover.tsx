import { Popover } from "@base-ui/react/popover";
import type { GridApi } from "@bmesh/core";
import { useShellMessages, usePortalContainer } from "@bmesh/react";
import { useRef, useState, type ReactNode } from "react";
import { keepFocus } from "./keep-focus";
import { LateTrigger } from "./late-trigger";
import { directionOf, themeOfGrid, type Direction, type PopupTheme } from "./use-header-menu";

export interface BMeshToolbarPopoverProps<TRow> {
  api: GridApi<TRow>;
  /** Content of the button. */
  label: ReactNode;
  /** Name of the dialog, and its heading. */
  title: string;
  /** Mounted only while the dialog is open. A function gets a way to close it. */
  children: ReactNode | ((close: () => void) => ReactNode);
}

/**
 * A button and its dialog, as every part of the toolbar has them, for one of the app: focus trapped inside, also when an act takes the focused control away, and
 * back on the button afterwards. Open or closed is its own state, so nothing of the grid renders with it (T-RN-08).
 */
export const BMeshToolbarPopover = <TRow,>({
  api,
  label,
  title,
  children,
}: BMeshToolbarPopoverProps<TRow>) => {
  const format = useShellMessages(api);
  const portalContainer = usePortalContainer(api);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const actionsRef = useRef<Popover.Root.Actions | null>(null);
  const [direction, setDirection] = useState<Direction>("ltr");
  const [theme, setTheme] = useState<PopupTheme>({});
  return (
    <LateTrigger
      ref={triggerRef}
      popup="dialog"
      data-bmesh-toolbar-trigger=""
      root={(trigger) => (
        <Popover.Root
          modal="trap-focus"
          actionsRef={actionsRef}
          onOpenChange={(open) => {
            if (!open) return;
            setDirection(directionOf(triggerRef.current));
            setTheme(themeOfGrid(api, portalContainer, triggerRef.current));
          }}
        >
          <Popover.Trigger {...trigger} />
          <Popover.Portal container={portalContainer} {...theme}>
            <Popover.Positioner side="bottom" align="start" sideOffset={4} dir={direction}>
              <Popover.Popup ref={keepFocus} data-bmesh-toolbar-popover="" dir={direction}>
                <header>
                  <Popover.Title>{title}</Popover.Title>
                  <Popover.Close>{format("bmesh.columns.close")}</Popover.Close>
                </header>
                {typeof children === "function"
                  ? children(() => actionsRef.current?.close())
                  : children}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    >
      {label}
    </LateTrigger>
  );
};

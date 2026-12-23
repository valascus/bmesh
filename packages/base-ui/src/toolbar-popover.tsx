import { Popover } from "@base-ui/react/popover";
import type { GridApi } from "@bmesh/core";
import { useGridMessages, usePortalContainer } from "@bmesh/react";
import { useRef, useState, type ReactNode } from "react";
import { keepFocus } from "./keep-focus";
import { directionOf, type Direction } from "./use-header-menu";

export interface BMeshToolbarPopoverProps<TRow> {
  api: GridApi<TRow>;
  /** Content of the button. */
  label: ReactNode;
  /** Name of the dialog, and its heading. */
  title: string;
  /** Mounted only while the dialog is open. */
  children: ReactNode;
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
  const format = useGridMessages(api);
  const portalContainer = usePortalContainer(api);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [direction, setDirection] = useState<Direction>("ltr");
  return (
    <Popover.Root
      modal="trap-focus"
      onOpenChange={(open) => {
        if (open) setDirection(directionOf(triggerRef.current));
      }}
    >
      <Popover.Trigger ref={triggerRef} data-bmesh-toolbar-trigger="">
        {label}
      </Popover.Trigger>
      <Popover.Portal container={portalContainer}>
        <Popover.Positioner side="bottom" align="start" sideOffset={4}>
          <Popover.Popup ref={keepFocus} data-bmesh-toolbar-popover="" dir={direction}>
            <header>
              <Popover.Title>{title}</Popover.Title>
              <Popover.Close>{format("bmesh.columns.close")}</Popover.Close>
            </header>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

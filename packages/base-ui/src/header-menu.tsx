import { DirectionProvider } from "@base-ui/react/direction-provider";
import { Menu } from "@base-ui/react/menu";
import type { ColumnHeaderSlotContext } from "@bmesh/react";
import type { ReactNode } from "react";
import { LateTrigger, type LateTriggerProps } from "./late-trigger";
import { useHeaderMenu, type Direction } from "./use-header-menu";

interface HeaderMenuProps<TRow> extends Omit<LateTriggerProps, "ref" | "popup" | "root"> {
  context: ColumnHeaderSlotContext<TRow>;
  align: "start" | "end";
  /** Its content; `leave` as in `useHeaderMenu`. */
  items: (leave: () => Element | null, direction: Direction) => ReactNode;
}

/** A button in a header cell with a menu, of which nothing is made before the first press. */
export const HeaderMenu = <TRow,>({
  context,
  align,
  items,
  isOpen = false,
  ...button
}: HeaderMenuProps<TRow>) => {
  const { triggerRef, direction, onOpenChange, leave, finalFocus } = useHeaderMenu();
  return (
    <LateTrigger
      {...button}
      ref={triggerRef}
      popup="menu"
      isOpen={isOpen}
      root={(trigger) => (
        <DirectionProvider direction={direction}>
          <Menu.Root defaultOpen={isOpen} modal={false} onOpenChange={onOpenChange}>
            <Menu.Trigger {...trigger} />
            <Menu.Portal container={context.portalContainer}>
              <Menu.Positioner side="bottom" align={align}>
                <Menu.Popup data-bmesh-column-menu="" dir={direction} finalFocus={finalFocus}>
                  {items(leave, direction)}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </DirectionProvider>
      )}
    />
  );
};

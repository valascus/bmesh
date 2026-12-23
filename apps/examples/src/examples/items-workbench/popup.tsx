import { Popover } from "@base-ui/react/popover";
import { createContext, useContext, useState, type ReactNode } from "react";

/** Where the dialogs of the page are rendered: inside its theme. The grids get the same element. */
export const PopupContainer = createContext<HTMLElement | null>(null);

/**
 * A button and its dialog in the look of the toolbar parts. The content is mounted while it is open, and
 * gets a way to close it.
 */
export const Popup = ({
  label,
  title,
  children,
}: {
  label: ReactNode;
  title: string;
  children: (close: () => void) => ReactNode;
}) => {
  const container = useContext(PopupContainer);
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal="trap-focus">
      <Popover.Trigger data-bmesh-toolbar-trigger="">{label}</Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner side="bottom" align="start" sideOffset={4} className="iw-popup">
          <Popover.Popup data-bmesh-toolbar-popover="">
            <header>
              <Popover.Title>{title}</Popover.Title>
              <Popover.Close>Close</Popover.Close>
            </header>
            {children(() => setOpen(false))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

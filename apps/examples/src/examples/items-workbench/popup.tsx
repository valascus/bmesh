import { Popover } from "@base-ui/react/popover";
import { useState, type ReactNode } from "react";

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
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal="trap-focus">
      <Popover.Trigger data-bmesh-toolbar-trigger="">{label}</Popover.Trigger>
      <Popover.Portal>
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

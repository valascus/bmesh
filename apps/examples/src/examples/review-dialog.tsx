import { Dialog } from "@base-ui/react/dialog";
import { useRef, useEffect, useState } from "react";
import { ColumnsExample } from "./columns";

/** Review fixture: the columns example inside a modal dialog of the app (Base UI, or native). */
export const ReviewDialogExample = () => {
  const native = new URLSearchParams(location.search).has("native");
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    if (native) ref.current?.showModal();
  }, [native]);
  if (native) {
    return (
      <dialog ref={ref} style={{ inlineSize: "95vw", blockSize: "90vh" }}>
        <button type="button">First of the app</button>
        <ColumnsExample />
      </dialog>
    );
  }
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Popup aria-label="App dialog" style={{ position: "fixed", inset: 10 }}>
          <button type="button">First of the app</button>
          <ColumnsExample />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

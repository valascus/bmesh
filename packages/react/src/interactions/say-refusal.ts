import { geometryOf, type GridApi } from "@bmesh/core";
import { gridOptionsOf } from "../hooks/grid-options";
import { frameAnnouncerClock } from "./announcer";
import { CAPTURE_PASSIVE, listen } from "./listen";
import { internalOf } from "../internal-api";

/**
 * Says why an act was refused after the user had chosen it: on the screen at its row until the next key or
 * press in the grid, as an alert to a screen reader (or to the `announcer` of the grid), and to the app.
 * What it shows is inside of the grid's root, and so are its listeners: both go with the grid.
 */
export const sayRefusal = <TRow>(
  api: GridApi<TRow>,
  actionId: string,
  rowId: string,
  reason: string,
): void => {
  internalOf(api)._emitWarning({
    kind: "action-failed",
    actionId,
    scope: "row",
    reason: "row-locked",
    message: reason,
  });

  const { getRowElement } = geometryOf<TRow, HTMLElement>(api);
  // The row may have left the screen meanwhile: any other says where the grid is.
  const own = getRowElement(rowId);
  const drawn = [own, ...api.getSnapshot().rowIdByIndex.map(getRowElement)].find(Boolean);
  const root = drawn?.closest<HTMLElement>(".bmesh-root");
  if (!root) return;
  const announcer = gridOptionsOf(api).get("announcer");
  if (typeof announcer === "function") announcer(reason, "action");

  // In the next frame: a confirm dialog hides the page from a screen reader until it is closed.
  frameAnnouncerClock.scheduleAfter(0, () => {
    root.querySelector(":scope > .bmesh-refusal")?.remove();
    const element = root.ownerDocument.createElement("div");
    element.className = "bmesh-refusal";
    // A region of its own: in the status line of the page a count that comes with new rows takes its place.
    if (announcer === undefined) element.role = "alert";
    element.textContent = reason;
    // Under the row, and always inside of the grid.
    const below = own ? own.getBoundingClientRect().bottom - root.getBoundingClientRect().top : 0;
    element.style.top = `clamp(0px, ${below}px, 100% - 4em)`;
    root.append(element);

    const close = (): void => {
      element.remove();
      stop();
    };
    const stop = listen(root, [
      ["keydown", close, true],
      ["pointerdown", close, true],
      ["wheel", close, CAPTURE_PASSIVE],
    ]);
  });
};

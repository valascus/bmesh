import { geometryOf, type GridApi } from "@bmesh/core";
import { gridOptionsOf } from "../hooks/grid-options";
import { createLiveRegion } from "./announcer";
import { CAPTURE_PASSIVE, listen } from "./listen";

/**
 * Says why an act was refused after the user had chosen it: on the screen at its row until the next key or
 * press in the grid, in the live region of the grid (or to its `announcer`), and to the app.
 * What it shows is inside of the grid's root, and so are its listeners: both go with the grid.
 */
export const sayRefusal = <TRow>(
  api: GridApi<TRow>,
  actionId: string,
  rowId: string,
  reason: string,
): void => {
  api._emitWarning({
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
  const doc = root.ownerDocument;

  const announcer = gridOptionsOf(api).get("announcer");
  if (typeof announcer === "function") announcer(reason, "action");
  else if (announcer !== false) {
    // A region of its own only finds the one that speaks for the page. In the next frame: a confirm
    // dialog hides the page from a screen reader until it is closed.
    const region = createLiveRegion();
    region.attach(doc.createElement("div"));
    region.say(reason, { defer: true });
    region.dispose();
  }

  root.querySelector(":scope > .bmesh-refusal")?.remove();
  const element = doc.createElement("div");
  element.className = "bmesh-refusal";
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
};

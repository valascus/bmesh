// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { keepFocus } from "./keep-focus";

afterEach(() => document.body.replaceChildren());

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("keepFocus", () => {
  /** On a busy computer a focus trap moves after the observer has already sent the focus on. */
  it.each(["the dialog", "its first control"])(
    "takes the focus back when a trap moves it to %s a moment later",
    async (where) => {
      const dialog = document.body.appendChild(document.createElement("div"));
      dialog.tabIndex = -1;
      const [first, gone, next] = ["Close", "Group by Region", "Group by Owner"].map((name) => {
        const button = dialog.appendChild(document.createElement("button"));
        button.textContent = name;
        return button;
      });
      const detach = keepFocus(dialog);
      gone!.focus();
      gone!.remove();
      await settle();
      expect(document.activeElement).toBe(next);

      (where === "the dialog" ? dialog : first!).focus();
      expect(document.activeElement).toBe(next);
      detach?.();
    },
  );
});

import { describe, expect, it } from "vitest";
import {
  cellEditingMessages,
  defaultMessages,
  draftMessages,
  fieldMessages,
  rowEditingMessages,
  shellMessages,
} from "./messages";
import { formatMessage, formatShellMessage } from "./resolve-message";

describe("the messages of the grid with its menus", () => {
  it("leave out what the editors say: a page with a column menu does not bundle it", () => {
    const editing = Object.keys({
      ...fieldMessages,
      ...cellEditingMessages,
      ...draftMessages,
      ...rowEditingMessages,
    });
    expect(editing.length).toBeGreaterThan(0);
    expect(Object.keys(shellMessages).filter((key) => editing.includes(key))).toEqual([]);
    expect(Object.keys(shellMessages).filter((key) => key.startsWith("editing."))).toEqual([]);
  });

  it("are the same texts as in the whole catalog, and an app can replace each", () => {
    expect(defaultMessages).toMatchObject(shellMessages);
    const own = { "bmesh.columns.title": "Colunas" };
    for (const messages of [undefined, own]) {
      expect(formatShellMessage(messages, "bmesh.columns.title", "en-GB")).toBe(
        formatMessage(messages, "bmesh.columns.title", "en-GB"),
      );
    }
    expect(formatShellMessage(own, "bmesh.columns.title", "en-GB")).toBe("Colunas");
  });
});

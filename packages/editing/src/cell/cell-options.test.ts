import { describe, expect, it } from "vitest";
import type { NormalizedColumn } from "@bmesh/core";
import { mountDrafts } from "../draft/draft.harness";
import { cellEditorOf, LocalText } from "./cell-values";

const column = (booleanLabels?: { true: string; false: string }): NormalizedColumn<object> => ({
  kind: "schema",
  id: "urgent",
  copyable: true,
  column: { id: "urgent", field: "urgent", type: "boolean" } as never,
  ...(booleanLabels ? { overlay: { id: "urgent", booleanLabels } } : {}),
});
const german = { "grid.yes": "Ja", "grid.no": "Nein" };
const labels = (editor: { options: readonly { label: string }[] } | undefined): string[] =>
  editor!.options.map(({ label }) => label);

it("the choice of an enum value called like an inherited property is its text", () => {
  const status: NormalizedColumn<object> = {
    kind: "schema",
    id: "status",
    copyable: true,
    column: {
      id: "status",
      field: "status",
      type: "enum",
      values: ["open", "constructor"],
    } as never,
    overlay: { id: "status", enumLabels: { open: "Open" } },
  };
  expect(labels(cellEditorOf(status))).toEqual(["Open", "constructor"]);
});

describe("the choices of a boolean column", () => {
  it("T-I18N-01 are the words of the grid", () => {
    expect(labels(cellEditorOf(column()))).toEqual(["Yes", "No"]);
    const editor = cellEditorOf(column(), {}, german)!;
    expect(labels(editor)).toEqual(["Ja", "Nein"]);
    const ctx = { locale: "de-DE", messages: german, now: () => 0 };
    expect(editor.seed(true, ctx)).toBe("Ja");
    expect(editor.format(false, {}, ctx)).toBe("Nein");
    expect(editor.read(new LocalText("Ja", "de-DE"), ctx)).toEqual({ ok: true, value: true });
  });

  it("are the labels of the column before that", () => {
    const own = { true: "Dringend", false: "Normal" };
    expect(labels(cellEditorOf(column(own), {}, german))).toEqual(["Dringend", "Normal"]);
  });

  it("follow `setMessages` in new items", async () => {
    const t = await mountDrafts();
    t.add();
    const shown = () => labels(t.session.getView().columns.find(({ id }) => id === "urgent"));
    expect(shown()).toEqual(["Yes", "No"]);
    t.api.setMessages(german);
    expect(shown()).toEqual(["Ja", "Nein"]);
  });
});

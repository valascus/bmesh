import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as core from "@bmesh/core";
import { cellMessage, draftMessage, fieldMessage, rowMessage } from "./messages";

const { cellEditingMessages, defaultMessages, draftMessages, fieldMessages, rowEditingMessages } =
  core;
const parts = {
  cell: [cellMessage, { ...fieldMessages, ...cellEditingMessages }],
  draft: [draftMessage, { ...fieldMessages, ...draftMessages }],
  field: [fieldMessage, fieldMessages],
  row: [rowMessage, { ...fieldMessages, ...draftMessages, ...rowEditingMessages }],
} as const;

describe("T-ED-34 the texts of editing in four parts (DV-12-62)", () => {
  it("every text of `editing.` is in exactly one part, and is the text of the whole catalog", () => {
    const all = Object.keys(defaultMessages).filter((key) => key.startsWith("editing."));
    const own = [fieldMessages, cellEditingMessages, draftMessages, rowEditingMessages].flatMap(
      (part) => Object.keys(part),
    );
    expect([...own].sort()).toEqual(all.sort());
  });

  it("a translation of the app is used for every key of each part", () => {
    for (const [name, [say, defaults]] of Object.entries(parts)) {
      for (const key of Object.keys(defaults)) {
        const messages = { [key]: `<${key}>` } as core.BMeshMessages;
        const text = (say as typeof cellMessage)(
          key as never,
          {},
          { locale: "pt-PT", messages },
          2,
        );
        expect(text, `${name} ${key}`).toBe(`<${key}>`);
        expect((say as typeof cellMessage)(key as never, {}, { locale: "pt-PT" }, 2)).not.toBe(key);
      }
    }
  });

  it("each source file asks a part for a key that the part has", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? files(join(dir, entry.name))
          : /(?<!test)\.tsx?$/.test(entry.name)
            ? [join(dir, entry.name)]
            : [],
      );
    const missing: string[] = [];
    let found = 0;
    for (const file of files(join(process.cwd(), "packages/editing/src"))) {
      const text = readFileSync(file, "utf8");
      const used = [...text.matchAll(/"(editing\.[A-Za-z.]+)"/g)].map(([, key]) => key!);
      const says = (["cell", "draft", "field", "row"] as const).filter((part) =>
        text.includes(`${part}Message`),
      );
      if (file.endsWith("messages.ts") || says.length === 0) continue;
      for (const key of used) {
        found += 1;
        if (!says.some((part) => key in parts[part][1])) missing.push(`${file}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
    expect(found).toBeGreaterThan(25);
  });
});

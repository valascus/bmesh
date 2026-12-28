import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it.each([
  ["form-rows.md", "row-mode-docs.tsx"],
  ["editing.md", "cell-editing-docs.tsx"],
])("the example of the docs page %s is the file %s that is type-checked here", (page, example) => {
  const read = (file: string): string =>
    readFileSync(join(process.cwd(), "apps", file), "utf8")
      .replaceAll("\r\n", "\n")
      .trim();
  expect(read(`docs/src/content/docs/${page}`)).toContain(
    `\`\`\`tsx\n${read(`examples/src/examples/${example}`)}\n\`\`\``,
  );
});

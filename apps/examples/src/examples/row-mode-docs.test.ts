import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("the example of the docs is the file that is type-checked here", () => {
  const read = (file: string): string =>
    readFileSync(join(process.cwd(), "apps", file), "utf8")
      .replaceAll("\r\n", "\n")
      .trim();
  const page = read("docs/src/content/docs/editing.md");
  expect(page).toContain(`\`\`\`tsx\n${read("examples/src/examples/row-mode-docs.tsx")}\n\`\`\``);
});

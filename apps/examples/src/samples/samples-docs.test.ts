/**
 * The pages of the docs and the READMEs show the samples word for word: each block is the file that is
 * type-checked and that `bmesh-samples.spec.ts` runs in a browser.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const read = (file: string): string =>
  readFileSync(join(process.cwd(), file), "utf8").replaceAll("\r\n", "\n").trim();

const docs = "apps/docs/src/content/docs";
const shownIn: Record<string, readonly string[]> = {
  "local-rows": [`${docs}/getting-started.md`, "README.md", "packages/react/README.md"],
  server: [`${docs}/server-data.md`, "packages/adapter-kit/README.md"],
  grouped: [`${docs}/select-and-total.md`, "packages/base-ui/README.md"],
  editable: [`${docs}/edit-a-cell.md`, "packages/editing/README.md"],
  "column-groups": [`${docs}/columns.md`],
  everything: [`${docs}/everything-together.md`, "packages/base-ui/README.md"],
};

it("every sample is shown somewhere", () => {
  const files = readdirSync(join(process.cwd(), "apps/examples/src/samples"));
  expect(files.filter((file) => file.endsWith(".tsx")).sort()).toEqual(
    Object.keys(shownIn)
      .map((name) => `${name}.tsx`)
      .sort(),
  );
});

it.each(
  Object.entries(shownIn).flatMap(([name, pages]) => pages.map((page) => [name, page] as const)),
)("the sample %s is shown word for word in %s", (name, page) => {
  const code = read(`apps/examples/src/samples/${name}.tsx`);
  expect(read(page)).toContain(`\`\`\`tsx\n${code}\n\`\`\``);
});

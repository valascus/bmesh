/**
 * A browser sorts rules by what their last part names, and asks an element only for the rules under its own
 * names. Of a `:where()` or `:is()` with a list it cannot tell the name (Chromium), so every element of the page
 * is asked. Twenty such rules made the opening of a group 13% slower. Written apart they mean the same.
 */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const here = import.meta.dirname;
const files = readdirSync(here).filter((name) => name.endsWith(".css"));

/** Cuts at a separator that is in no bracket and no quotes. */
const cut = (text: string, separators: string): string[] => {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (const char of text) {
    if (quote !== "") quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'") quote = char;
    else if ("([".includes(char)) depth += 1;
    else if (")]".includes(char)) depth -= 1;
    if (depth === 0 && quote === "" && separators.includes(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter((part) => part !== "");
};

/** Whether the last part of a selector is a list, so that no name tells what it is about. */
const hidden = (selector: string): boolean => {
  const last = cut(selector, " \n>+~").at(-1) ?? "";
  if (!/^:(?:where|is)\(/.test(last)) return false;
  let depth = 0;
  const end = [...last].findIndex((char) => {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    return char === ")" && depth === 0;
  });
  const inner = last.slice(last.indexOf("(") + 1, end);
  const targets = cut(inner, ",");
  return targets.length > 1 || hidden(targets[0] ?? "");
};

describe("theme rules that a browser can sort", () => {
  it("knows the slow form", () => {
    expect(hidden(":where(.a, .b)")).toBe(true);
    expect(hidden(":where(.root :is([data-a], [data-b]))")).toBe(true);
    expect(hidden(":where(:is(.a, .b) button)")).toBe(false);
    expect(hidden(":where(.a button:not(.b, .c))")).toBe(false);
    expect(hidden(":where(.a):has(.b, .c)")).toBe(false);
  });

  it.each(files)("%s names one target in each selector", (file) => {
    const selectors: string[] = [];
    postcss.parse(readFileSync(resolve(here, file), "utf8")).walkRules((rule) => {
      // One that only holds other rules is not asked by itself.
      if (rule.nodes.some(({ type }) => type === "decl"))
        selectors.push(...cut(rule.selector, ","));
    });
    expect(selectors.filter(hidden)).toEqual([]);
  });
});

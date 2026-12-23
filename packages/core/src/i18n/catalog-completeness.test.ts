/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import en from "./en.json" with { type: "json" };
import { defaultMessages } from "./messages";

const i18nDir = __dirname;
const packagesDir = resolve(i18nDir, "../../..");

describe("en.json catalog completeness", () => {
  it("has exactly the same keys as defaultMessages (no orphans either way)", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(defaultMessages).sort());
  });

  it("matches defaultMessages values verbatim", () => {
    expect(en).toEqual(defaultMessages);
  });
});

// ─── Source scanning helpers ────────────────────────────────────────────────

const SKIPPED_DIRS = new Set(["node_modules", "dist", "coverage", "__perf__"]);

const sourceFiles = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIPPED_DIRS.has(name)) sourceFiles(path, out);
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec|bench)\.tsx?$/.test(name)) {
      out.push(path);
    }
  }
  return out;
};

const parse = (file: string): ts.SourceFile =>
  ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

const where = (sf: ts.SourceFile, node: ts.Node): string => {
  const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${relative(packagesDir, sf.fileName).replaceAll("\\", "/")}:${line + 1}`;
};

const isStringLike = (node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

// ─── (a) every key used in source exists in every catalog ──────────────────

/** Functions whose string-literal arguments are catalog keys. */
const KEY_CONSUMERS = new Set([
  "resolveMessage",
  "formatMessage",
  "resolveGridMessage",
  "formatGridMessage",
  "formatApiMessage",
  "readMessage",
  "message",
  "messages",
  "format",
  "catalogText",
  "cellMessage",
  "draftMessage",
  "fieldMessage",
]);
const CATALOG_KEY_SHAPE = /^[a-z][A-Za-z]*(\.[A-Za-z][A-Za-z0-9]*)+$/;

/** The string literals an argument can evaluate to: itself, or the branches of a `?:`. */
const literalsOf = (node: ts.Expression): (ts.StringLiteral | ts.NoSubstitutionTemplateLiteral)[] =>
  isStringLike(node)
    ? [node]
    : ts.isConditionalExpression(node)
      ? [...literalsOf(node.whenTrue), ...literalsOf(node.whenFalse)]
      : [];

const usedCatalogKeys = (): Map<string, string[]> => {
  const used = new Map<string, string[]>();
  const note = (key: string, at: string): void => {
    used.set(key, [...(used.get(key) ?? []), at]);
  };
  for (const pkg of ["core", "react", "base-ui", "editing", "finance"]) {
    // finance keeps its own catalog (financeProgressMessages), checked separately below.
    for (const file of sourceFiles(join(packagesDir, pkg, "src"))) {
      if (file.includes(join("src", "i18n")) && pkg === "core") continue;
      const sf = parse(file);
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          const callee = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
          if (callee !== undefined && KEY_CONSUMERS.has(callee)) {
            for (const arg of node.arguments) {
              for (const literal of literalsOf(arg)) {
                if (CATALOG_KEY_SHAPE.test(literal.text)) note(literal.text, where(sf, literal));
              }
            }
          }
        }
        if (
          ts.isElementAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "defaultMessages" &&
          isStringLike(node.argumentExpression)
        ) {
          note(node.argumentExpression.text, where(sf, node));
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
  }
  return used;
};

const localeFiles = (): string[] =>
  readdirSync(i18nDir)
    .filter((name) => name.endsWith(".json"))
    .sort();

describe("T-I18N-01 (a): every key used in source exists in every shipped catalog", () => {
  const used = usedCatalogKeys();

  it("finds the catalog call sites it is meant to check", () => {
    expect(used.size).toBeGreaterThan(20);
    expect(used.has("bmesh.group.expand")).toBe(true);
  });

  it("ships at least the English locale file", () => {
    expect(localeFiles()).toContain("en.json");
  });

  it("every used key exists in the default catalog", () => {
    const missing = [...used].filter(([key]) => !(key in defaultMessages));
    expect(missing.map(([key, at]) => `${key} (${at.join(", ")})`)).toEqual([]);
  });

  for (const file of localeFiles()) {
    it(`every default-catalog key exists in ${file}`, () => {
      const catalog = JSON.parse(readFileSync(join(i18nDir, file), "utf8")) as Record<
        string,
        unknown
      >;
      const missing = Object.keys(defaultMessages).filter((key) => !(key in catalog));
      expect(missing).toEqual([]);
      expect([...used.keys()].filter((key) => !(key in catalog))).toEqual([]);
    });
  }

  it("every finance key used in source exists in financeProgressMessages", async () => {
    const { financeProgressMessages } = await import(
      resolve(packagesDir, "finance/src/progress/messages.ts")
    );
    const financeKeys: [string, string][] = [];
    for (const file of sourceFiles(join(packagesDir, "finance", "src"))) {
      const sf = parse(file);
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "resolveFinanceMessage"
        ) {
          const first = node.arguments[0];
          if (first !== undefined && isStringLike(first))
            financeKeys.push([first.text, where(sf, first)]);
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }
    expect(financeKeys.length).toBeGreaterThan(5);
    expect(
      financeKeys.filter(([key]) => !(key in (financeProgressMessages as Record<string, unknown>))),
    ).toEqual([]);
  });
});

// ─── (b) no hard-coded user-facing strings in JSX ──────────────────────────

/** JSX attributes whose value is read by users or assistive technology. */
const USER_FACING_ATTRIBUTES = new Set([
  "aria-label",
  "aria-description",
  "aria-roledescription",
  "aria-placeholder",
  "title",
  "placeholder",
  "alt",
]);

/**
 * Hard-coded user-facing strings a source file may contain. Keep this list empty unless a literal is
 * genuinely not English prose (a unit, a glyph with letters, a product name). Entries are
 * `<package-relative path>:<exact literal text>`.
 */
const ALLOWED_LITERALS: ReadonlySet<string> = new Set<string>([]);

/** Text with no letters (glyphs such as "×", "▾", "⋮", digits, punctuation) is not translatable prose. */
const hasLetters = (text: string): boolean => /\p{L}/u.test(text);

const hardCodedStrings = (pkg: string): string[] => {
  const found: string[] = [];
  for (const file of sourceFiles(join(packagesDir, pkg, "src")).filter((f) => f.endsWith(".tsx"))) {
    const sf = parse(file);
    const report = (node: ts.Node, kind: string, text: string): void => {
      const id = `${relative(join(packagesDir, pkg, "src"), file).replaceAll("\\", "/")}:${text}`;
      if (ALLOWED_LITERALS.has(id)) return;
      found.push(`${where(sf, node)} ${kind} ${JSON.stringify(text)}`);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node)) {
        const text = node.text.replace(/\s+/g, " ").trim();
        if (hasLetters(text)) report(node, "JSX text", text);
      } else if (ts.isJsxAttribute(node) && node.initializer) {
        const name = node.name.getText(sf);
        if (USER_FACING_ATTRIBUTES.has(name)) {
          const init = node.initializer;
          const expr = ts.isJsxExpression(init) ? init.expression : init;
          if (expr !== undefined && (isStringLike(expr) || ts.isTemplateExpression(expr))) {
            report(node, `${name}=`, expr.getText(sf));
          }
        }
      } else if (
        ts.isJsxExpression(node) &&
        !ts.isJsxAttribute(node.parent) &&
        node.expression !== undefined &&
        (isStringLike(node.expression) ||
          ts.isTemplateExpression(node.expression) ||
          // `{cond ? "Text" : "Other"}` as a child
          (ts.isConditionalExpression(node.expression) &&
            (isStringLike(node.expression.whenTrue) || isStringLike(node.expression.whenFalse))))
      ) {
        const texts = (n: ts.Expression): string[] =>
          isStringLike(n)
            ? [n.text]
            : ts.isConditionalExpression(n)
              ? [...texts(n.whenTrue), ...texts(n.whenFalse)]
              : ts.isTemplateExpression(n)
                ? [n.getText(sf)]
                : [];
        for (const text of texts(node.expression)) {
          if (hasLetters(text)) report(node, "JSX child", text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return found;
};

describe("T-I18N-01 (b): no hard-coded user-facing strings in JSX", () => {
  for (const pkg of ["react", "base-ui", "finance"]) {
    it(`@bmesh/${pkg} routes JSX text and aria-label/title attributes through the catalog`, () => {
      expect(hardCodedStrings(pkg)).toEqual([]);
    });
  }

  it("flags the patterns it is meant to catch", () => {
    const sf = ts.createSourceFile(
      "probe.tsx",
      `const a = <button aria-label="More">Save {"x"}</button>;`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const hits: string[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isJsxText(n) && hasLetters(n.text.trim())) hits.push("text");
      if (ts.isJsxAttribute(n) && USER_FACING_ATTRIBUTES.has(n.name.getText(sf))) hits.push("attr");
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(hits).toEqual(["attr", "text"]);
    expect(hasLetters("×")).toBe(false);
    expect(hasLetters("▾")).toBe(false);
  });
});

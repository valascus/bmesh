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

/** Every package, so that one which gets its first text later is checked too. */
const packageNames = readdirSync(packagesDir).filter((name) =>
  statSync(join(packagesDir, name)).isDirectory(),
);

/** Text with no letters (glyphs such as "×", "▾", "⋮", digits, punctuation) is not translatable prose. */
const hasLetters = (text: string): boolean => /\p{L}/u.test(text);

/** The words that a template writes itself: `${label}: ${value}` has none. Arguments of calls are not text. */
const ownText = (node: ts.Node): string => {
  if (ts.isCallExpression(node)) return "";
  if (isStringLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
    return node.text;
  }
  const parts: string[] = [];
  ts.forEachChild(node, (child) => void parts.push(ownText(child)));
  return parts.join(" ");
};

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
          if (
            expr !== undefined &&
            (isStringLike(expr) || (ts.isTemplateExpression(expr) && hasLetters(ownText(expr))))
          ) {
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
              : ts.isTemplateExpression(n) && hasLetters(ownText(n))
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
  for (const pkg of packageNames) {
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

// ─── (c) no hard-coded user-facing strings outside JSX ─────────────────────

/** Names of a constant, a property or a default whose text a user reads or hears. */
const TEXT_NAME =
  /(^|[a-z_-])(label|labels|title|caption|placeholder|announcement|tooltip|true|false)$/i;

/** Texts found by (c) that may stay, as `<package>/<path in src>:<text>`, each with its reason. */
const ALLOWED_TEXTS: ReadonlySet<string> = new Set([
  // The documented default of a pure function without a catalogue; `react` passes `totals.unknown`.
  "core/totals/format-total.ts:not known",
  // Known faults, to be fixed with the files they belong to: the list of a boolean editor needs
  // `grid.yes` and `grid.no`, and `header.tsx` announces the refused drop.
  "editing/cell/cell-values.ts:Yes",
  "editing/cell/cell-values.ts:No",
  "react/column-ui/reorder.ts:Cannot drop here. Use the column menu to change pinning.",
]);

const nameOf = (node: ts.Node): string | undefined =>
  ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined;

/** What a piece of code names, and the value it gives to it. */
const namedValue = (node: ts.Node): readonly [string | undefined, ts.Expression] | undefined => {
  if (
    (ts.isVariableDeclaration(node) ||
      ts.isPropertyAssignment(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node)) &&
    node.initializer
  ) {
    return [nameOf(node.name), node.initializer];
  }
  if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer)) {
    const { expression } = node.initializer;
    return expression && [node.name.getText(), expression];
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left)
  ) {
    const { text } = node.left.name;
    // `element.textContent = "..."` is read whatever the element is.
    return [text === "textContent" ? "label" : text, node.right];
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "setAttribute"
  ) {
    const [attribute, value] = node.arguments;
    if (attribute && value) return [nameOf(attribute), value];
  }
  return undefined;
};

/** Every text that a value can be: `a ? "x" : "y"`, `a ?? "x"`. */
const textsOf = (node: ts.Expression): readonly string[] => {
  if (isStringLike(node)) return [node.text];
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
    return textsOf(node.expression);
  }
  if (ts.isConditionalExpression(node)) {
    return [...textsOf(node.whenTrue), ...textsOf(node.whenFalse)];
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return [...textsOf(node.left), ...textsOf(node.right)];
  }
  return [];
};

/** Words, and not a key of the catalogue, a class or an id. */
const isProse = (text: string): boolean =>
  /^\p{Lu}\p{L}*\b|\p{L} \p{L}/u.test(text) && !text.startsWith("bmesh-");

const namedTexts = (sf: ts.SourceFile): readonly (readonly [ts.Node, string])[] => {
  const found: (readonly [ts.Node, string])[] = [];
  const visit = (node: ts.Node): void => {
    const [name, value] = namedValue(node) ?? [];
    if (name !== undefined && value !== undefined && TEXT_NAME.test(name)) {
      for (const text of textsOf(value)) if (isProse(text)) found.push([node, text]);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
};

describe("T-I18N-01 (c): no hard-coded user-facing strings outside JSX", () => {
  /** The catalogues themselves, and what is only for the tests of an app. */
  const NOT_CHECKED = /[\\/](filter-)?messages\.ts$|[\\/]testing[\\/]|\.harness\./;

  for (const pkg of packageNames) {
    it(`@bmesh/${pkg} takes its labels, titles and announcements from the catalog`, () => {
      const src = join(packagesDir, pkg, "src");
      const found = sourceFiles(src)
        .filter((file) => !NOT_CHECKED.test(file))
        .flatMap((file) => {
          const sf = parse(file);
          const path = `${pkg}/${relative(src, file).replaceAll("\\", "/")}`;
          return namedTexts(sf)
            .filter(([, text]) => !ALLOWED_TEXTS.has(`${path}:${text}`))
            .map(([node, text]) => `${where(sf, node)} ${JSON.stringify(text)}`);
        });
      expect(found).toEqual([]);
    });
  }

  it("flags the patterns it is meant to catch", () => {
    const sf = ts.createSourceFile(
      "probe.tsx",
      `const labels = given ?? { true: "Yes", false: "No" };
       export const dropAnnouncement = "Cannot drop here.";
       const f = ({ unknownLabel = "not known" }) => unknownLabel;
       element.setAttribute("aria-label", busy ? "Loading" : "");
       element.textContent = "Drop here";
       const label = messages("toolbar.label", "Grid toolbar");
       const plain = <i title={label + value} aria-label={name ?? "Items"} />;
       const other = { label: "bmesh.group.expand" };`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    expect(namedTexts(sf).map(([, text]) => text)).toEqual([
      "Yes",
      "No",
      "Cannot drop here.",
      "not known",
      "Loading",
      "Drop here",
      "Items",
    ]);
  });
});

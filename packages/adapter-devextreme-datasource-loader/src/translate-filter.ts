import { Operator, type FilterExpr, type Predicate } from "@bmesh/core";
import type { LoadFilter } from "./load-options";

/**
 * Thrown when a filter cannot be expressed in the target loadOptions dialect. Callers that must fail
 * closed (INV-5) catch it and turn it into a `validation` error before any request is sent.
 */
export class FilterTranslationError extends Error {
  readonly code: string;
  readonly node: unknown;

  constructor(message: string, options: { readonly code?: string; readonly node?: unknown } = {}) {
    super(message);
    this.name = "FilterTranslationError";
    this.code = options.code ?? "unsupported";
    this.node = options.node;
  }
}

/** Context handed to {@link LoadFilterDialect.lowerNode}. */
export interface LoadFilterLoweringContext {
  /** Translate a child node with this same dialect (hook included). `undefined` = the child has no effect. */
  readonly translate: (node: FilterExpr<unknown>) => LoadFilter | undefined;
  /** The dialect's default translation of the current node (operator table, combinators, `"!"`). */
  readonly fallback: () => LoadFilter | undefined;
}

/**
 * A server dialect of the DevExtreme loadOptions filter DSL. Generic: it carries no server specifics, only
 * which operator tokens the server accepts and an optional per-node lowering hook for anything else.
 */
export interface LoadFilterDialect {
  /** Core operator (or extension operator string) → wire token. An operator absent here is unsupported. */
  readonly operators: Readonly<Record<string, string>>;
  /** Whether the server accepts unary `["!", expr]`. Default true. */
  readonly unaryNot?: boolean;
  /**
   * Optional per-node lowering. Return the wire filter for `node` (or `undefined` for "no effect"), or call
   * `ctx.fallback()` to use the default translation. May throw {@link FilterTranslationError}.
   */
  readonly lowerNode?: (
    node: FilterExpr<unknown>,
    ctx: LoadFilterLoweringContext,
  ) => LoadFilter | undefined;
}

/**
 * Operator → DevExtreme loadOptions token. Mirrors the fixture's reverse
 * translator (`@bmesh/core/testing` `operatorByLoadToken`): the supported set is
 * `= <> > >= < <= contains startswith endswith` plus the null forms below.
 * Operators outside this set (Between, In, NotIn) are intentionally absent so the
 * adapter only advertises what the loadOptions DSL can round-trip.
 */
const defaultOperatorTokens: Readonly<Record<string, string>> = {
  [Operator.Eq]: "=",
  [Operator.Neq]: "<>",
  [Operator.Gt]: ">",
  [Operator.Gte]: ">=",
  [Operator.Lt]: "<",
  [Operator.Lte]: "<=",
  [Operator.Contains]: "contains",
  [Operator.StartsWith]: "startswith",
  [Operator.EndsWith]: "endswith",
};

/** The stock DevExtreme.AspNet.Data dialect used when no dialect is given. */
export const defaultLoadFilterDialect: LoadFilterDialect = {
  operators: defaultOperatorTokens,
  unaryNot: true,
};

const translatePredicate = <TRow>(
  predicate: Predicate<TRow>,
  dialect: LoadFilterDialect,
): LoadFilter => {
  const selector = String(predicate.field);
  if (predicate.op === Operator.IsNull) {
    return [selector, "=", null];
  }
  if (predicate.op === Operator.IsNotNull) {
    return [selector, "<>", null];
  }
  const token = dialect.operators[predicate.op];
  if (token === undefined) {
    throw new FilterTranslationError(`Unsupported loadOptions filter operator "${predicate.op}".`, {
      code: "unsupported-operator",
      node: predicate,
    });
  }
  return [selector, token, predicate.value ?? null];
};

/** Interleave `separator` between operands: `[a, "and", b, "and", c]`; one operand is returned unwrapped. */
export const joinLoadFilters = (
  operands: readonly (LoadFilter | undefined)[],
  separator: "and" | "or",
): LoadFilter | undefined => {
  const present = operands.filter((operand): operand is LoadFilter => operand !== undefined);
  if (present.length === 0) {
    return undefined;
  }
  if (present.length === 1) {
    return present[0];
  }
  return present.flatMap((child, index) =>
    index === 0 ? [child] : [separator, child],
  ) as LoadFilter;
};

const translateWith = (
  filter: FilterExpr<unknown>,
  dialect: LoadFilterDialect,
): LoadFilter | undefined => {
  const translate = (node: FilterExpr<unknown>): LoadFilter | undefined =>
    translateWith(node, dialect);
  const fallback = (): LoadFilter | undefined => {
    switch (filter.kind) {
      case "predicate":
        return translatePredicate(filter.predicate, dialect);
      case "and":
      case "or":
        // Drop no-op children (themselves empty groups) before combining, so an
        // and/or with no effective members collapses to a no-op rather than an
        // invalid empty/sparse combinator array.
        return joinLoadFilters(filter.children.map(translate), filter.kind);
      case "not": {
        const child = translate(filter.child);
        if (child === undefined) {
          return undefined;
        }
        if (dialect.unaryNot === false) {
          throw new FilterTranslationError(
            `Unary "!" is not supported by this loadOptions dialect.`,
            {
              code: "unsupported-not",
              node: filter,
            },
          );
        }
        return ["!", child];
      }
      case "false":
      case "id-in":
        // Selection-only nodes (master plan §7.1); the default dialect has no id selector to lower them onto.
        throw new FilterTranslationError(`Unsupported loadOptions filter node "${filter.kind}".`, {
          code: "unsupported-node",
          node: filter,
        });
    }
  };
  return dialect.lowerNode ? dialect.lowerNode(filter, { translate, fallback }) : fallback();
};

/**
 * Translate a core {@link FilterExpr} into the DevExtreme loadOptions array filter
 * DSL: binary `[selector, token, value]`, combinator arrays
 * `[expr, "and"|"or", expr, ...]`, and the unary `["!", expr]` for negation.
 * Returns `undefined` for a filter that has no effect — an empty `and`/`or`
 * group, or a `not` wrapping such a group — so callers can omit `loadOptions.filter`.
 * Throws {@link FilterTranslationError} for anything `dialect` cannot express.
 */
export const translateFilter = <TRow>(
  filter: FilterExpr<TRow>,
  dialect: LoadFilterDialect = defaultLoadFilterDialect,
): LoadFilter | undefined => translateWith(filter as FilterExpr<unknown>, dialect);

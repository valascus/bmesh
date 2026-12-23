import { assertJsonFilter, UnsupportedQueryError } from "@bmesh/adapter-kit";
import { Operator, type FilterExpr, type Predicate } from "@bmesh/core";
import type { LoadFilter } from "./load-options";

/**
 * Thrown when a filter cannot be expressed in the target loadOptions dialect. Callers that must fail
 * closed (INV-5) catch it and turn it into a `validation` error before any request is sent.
 */
export class FilterTranslationError extends UnsupportedQueryError {
  readonly code: string;

  constructor(message: string, options: { readonly code?: string; readonly node?: unknown } = {}) {
    super(message, options.node);
    this.name = "FilterTranslationError";
    this.code = options.code ?? "unsupported";
  }
}

/**
 * The result of lowering one node: a wire filter, or a constant of the TRUE/FALSE lattice (INV-5).
 * `true` = no restriction (matches every row), `false` = matches no row. Constants are propagated through
 * `and`/`or`/`not` and are only materialised at the top: TRUE becomes "no filter", FALSE becomes the
 * dialect's {@link LoadFilterDialect.neverMatches} predicate (or a fail-closed error when it has none).
 * A TRUE child is never silently dropped from an `or` (that would narrow it) and a FALSE child is never
 * dropped from an `and` (that would widen it).
 */
export type LoweredLoadFilter = LoadFilter | boolean;

/** Context handed to {@link LoadFilterDialect.lowerNode}. */
export interface LoadFilterLoweringContext {
  /** Translate a child node with this same dialect (hook included). */
  readonly translate: (node: FilterExpr<unknown>) => LoweredLoadFilter;
  /** The dialect's default translation of the current node (operator table, combinators, `"!"`). */
  readonly fallback: () => LoweredLoadFilter;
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
   * A wire predicate that matches no row, used to materialise a top-level FALSE (`or []`, `not(and [])`,
   * `{ kind: "false" }`, …). Without it a FALSE filter fails closed with `code: "unsatisfiable"`.
   */
  readonly neverMatches?: LoadFilter;
  /**
   * Optional per-node lowering. Return the wire filter for `node` (or a TRUE/FALSE constant), or call
   * `ctx.fallback()` to use the default translation. May throw {@link FilterTranslationError}.
   */
  readonly lowerNode?: (
    node: FilterExpr<unknown>,
    ctx: LoadFilterLoweringContext,
  ) => LoweredLoadFilter;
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

/** What the stock dialect can say of a column. */
export const defaultLoadOperators: ReadonlySet<string> = new Set([
  ...Object.keys(defaultOperatorTokens),
  Operator.IsNull,
  Operator.IsNotNull,
]);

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
  assertJsonFilter({ kind: "predicate", predicate });
  return [selector, token, predicate.value];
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

/**
 * Combine lowered operands under the TRUE/FALSE lattice: `and` with any FALSE is FALSE, `and` of nothing is
 * TRUE; `or` with any TRUE is TRUE, `or` of nothing is FALSE. The neutral constant is dropped.
 */
export const combineLoweredFilters = (
  operands: readonly LoweredLoadFilter[],
  combinator: "and" | "or",
): LoweredLoadFilter => {
  const absorbing = combinator === "or";
  if (operands.includes(absorbing)) {
    return absorbing;
  }
  const present = operands.filter((operand): operand is LoadFilter => typeof operand !== "boolean");
  return joinLoadFilters(present, combinator) ?? !absorbing;
};

const translateWith = (
  filter: FilterExpr<unknown>,
  dialect: LoadFilterDialect,
): LoweredLoadFilter => {
  const translate = (node: FilterExpr<unknown>): LoweredLoadFilter => translateWith(node, dialect);
  const fallback = (): LoweredLoadFilter => {
    switch (filter.kind) {
      case "predicate":
        return translatePredicate(filter.predicate, dialect);
      case "and":
      case "or":
        return combineLoweredFilters(filter.children.map(translate), filter.kind);
      case "not": {
        const child = translate(filter.child);
        if (typeof child === "boolean") {
          return !child;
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
        return false;
      default:
        // `id-in`: the default dialect has no id selector to lower it onto. And any kind that a later
        // version of the grid may send: refused, or the answer would have other rows than were asked for.
        throw new FilterTranslationError(`Unsupported loadOptions filter node "${filter.kind}".`, {
          code: "unsupported-node",
          node: filter,
        });
    }
  };
  return dialect.lowerNode ? dialect.lowerNode(filter, { translate, fallback }) : fallback();
};

/**
 * Materialise a lowered top-level result: TRUE → `undefined` (no filter), FALSE → the dialect's
 * never-matching predicate, or a fail-closed {@link FilterTranslationError} when the dialect has none.
 */
export const materializeLoweredFilter = (
  lowered: LoweredLoadFilter,
  dialect: LoadFilterDialect = defaultLoadFilterDialect,
): LoadFilter | undefined => {
  if (lowered === true) {
    return undefined;
  }
  if (lowered === false) {
    if (dialect.neverMatches === undefined) {
      throw new FilterTranslationError(
        "The filter matches no row and this loadOptions dialect cannot express that.",
        { code: "unsatisfiable" },
      );
    }
    return dialect.neverMatches;
  }
  return lowered;
};

/**
 * Translate a core {@link FilterExpr} into the DevExtreme loadOptions array filter
 * DSL: binary `[selector, token, value]`, combinator arrays
 * `[expr, "and"|"or", expr, ...]`, and the unary `["!", expr]` for negation.
 * Constants follow the TRUE/FALSE lattice ({@link LoweredLoadFilter}): `undefined` is
 * returned only for a filter that is TRUE as a whole (e.g. `and []`), so callers can omit
 * `loadOptions.filter`; a FALSE filter (e.g. `or []`) lowers to `dialect.neverMatches`.
 * Throws {@link FilterTranslationError} for anything `dialect` cannot express.
 */
export const translateFilter = <TRow>(
  filter: FilterExpr<TRow>,
  dialect: LoadFilterDialect = defaultLoadFilterDialect,
): LoadFilter | undefined =>
  materializeLoweredFilter(translateWith(filter as FilterExpr<unknown>, dialect), dialect);

import type { ColumnType } from "../columns/column-def";

export const Operator = {
  Eq: "eq",
  Neq: "neq",
  Gt: "gt",
  Gte: "gte",
  Lt: "lt",
  Lte: "lte",
  Between: "between",
  In: "in",
  NotIn: "notIn",
  Contains: "contains",
  StartsWith: "startsWith",
  EndsWith: "endsWith",
  IsNull: "isNull",
  IsNotNull: "isNotNull",
} as const;

export type Operator = (typeof Operator)[keyof typeof Operator];

export const allOperators = Object.values(Operator);

const equality = [
  Operator.Eq,
  Operator.Neq,
  Operator.In,
  Operator.NotIn,
  Operator.IsNull,
  Operator.IsNotNull,
] as const;
const comparable = [
  ...equality,
  Operator.Gt,
  Operator.Gte,
  Operator.Lt,
  Operator.Lte,
  Operator.Between,
] as const;

export const validOperatorsByColumnType = {
  number: comparable,
  currency: comparable,
  date: comparable,
  // Empty-string predicates intentionally match every non-null string, following JS string semantics.
  // Nullish predicate values do not match.
  string: [...equality, Operator.Contains, Operator.StartsWith, Operator.EndsWith],
  boolean: [Operator.Eq, Operator.Neq, Operator.IsNull, Operator.IsNotNull],
  enum: equality,
  actions: [] as readonly Operator[],
  custom: allOperators,
} satisfies Record<ColumnType, readonly Operator[]>;

export const isOperatorValidForColumnType = (type: ColumnType, operator: Operator): boolean =>
  (validOperatorsByColumnType[type] as readonly Operator[]).includes(operator);

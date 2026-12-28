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

const equality = ["eq", "neq", "in", "notIn", "isNull", "isNotNull"] as const;
const comparable = [...equality, "gt", "gte", "lt", "lte", "between"] as const;

export const validOperatorsByColumnType = {
  number: comparable,
  currency: comparable,
  date: comparable,
  // Empty-string predicates intentionally match every non-null string, following JS string semantics.
  // Nullish predicate values do not match.
  string: [...equality, "contains", "startsWith", "endsWith"],
  boolean: ["eq", "neq", "isNull", "isNotNull"],
  enum: equality,
  actions: [] as readonly Operator[],
  custom: allOperators,
} satisfies Record<ColumnType, readonly Operator[]>;

export const isOperatorValidForColumnType = (type: ColumnType, operator: Operator): boolean =>
  (validOperatorsByColumnType[type] as readonly Operator[]).includes(operator);

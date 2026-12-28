import { deepValueEquals } from "../grid/state-codec";

/** What the adapter decides of a column (ADR-0008); a list for both says it again. */
const FACTS = [
  "field",
  "type",
  "filterOperators",
  "values",
  "currency",
  "timeZone",
  "serverKey",
  "groupable",
  "editable",
] as const;

/**
 * @internal The facts that `said` names and that are other ones in `own`. Functions are not compared: a
 * component makes them anew on each render, and those of the adapter count. For checks in development.
 */
export const differingFacts = (said: object, own: object): readonly string[] =>
  FACTS.filter((fact) => {
    const value = (said as Readonly<Record<string, unknown>>)[fact];
    return (
      value !== undefined &&
      typeof value !== "function" &&
      !deepValueEquals(value, (own as Readonly<Record<string, unknown>>)[fact])
    );
  });

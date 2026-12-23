// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { VarianceList } from "./variance-list";

afterEach(() => cleanup());

it.each(["constructor", "__proto__", "toString"])(
  "a relation with the id %s and no label has none",
  (id) => {
    const variance = { accountTypeSideRelationId: id, variance: 1, currencyCode: "EUR" };
    const { container } = render(
      <VarianceList variances={[variance]} labels={{ other: "Other" }} />,
    );
    expect(container.querySelector(".bmesh-cell-finance-variance-label")).toBeNull();
  },
);

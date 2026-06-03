import { describe, expect, it } from "vitest";
import { checkPackageMetadata } from "./check-package-metadata.ts";

describe("checkPackageMetadata", () => {
  it("reports no problems once every shipped package has publish metadata", () => {
    expect(checkPackageMetadata()).toEqual([]);
  });
});

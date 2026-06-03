import { describe, expect, it } from "vitest";
import { mapHttpError } from "./http-error";

describe("mapHttpError", () => {
  it("maps 4xx (except 408/429) to a validation error", () => {
    const error = mapHttpError({ status: 400, statusText: "Bad Request" });
    expect(error.kind).toBe("validation");
    expect(error.message).toContain("400");
    expect(error.message).toContain("Bad Request");
  });

  it("maps 5xx to a network error", () => {
    expect(mapHttpError({ status: 500 }).kind).toBe("network");
    expect(mapHttpError({ status: 503 }).kind).toBe("network");
  });

  it("maps 408 and 429 to network (transient)", () => {
    expect(mapHttpError({ status: 408 }).kind).toBe("network");
    expect(mapHttpError({ status: 429 }).kind).toBe("network");
  });

  it("maps unrecognized status to unknown", () => {
    expect(mapHttpError({ status: 0 }).kind).toBe("unknown");
  });

  it("carries the body as the cause", () => {
    const body = { detail: "nope" };
    expect(mapHttpError({ status: 422 }, body).cause).toBe(body);
  });

  it("omits the cause when no body is given", () => {
    expect(mapHttpError({ status: 500 })).not.toHaveProperty("cause");
  });
});

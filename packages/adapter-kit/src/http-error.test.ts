import { describe, expect, it } from "vitest";
import { mapHttpError, mapServerHttpError } from "./http-error";

describe("mapHttpError", () => {
  it.each([
    [400, "validation", false],
    [401, "auth", false],
    [403, "forbidden", false],
    [404, "not-found", false],
    [408, "network", true],
    [409, "adapter", false],
    [422, "validation", false],
    [429, "network", true],
    [500, "network", true],
    [0, "unknown", false],
  ])("tells %i apart: %s, and both functions say the same", (status, kind, retryable) => {
    const error = mapHttpError({ status });
    expect(error).toMatchObject({ kind, status, retryable });
    expect(mapServerHttpError(status)).toEqual(error);
  });

  it("says what the server says, with its code, and else the status with its text", () => {
    const body = { error: { code: "Denied", message: "No access to this account" } };
    expect(mapHttpError({ status: 403 }, body)).toMatchObject({
      message: "No access to this account",
      code: "Denied",
      cause: body,
    });
    expect(mapHttpError({ status: 400, statusText: "Bad Request" }).message).toContain(
      "HTTP 400 Bad Request",
    );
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

  it("keeps the message for the user short and free of a stack trace", () => {
    const stack = Array.from({ length: 400 }, (_, line) => `   at Orders.Read() line ${line}`);
    const message = ["Object reference not set", ...stack].join("\n");
    const body = { error: { message } };
    const error = mapHttpError({ status: 500 }, body);
    // All of it is in the cause.
    expect(error.cause).toBe(body);
    expect(error.message).not.toContain("at Orders.Read()");
    expect(error.message.length).toBeLessThanOrEqual(1_000);
  });

  it("cuts a message between letters, at 300 characters, and says that it did", () => {
    const said = (message: string) => mapHttpError({ status: 400 }, { error: { message } }).message;
    expect(said("Too many\r\n   at Orders.Read()")).toBe("Too many");
    expect(said("x".repeat(300))).toBe("x".repeat(300));
    expect(said("😀".repeat(400))).toBe(`${"😀".repeat(299)}…`);
    expect(said(" \n ")).toBe("Request failed with HTTP 400.");
  });
});

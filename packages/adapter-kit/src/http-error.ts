import { gridError, type GridError } from "@bmesh/core";

export interface HttpErrorResponse {
  status: number;
  statusText?: string;
}

/** @internal */
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/** @internal */
export const errorOf = (
  kind: GridError["kind"],
  message: string,
  cause: unknown,
  meta: { status?: number; code?: string; retryable: boolean },
): GridError => ({ ...gridError(kind, message, cause), ...meta });

const MAX_MESSAGE = 300;

/**
 * @internal The words for the user: the first line, 300 characters at most. A server can answer with a stack
 * trace; all of it is in the `cause` of the error.
 */
export const shortText = (text: string): string => {
  const [line = ""] = text.trim().split(/\s*[\r\n]/);
  const letters = Array.from(line);
  return letters.length > MAX_MESSAGE ? `${letters.slice(0, MAX_MESSAGE - 1).join("")}…` : line;
};

/** What the server says itself, in the ABP form: `{ error: { code, message } }`. */
const readServerWords = (body: unknown): { code?: string; message?: string } => {
  const error = isRecord(body) ? body["error"] : undefined;
  if (!isRecord(error)) return {};
  const { code, message } = error;
  return {
    ...(typeof code === "string" && code !== "" ? { code } : {}),
    ...(typeof message === "string" && message.trim() !== ""
      ? { message: shortText(message) }
      : {}),
  };
};

const kindOf = (status: number): GridError["kind"] => {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404) return "not-found";
  if (status === 400 || status === 422) return "validation";
  // 408 and 429 pass by themselves, as a server that is down does.
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return "network";
  return status >= 400 && status <= 499 ? "adapter" : "unknown";
};

/**
 * Map an HTTP failure to a {@link GridError} with its `status`: 401 `auth` (the session ended), 403
 * `forbidden` (a right is missing), 404 `not-found`, 400 and 422 `validation` (a value was refused), 408, 429
 * and 5xx `network` (`retryable`), other 4xx `adapter`, anything else `unknown`. Message and `code` are
 * those of the server when the body has them as `{ error: { code, message } }`; the message is cut to its
 * first line and 300 characters, and the whole body is the `cause`.
 */
export const mapHttpError = (
  { status, statusText }: HttpErrorResponse,
  body?: unknown,
  cause: unknown = body,
): GridError => {
  const kind = kindOf(status);
  const { code, message } = readServerWords(body);
  const label = statusText ? `${status} ${statusText}` : `${status}`;
  return errorOf(kind, message ?? `Request failed with HTTP ${label}.`, cause, {
    status,
    ...(code === undefined ? {} : { code }),
    retryable: kind === "network",
  });
};

/** {@link mapHttpError} for a status alone. */
export const mapServerHttpError = (status: number, body?: unknown, cause?: unknown): GridError =>
  mapHttpError({ status }, body, cause ?? body);

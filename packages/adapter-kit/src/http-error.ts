import { gridError, type GridError } from "@hbfs-grid/core";

export interface HttpErrorResponse {
  status: number;
  statusText?: string;
}

/**
 * Map an HTTP failure response to a typed {@link GridError}. 4xx (except the
 * transient 408/429) is a validation error; 5xx and 408/429 are network; anything
 * else (e.g. status 0 from a thrown fetch) is unknown.
 */
export const mapHttpError = (response: HttpErrorResponse, body?: unknown): GridError => {
  const { status } = response;
  const label = response.statusText ? `${status} ${response.statusText}` : `${status}`;
  const message = `Adapter request failed with HTTP ${label}.`;

  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
    return gridError("network", message, body);
  }
  if (status >= 400 && status <= 499) {
    return gridError("validation", message, body);
  }
  return gridError("unknown", message, body);
};

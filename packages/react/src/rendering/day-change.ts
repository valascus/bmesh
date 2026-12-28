import type { GridApi, NormalizedColumn } from "@bmesh/core";
import { gridOptionsOf } from "../hooks/grid-options";
import { internalOf } from "../internal-api";

/** In every time zone a day begins at a full quarter of an hour. */
const QUARTER_MS = 900_000;

/** The day that the cells of a grid show, as the number yyyymmdd. */
const shown = new WeakMap<object, number>();

/** Today in the business time zone (`clock.timeZone`; without one, that of the browser). */
const readDay = <TRow>(api: GridApi<TRow>): number => {
  const timeZone = gridOptionsOf(api).get("clock")?.timeZone;
  // Swedish writes a date as yyyy-mm-dd.
  const day = new Intl.DateTimeFormat("sv", { timeZone }).format(internalOf(api)._now());
  return Number(day.replaceAll("-", ""));
};

/** The day that the cells show: it changes just before they are written again. */
export const shownDay = <TRow>(api: GridApi<TRow>): number => {
  let day = shown.get(api);
  if (day === undefined) shown.set(api, (day = readDay(api)));
  return day;
};

export const usesClock = <TRow>(column: NormalizedColumn<TRow>): boolean =>
  column.kind === "schema" && column.column.usesClock === true;

/**
 * Writes the mounted cells again when the day changes, as after a change of the locale: no request, and no
 * render of the grid (E-136, §8.18.3). It looks each quarter of an hour instead of waiting for midnight:
 * a computer that slept through the night is right soon after it wakes, and days of 23 hours need no care.
 */
export const watchDay = <TRow>(api: GridApi<TRow>): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = (): void => {
    const day = readDay(api);
    if (day !== shownDay(api)) {
      shown.set(api, day);
      if (!api.setLocale(api.getSnapshot().locale ?? "en-US").ok) return; // destroyed
    }
    // At least a second: an injected clock may stand still.
    timer = setTimeout(look, Math.max(1000, QUARTER_MS - (internalOf(api)._now() % QUARTER_MS)));
  };
  look();
  return () => clearTimeout(timer);
};

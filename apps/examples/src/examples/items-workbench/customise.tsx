import type { GridApi } from "@bmesh/core";
import { BMeshToolbarPopover } from "@bmesh/base-ui";
import { useId } from "react";
import { DENSITIES, setLook, useLook, type Look } from "./look";

const LINE_NAMES = { horizontal: "Horizontal", all: "All", none: "None" } as const;
const DENSITY_NAMES = {
  compact: "Compact",
  standard: "Standard",
  comfortable: "Spacious",
} as const;

/**
 * Row height, bands and lines of all lists on all reference pages (R-PRO-49). The page's own, as the look
 * is an option of the grids here: `BMeshToolbarCustomise` is for a look that a grid keeps itself.
 */
export const Customise = <TRow,>({ api }: { api: GridApi<TRow> }) => {
  const look = useLook();
  const id = useId();
  return (
    <BMeshToolbarPopover api={api} label="Customise" title="Customise">
      <fieldset>
        <legend>Row height</legend>
        {(Object.keys(DENSITIES) as Look["density"][]).map((density) => (
          <label key={density}>
            <input
              type="radio"
              name={`${id}-density`}
              checked={look.density === density}
              onChange={() => setLook({ density })}
            />{" "}
            {DENSITY_NAMES[density]}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Lines</legend>
        {(Object.keys(LINE_NAMES) as Look["lines"][]).map((lines) => (
          <label key={lines}>
            <input
              type="radio"
              name={`${id}-lines`}
              checked={look.lines === lines}
              onChange={() => setLook({ lines })}
            />{" "}
            {LINE_NAMES[lines]}
          </label>
        ))}
      </fieldset>
      <label>
        <input
          type="checkbox"
          checked={look.banded}
          onChange={(event) => setLook({ banded: event.currentTarget.checked })}
        />{" "}
        Banded rows
      </label>
    </BMeshToolbarPopover>
  );
};

import { err, gridError, type AdapterResult } from "../../adapter/errors";

/**
 * A setter that the option of a framework shell uses too. From the first write of the option on, it is
 * the only writer: the lock gives the error for any other. `what` is the part that the setter changes.
 */
export const createOptionLock = (
  option: string,
  what: string,
): ((byOption: boolean) => AdapterResult<never> | undefined) => {
  let isControlled = false;
  return (byOption) => {
    isControlled ||= byOption;
    if (byOption || !isControlled) return undefined;
    const message = `"${option}" is controlled by the useGridApi option; change ${what} there.`;
    return err({ ...gridError("validation", message), code: "controlled-option" });
  };
};

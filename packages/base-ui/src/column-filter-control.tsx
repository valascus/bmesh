import { DirectionProvider } from "@base-ui/react/direction-provider";
import { Popover } from "@base-ui/react/popover";
import type { ColumnFilterModel, ColumnFilterValue, ScalarColumnFilterOperator } from "@bmesh/core";
import type { ColumnFilterSlotContext } from "@bmesh/react";
import { useEffect, useId, useRef, useState, type RefObject, type SyntheticEvent } from "react";
import { catalogText } from "./catalog-text";
import { LateTrigger } from "./late-trigger";
import { useHeaderMenu } from "./use-header-menu";

export interface BMeshColumnFilterControlProps<TRow> {
  context: ColumnFilterSlotContext<TRow>;
  defaultOpen?: boolean;
}

const scalarOperators = new Set<ColumnFilterModel["op"]>([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "startsWith",
  "endsWith",
]);

const columnType = <TRow,>(context: ColumnFilterSlotContext<TRow>): string =>
  context.column.kind === "schema" ? context.column.column.type : "custom";

const enumValues = <TRow,>(context: ColumnFilterSlotContext<TRow>): readonly unknown[] =>
  context.column.kind === "schema" && context.column.column.type === "enum"
    ? context.column.column.values
    : [];

const modelValue = (model: ColumnFilterModel | undefined): string => {
  if (!model || !("value" in model)) return "";
  return String(model.value);
};

const endOf = (model: ColumnFilterModel | undefined): string =>
  model?.op === "between" ? String(model.value[1]) : "";

const selectedValues = (model: ColumnFilterModel | undefined): readonly unknown[] =>
  model && "values" in model ? model.values : [];

const modelsEqual = (left: ColumnFilterModel | null, right: ColumnFilterModel | null): boolean => {
  if (left === right) return true;
  if (!left || !right || left.op !== right.op) return false;
  if ("values" in left || "values" in right) {
    if (!("values" in left) || !("values" in right)) return false;
    return (
      left.values.length === right.values.length &&
      left.values.every((value, index) => Object.is(value, right.values[index]))
    );
  }
  if ("value" in left || "value" in right) {
    if (!("value" in left) || !("value" in right)) return false;
    const leftValue = left.value;
    const rightValue = right.value;
    if (Array.isArray(leftValue) || Array.isArray(rightValue)) {
      return (
        Array.isArray(leftValue) &&
        Array.isArray(rightValue) &&
        leftValue.length === rightValue.length &&
        leftValue.every((value, index) => Object.is(value, rightValue[index]))
      );
    }
    return Object.is(leftValue, rightValue);
  }
  // Null operators carry no payload, so matching op is enough.
  return true;
};

const defaultControlOperators = <TRow,>(
  context: ColumnFilterSlotContext<TRow>,
): readonly ColumnFilterModel["op"][] => {
  const type = columnType(context);
  if (type === "enum") return context.operators;
  return context.operators.filter((operator) => operator !== "in" && operator !== "notIn");
};

const isNumeric = (type: string): boolean => type === "number" || type === "currency";

/** An amount as `sign` and `digits` times ten to the power of `exponent`: "0.50" and "5e-1" are the same. */
interface Decimal {
  readonly sign: string;
  readonly digits: string;
  readonly exponent: number;
}

const readDecimal = (text: string): Decimal | undefined => {
  const [, sign = "", whole = "", decimals = "", power = "0"] =
    /^(-?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(text) ?? [];
  const all = whole + decimals;
  if (all === "") return undefined;
  const digits = all.replace(/0+$/, "");
  if (digits === "") return { sign: "", digits, exponent: 0 };
  const exponent = Number(power) - decimals.length + all.length - digits.length;
  return { sign, digits: digits.replace(/^0+/, ""), exponent };
};

/** What is sent for the text of a field. An amount that a JS number cannot hold stays text (INV-10). */
const operandOf = (type: string, text: string): string | number => {
  if (!isNumeric(type)) return text;
  const number = Number(text);
  const [typed, held] = [readDecimal(text), readDecimal(String(number))];
  const isExact =
    typed?.sign === held?.sign &&
    typed?.digits === held?.digits &&
    typed?.exponent === held?.exponent;
  return isExact ? number : text;
};

/** Whether a range ends before it starts. Never through floating point, and dates without a time zone. */
const isReversed = (type: string, start: string, end: string): boolean => {
  if (type === "date") {
    // As text: only a year can have more digits.
    const years = Number.parseInt(start) - Number.parseInt(end);
    return years > 0 || (years === 0 && start > end);
  }
  if (!isNumeric(type)) return false;
  const [from, to] = [readDecimal(start), readDecimal(end)];
  // Further apart than any amount: these are no digits to write out.
  if (!from || !to || Math.max(Math.abs(from.exponent), Math.abs(to.exponent)) > 400) {
    return Number(start) > Number(end);
  }
  const least = Math.min(from.exponent, to.exponent);
  const units = ({ sign, digits, exponent }: Decimal): bigint =>
    BigInt(`${sign}${digits || "0"}`) * 10n ** BigInt(exponent - least);
  return units(from) > units(to);
};

type Refusal = "filter.rangeReversed" | "filter.rangeNeedsBoth" | "filter.rangeMatchesNothing";

/** What is wrong with a range that is in force already, such as one of a saved view. */
const flawOf = (type: string, model: ColumnFilterModel | undefined): Refusal | undefined =>
  model?.op === "between" && isReversed(type, String(model.value[0]), String(model.value[1]))
    ? "filter.rangeMatchesNothing"
    : undefined;

/** What a field shows. `isUnread`: something that is no value yet, such as "2e" or half a date. */
interface Shown {
  readonly text: string;
  readonly isUnread: boolean;
}

const shown = (text: string): Shown => ({ text, isUnread: false });

const useDebouncedCommit = (commit: () => void, delay: number, deps: readonly unknown[]) => {
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return undefined;
    }
    const timer = window.setTimeout(commit, delay);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
};

export const BMeshColumnFilterControl = <TRow,>({
  context,
  defaultOpen,
}: BMeshColumnFilterControlProps<TRow>) => {
  const operators = defaultControlOperators(context);
  const { triggerRef, direction, theme, onOpenChange } = useHeaderMenu({
    api: context.api,
    container: context.portalContainer,
    isOpen: defaultOpen ?? false,
  });
  const operatorsKey = operators.join("\0");
  const initialOp =
    context.model && operators.includes(context.model.op)
      ? context.model.op
      : (operators[0] ?? "eq");
  const [op, setOp] = useState<ColumnFilterModel["op"]>(initialOp);
  const type = columnType(context);
  const [start, setStart] = useState(() => shown(modelValue(context.model)));
  const [end, setEnd] = useState(() => shown(endOf(context.model)));
  const value = start.text;
  /** Why the range is not applied, or shows nothing. */
  const [refusal, setRefusal] = useState(() => flawOf(type, context.model));
  const startRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const refusalId = useId();
  const values = enumValues(context);
  const selected = selectedValues(context.model);
  const lastLocalCommitRef = useRef<{ model: ColumnFilterModel | null } | null>(null);

  /** The user changed something here: what came from outside is in force already, and not sent again. */
  const isTypedRef = useRef(false);

  const commitModel = (model: ColumnFilterModel | null) => {
    lastLocalCommitRef.current = { model };
    return context.setModel(model);
  };

  const show = (from: string, to: string) => {
    for (const { current: field } of [startRef, endRef]) {
      // Its `value` is "" already, so React would leave the half number in it.
      if (field?.validity.badInput) field.value = "";
    }
    setStart(shown(from));
    setEnd(shown(to));
  };

  useEffect(() => {
    const incomingModel = context.model ?? null;
    const lastLocalCommit = lastLocalCommitRef.current;
    if (lastLocalCommit && modelsEqual(incomingModel, lastLocalCommit.model)) {
      lastLocalCommitRef.current = null;
      return;
    }

    // External filter changes intentionally win over local draft text; self-echoes are skipped above.
    const nextOp =
      context.model && operators.includes(context.model.op)
        ? context.model.op
        : (operators[0] ?? "eq");
    setOp(nextOp);
    isTypedRef.current = false;
    setRefusal(flawOf(type, context.model));
    show(modelValue(context.model), endOf(context.model));
  }, [context.model, operatorsKey]);

  /** The fields as they are now; as they were when they are closed already. */
  const readField = (field: HTMLInputElement | null, last: Shown): Shown =>
    field ? { text: field.value, isUnread: field.validity.badInput } : last;

  const commitScalar = () => {
    if (type === "boolean" || !isTypedRef.current) return;
    if (!scalarOperators.has(op)) return;
    const scalarOp = op as ScalarColumnFilterOperator;
    const { text, isUnread } = readField(startRef.current, start);
    if (isUnread) return;
    commitModel(text === "" ? null : { op: scalarOp, value: operandOf(type, text) });
  };

  const commitRange = () => {
    if (op !== "between" || !isTypedRef.current) return;
    const [from, to] = [readField(startRef.current, start), readField(endRef.current, end)];
    if (from.isUnread || to.isUnread) return;
    if (from.text === "" || to.text === "") {
      const text = from.text || to.text;
      const openOp = from.text === "" ? "lte" : "gte";
      // An open range is a filter of its own, which the adapter may not have (INV-5).
      const canBeOpen = text === "" || context.operators.includes(openOp);
      setRefusal(canBeOpen ? undefined : "filter.rangeNeedsBoth");
      commitModel(text === "" || !canBeOpen ? null : { op: openOp, value: operandOf(type, text) });
      return;
    }
    if (isReversed(type, from.text, to.text)) {
      setRefusal("filter.rangeReversed");
      return;
    }
    commitModel({ op, value: [operandOf(type, from.text), operandOf(type, to.text)] });
  };

  const delay = isNumeric(type) ? 300 : 250;
  useDebouncedCommit(commitScalar, delay, [op, value, start.isUnread]);
  useDebouncedCommit(commitRange, delay, [op, value, start.isUnread, end.text, end.isUnread]);

  const handleOperatorChange = (nextOp: ColumnFilterModel["op"]) => {
    isTypedRef.current = true;
    setOp(nextOp);
    setRefusal(undefined);
    if (nextOp === "isNull" || nextOp === "isNotNull") {
      commitModel({ op: nextOp });
    }
  };

  const renderValueControl = () => {
    if (op === "isNull" || op === "isNotNull") return null;
    if (type === "boolean") {
      return (
        <select
          aria-label={context.label}
          value={value}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setStart(shown(next));
            commitModel(next === "" ? null : { op: op as "eq" | "neq", value: next === "true" });
          }}
        >
          <option value="" />
          <option value="true">{catalogText(context.messages, "filter.boolean.true")}</option>
          <option value="false">{catalogText(context.messages, "filter.boolean.false")}</option>
        </select>
      );
    }
    if ((op === "in" || op === "notIn") && type === "enum") {
      if (values.length > 50) {
        return <p>{catalogText(context.messages, "filter.enumTooMany", { max: 50 })}</p>;
      }
      return (
        <div>
          {values.map((enumValue) => {
            const checked = selected.some((item) => Object.is(item, enumValue));
            return (
              <label key={String(enumValue)}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => {
                    const nextValues = (
                      event.currentTarget.checked
                        ? [...selected, enumValue]
                        : selected.filter((item) => !Object.is(item, enumValue))
                    ).filter(
                      (item): item is ColumnFilterValue =>
                        typeof item === "string" ||
                        typeof item === "number" ||
                        typeof item === "boolean",
                    );
                    commitModel(nextValues.length === 0 ? null : { op, values: nextValues });
                  }}
                />
                {String(enumValue)}
              </label>
            );
          })}
        </div>
      );
    }
    const inputType = type === "date" ? "date" : isNumeric(type) ? "number" : "text";
    const field = (
      ref: RefObject<HTMLInputElement | null>,
      last: Shown,
      set: (next: Shown) => void,
      label: string,
      placeholder: string | undefined,
    ) => {
      // From nothing readable to nothing there is no `change`, and of a date not always an `input`.
      const look = ({ currentTarget }: SyntheticEvent<HTMLInputElement>) => {
        const next = readField(currentTarget, last);
        if (next.text === last.text && next.isUnread === last.isUnread) return;
        isTypedRef.current = true;
        setRefusal(undefined);
        set(next);
      };
      return (
        <input
          ref={ref}
          aria-label={label}
          aria-invalid={refusal ? true : undefined}
          aria-describedby={refusal ? refusalId : undefined}
          type={inputType}
          // Any decimals: the step of the browser is 1.
          step={inputType === "number" ? "any" : undefined}
          value={last.text}
          placeholder={placeholder}
          onChange={look}
          onInput={look}
          onKeyUp={look}
          onPaste={(event) => {
            // A number field drops a minus that it does not know (U+2212) and keeps the digits, and
            // Firefox refuses a text with a currency sign: both are read here.
            const pasted = event.clipboardData.getData("text");
            if (inputType !== "number" || !pasted.includes("\u2212")) return;
            event.preventDefault();
            const read = pasted.replace("\u2212", "-").replace(/[\p{Sc}\s]/gu, "");
            document.execCommand("insertText", false, read);
          }}
          onBlur={look}
        />
      );
    };
    const text = (key: "date" | "number" | "text") =>
      catalogText(context.messages, `filter.placeholder.${key}`);
    if (op === "between") {
      const placeholder = type === "date" ? text("date") : undefined;
      const { label } = context;
      return (
        <>
          {field(
            startRef,
            start,
            setStart,
            catalogText(context.messages, "filter.rangeStart", { label }),
            placeholder,
          )}
          {field(
            endRef,
            end,
            setEnd,
            catalogText(context.messages, "filter.rangeEnd", { label }),
            placeholder,
          )}
          {refusal ? (
            <p id={refusalId} role="alert">
              {catalogText(context.messages, refusal)}
            </p>
          ) : null}
        </>
      );
    }
    return field(startRef, start, setStart, context.label, text(inputType));
  };

  if (operators.length === 0) return null;

  return (
    <LateTrigger
      ref={triggerRef}
      popup="dialog"
      isOpen={defaultOpen ?? false}
      data-bmesh-column-filter-trigger=""
      data-bmesh-filtered={context.model === undefined ? undefined : ""}
      aria-label={catalogText(context.messages, "filter.trigger", { label: context.label })}
      root={(trigger) => (
        <DirectionProvider direction={direction}>
          <Popover.Root
            defaultOpen={defaultOpen ?? false}
            modal={false}
            onOpenChange={onOpenChange}
          >
            <Popover.Trigger {...trigger} />
            <Popover.Portal container={context.portalContainer} {...theme}>
              <Popover.Positioner side="bottom" align="start" dir={direction}>
                <Popover.Popup
                  data-bmesh-column-filter-popover=""
                  dir={direction}
                  role="region"
                  aria-label={catalogText(context.messages, "filter.trigger", {
                    label: context.label,
                  })}
                  initialFocus
                  finalFocus
                  onKeyDown={(event) => {
                    if (event.key === "Escape") event.stopPropagation();
                  }}
                >
                  <div>
                    <span>{context.label}</span>
                    <select
                      aria-label={catalogText(context.messages, "filter.operator")}
                      value={op}
                      onChange={(event) =>
                        handleOperatorChange(event.currentTarget.value as ColumnFilterModel["op"])
                      }
                    >
                      {operators.map((operator) => (
                        <option key={operator} value={operator}>
                          {catalogText(context.messages, `filter.op.${operator}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  {renderValueControl()}
                  <button
                    type="button"
                    onClick={() => {
                      show("", "");
                      setRefusal(undefined);
                      commitModel(null);
                    }}
                  >
                    {catalogText(context.messages, "filter.clearAll")}
                  </button>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        </DirectionProvider>
      )}
    >
      {catalogText(context.messages, "filter.triggerText")}
    </LateTrigger>
  );
};

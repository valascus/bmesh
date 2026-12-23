import { Popover } from "@base-ui/react/popover";
import type { ColumnFilterModel, ColumnFilterValue, ScalarColumnFilterOperator } from "@bmesh/core";
import type { ColumnFilterSlotContext } from "@bmesh/react";
import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { catalogText } from "./catalog-text";
import { LateTrigger } from "./late-trigger";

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

/** Sign, whole part and decimals, without the zeros that say nothing. */
const readDecimal = (text: string): RegExpExecArray | null => /^(-?)0*(\d*)\.?(\d*?)0*$/.exec(text);

/** What is sent for the text of a field. An amount that a JS number cannot hold stays text (INV-10). */
const operandOf = (type: string, text: string): string | number => {
  if (!isNumeric(type)) return text;
  const number = Number(text);
  const [, sign, whole, decimals] = readDecimal(text) ?? [];
  if (whole === undefined || number === 0) return number;
  const exact = `${sign}${whole || "0"}${decimals && `.${decimals}`}`;
  return exact === String(number) ? number : exact;
};

/** Whether a range ends before it starts. Never through floating point, and dates without a time zone. */
const isReversed = (type: string, start: string, end: string): boolean => {
  if (type === "date") {
    // As text: only a year can have more digits.
    return (
      Number.parseInt(start) - Number.parseInt(end) > 0 ||
      (Number.parseInt(start) === Number.parseInt(end) && start > end)
    );
  }
  if (!isNumeric(type)) return false;
  const [from, to] = [readDecimal(start), readDecimal(end)];
  if (!from || !to) return Number(start) > Number(end);
  const scale = Math.max(from[3]!.length, to[3]!.length);
  const units = ([, sign, whole, decimals]: RegExpExecArray): bigint =>
    BigInt(`${sign}0${whole}${decimals!.padEnd(scale, "0")}`);
  return units(from) > units(to);
};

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
  const operatorsKey = operators.join("\0");
  const initialOp =
    context.model && operators.includes(context.model.op)
      ? context.model.op
      : (operators[0] ?? "eq");
  const [op, setOp] = useState<ColumnFilterModel["op"]>(initialOp);
  const [value, setValue] = useState(modelValue(context.model));
  const [endValue, setEndValue] = useState(
    context.model?.op === "between" ? String(context.model.value[1]) : "",
  );
  /** Why the range is not applied. */
  const [refusal, setRefusal] = useState<"filter.rangeReversed" | "filter.rangeNeedsBoth">();
  /** A field holds something that is no value yet, such as "2e" or half a date. */
  const unreadRef = useRef(new Set<string>());
  const refusalId = useId();
  const type = columnType(context);
  const values = enumValues(context);
  const selected = selectedValues(context.model);
  const lastLocalCommitRef = useRef<{ model: ColumnFilterModel | null } | null>(null);

  const commitModel = (model: ColumnFilterModel | null) => {
    lastLocalCommitRef.current = { model };
    return context.setModel(model);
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
    setRefusal(undefined);
    unreadRef.current.clear();
    setValue(modelValue(context.model));
    setEndValue(context.model?.op === "between" ? String(context.model.value[1]) : "");
  }, [context.model, operatorsKey]);

  const commitScalar = () => {
    if (type === "boolean") return;
    if (!scalarOperators.has(op)) return;
    const scalarOp = op as ScalarColumnFilterOperator;
    commitModel(value === "" ? null : { op: scalarOp, value: operandOf(type, value) });
  };

  const commitRange = () => {
    if (op !== "between" || unreadRef.current.size > 0) return;
    if (value === "" || endValue === "") {
      const text = value || endValue;
      const openOp = value === "" ? "lte" : "gte";
      // An open range is a filter of its own, which the adapter may not have (INV-5).
      const canBeOpen = text === "" || context.operators.includes(openOp);
      setRefusal(canBeOpen ? undefined : "filter.rangeNeedsBoth");
      commitModel(text === "" || !canBeOpen ? null : { op: openOp, value: operandOf(type, text) });
      return;
    }
    if (isReversed(type, value, endValue)) {
      setRefusal("filter.rangeReversed");
      return;
    }
    commitModel({ op, value: [operandOf(type, value), operandOf(type, endValue)] });
  };

  const delay = isNumeric(type) ? 300 : 250;
  useDebouncedCommit(commitScalar, delay, [op, value]);
  useDebouncedCommit(commitRange, delay, [op, value, endValue]);

  const handleOperatorChange = (nextOp: ColumnFilterModel["op"]) => {
    setOp(nextOp);
    setRefusal(undefined);
    unreadRef.current.clear();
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
            setValue(next);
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
    if (op === "between") {
      const bound = (
        label: "filter.rangeStart" | "filter.rangeEnd",
        text: string,
        set: (text: string) => void,
      ) => (
        <input
          aria-label={catalogText(context.messages, label, { label: context.label })}
          aria-invalid={refusal ? true : undefined}
          aria-describedby={refusal ? refusalId : undefined}
          type={type === "date" ? "date" : isNumeric(type) ? "number" : "text"}
          // Any decimals: the step of the browser is 1.
          step={isNumeric(type) ? "any" : undefined}
          value={text}
          placeholder={
            type === "date" ? catalogText(context.messages, "filter.placeholder.date") : undefined
          }
          onChange={({ currentTarget }: ChangeEvent<HTMLInputElement>) => {
            unreadRef.current[currentTarget.validity.badInput ? "add" : "delete"](label);
            setRefusal(undefined);
            set(currentTarget.value);
          }}
        />
      );
      return (
        <>
          {bound("filter.rangeStart", value, setValue)}
          {bound("filter.rangeEnd", endValue, setEndValue)}
          {refusal ? (
            <p id={refusalId} role="alert">
              {catalogText(context.messages, refusal)}
            </p>
          ) : null}
        </>
      );
    }
    const inputType =
      type === "date" ? "date" : type === "number" || type === "currency" ? "number" : "text";
    const placeholder =
      type === "date"
        ? catalogText(context.messages, "filter.placeholder.date")
        : type === "number" || type === "currency"
          ? catalogText(context.messages, "filter.placeholder.number")
          : catalogText(context.messages, "filter.placeholder.text");
    return (
      <input
        aria-label={context.label}
        type={inputType}
        value={value}
        placeholder={placeholder}
        onChange={(event) => setValue(event.currentTarget.value)}
      />
    );
  };

  if (operators.length === 0) return null;

  return (
    <LateTrigger
      popup="dialog"
      isOpen={defaultOpen ?? false}
      aria-label={catalogText(context.messages, "filter.trigger", { label: context.label })}
      root={(trigger) => (
        <Popover.Root defaultOpen={defaultOpen ?? false} modal={false}>
          <Popover.Trigger {...trigger} />
          <Popover.Portal>
            <Popover.Positioner side="bottom" align="start">
              <Popover.Popup
                data-bmesh-column-filter-popover=""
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
                    setValue("");
                    setEndValue("");
                    setRefusal(undefined);
                    unreadRef.current.clear();
                    commitModel(null);
                  }}
                >
                  {catalogText(context.messages, "filter.clearAll")}
                </button>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      )}
    >
      {catalogText(context.messages, "filter.triggerText")}
    </LateTrigger>
  );
};

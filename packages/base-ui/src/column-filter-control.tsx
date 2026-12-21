import { Popover } from "@base-ui/react/popover";
import type { ColumnFilterModel, ColumnFilterValue, ScalarColumnFilterOperator } from "@bmesh/core";
import type { ColumnFilterSlotContext } from "@bmesh/react";
import { useEffect, useRef, useState } from "react";
import { catalogText } from "./catalog-text";
import { defaultFilterMessages } from "./filter-messages";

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

const read = <TRow,>(
  context: ColumnFilterSlotContext<TRow>,
  key: keyof typeof defaultFilterMessages,
): string => context.messages(key, defaultFilterMessages[key]);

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
    setValue(modelValue(context.model));
    setEndValue(context.model?.op === "between" ? String(context.model.value[1]) : "");
  }, [context.model, operatorsKey]);

  const commitScalar = () => {
    if (type === "boolean") return;
    if (!scalarOperators.has(op)) return;
    const scalarOp = op as ScalarColumnFilterOperator;
    if (type === "number" || type === "currency") {
      commitModel(value === "" ? null : { op: scalarOp, value: Number(value) });
      return;
    }
    commitModel(value === "" ? null : { op: scalarOp, value });
  };

  useDebouncedCommit(commitScalar, type === "number" || type === "currency" ? 300 : 250, [
    op,
    value,
  ]);

  useDebouncedCommit(
    () => {
      if (op !== "between") return;
      if (value === "" || endValue === "") {
        commitModel(null);
        return;
      }
      if (type === "number" || type === "currency") {
        commitModel({ op, value: [Number(value), Number(endValue)] });
        return;
      }
      commitModel({ op, value: [value, endValue] });
    },
    type === "number" || type === "currency" ? 300 : 250,
    [op, value, endValue],
  );

  const handleOperatorChange = (nextOp: ColumnFilterModel["op"]) => {
    setOp(nextOp);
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
      const inputType =
        type === "date" ? "date" : type === "number" || type === "currency" ? "number" : "text";
      return (
        <>
          <input
            aria-label={catalogText(context.messages, "filter.rangeStart", {
              label: context.label,
            })}
            type={inputType}
            value={value}
            placeholder={type === "date" ? read(context, "filter.placeholder.date") : undefined}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
          <input
            aria-label={catalogText(context.messages, "filter.rangeEnd", { label: context.label })}
            type={inputType}
            value={endValue}
            placeholder={type === "date" ? read(context, "filter.placeholder.date") : undefined}
            onChange={(event) => setEndValue(event.currentTarget.value)}
          />
        </>
      );
    }
    const inputType =
      type === "date" ? "date" : type === "number" || type === "currency" ? "number" : "text";
    const placeholder =
      type === "date"
        ? read(context, "filter.placeholder.date")
        : type === "number" || type === "currency"
          ? read(context, "filter.placeholder.number")
          : read(context, "filter.placeholder.text");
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

  const rootProps = defaultOpen === undefined ? { modal: false } : { defaultOpen, modal: false };

  if (operators.length === 0) return null;

  return (
    <Popover.Root {...rootProps}>
      <Popover.Trigger
        type="button"
        aria-label={catalogText(context.messages, "filter.trigger", { label: context.label })}
      >
        {catalogText(context.messages, "filter.triggerText")}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start">
          <Popover.Popup
            data-bmesh-column-filter-popover=""
            role="region"
            aria-label={catalogText(context.messages, "filter.trigger", { label: context.label })}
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
                    {context.messages(
                      `filter.op.${operator}`,
                      defaultFilterMessages[
                        `filter.op.${operator}` as keyof typeof defaultFilterMessages
                      ],
                    )}
                  </option>
                ))}
              </select>
            </div>
            {renderValueControl()}
            <button type="button" onClick={() => commitModel(null)}>
              {read(context, "filter.clearAll")}
            </button>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

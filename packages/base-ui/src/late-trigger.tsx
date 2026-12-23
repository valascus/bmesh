import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type HTMLProps,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";

type ButtonProps = ComponentPropsWithoutRef<"button">;
/** What Base UI hands to the `render` function of a trigger. */
type TriggerProps = HTMLProps<unknown>;
type Handler = (event: SyntheticEvent) => void;

/** All that a trigger of Base UI listens to; T-LM-06 fails when a new version listens to more. */
export const EVENTS = [
  "onPointerEnter",
  "onPointerDown",
  "onMouseDown",
  "onMouseMove",
  "onClick",
  "onKeyDown",
  "onKeyUp",
  "onFocus",
  "onBlur",
] as const;
const PRESSES: ReadonlySet<string> = new Set(["pointerdown", "mousedown", "click", "keydown"]);

/** The attributes that follow the state of the popup: `aria-expanded`, `data-popup-open` and the like. */
const attributesOf = (props: TriggerProps): Record<string, unknown> =>
  Object.fromEntries(Object.entries(props).filter(([name]) => /^(aria|data)-/.test(name)));

const setRef = <T,>(ref: Ref<T> | undefined, value: T | null): void => {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
};

/** Stands where Base UI renders its trigger, and gives all of it to the button that is there already. */
const Adopt = ({ props, adopt }: { props: TriggerProps; adopt: (props: TriggerProps) => void }) => {
  useLayoutEffect(() => adopt(props));
  return null;
};

export interface LateTriggerProps extends Omit<ButtonProps, "id" | (typeof EVENTS)[number]> {
  ref?: RefObject<HTMLButtonElement | null>;
  popup: "menu" | "dialog";
  /** Mounts the popup at once: it is open from the start. */
  isOpen?: boolean;
  /** The root of Base UI with its trigger, which takes both arguments, and its portal. */
  children: ReactNode;
  root: (trigger: { id: string; render: (props: TriggerProps) => ReactElement }) => ReactNode;
}

/**
 * The button of a menu or a dialog. The parts of Base UI are mounted with the first press or key, in the same
 * event, which opens the popup as every later one does: a header has two menus for each column, and most are
 * never opened. The button is one element from the start, so the focus, a press that is held and what a screen
 * reader knows of it stay as they are.
 */
export const LateTrigger = ({
  ref,
  popup,
  isOpen = false,
  children,
  root,
  ...props
}: LateTriggerProps) => {
  const id = useId();
  const [isMade, setIsMade] = useState(isOpen);
  const [attributes, setAttributes] = useState<Record<string, unknown>>();
  const own = useRef<HTMLButtonElement | null>(null);
  const [button] = useState(ref ?? own);
  const live = useRef<TriggerProps | undefined>(undefined);
  /** The ref of Base UI that has the button now. */
  const held = useRef<Ref<unknown>>(undefined);

  const [adopt] = useState(() => (next: TriggerProps): void => {
    live.current = next;
    const nextRef = next.ref as Ref<unknown> | undefined;
    if (held.current !== nextRef) {
      setRef(held.current, null);
      held.current = nextRef;
      setRef(nextRef, button.current);
    }
    const now = attributesOf(next);
    setAttributes((last) =>
      last !== undefined &&
      Object.keys({ ...last, ...now }).every((name) => Object.is(last[name], now[name]))
        ? last
        : now,
    );
  });
  // The button goes, or StrictMode takes it away for a moment.
  useLayoutEffect(
    () => () => {
      setRef(held.current, null);
      held.current = undefined;
    },
    [],
  );

  const pass =
    (name: (typeof EVENTS)[number]): Handler =>
    (event) => {
      const isTab = event.type === "keydown" && (event as KeyboardEvent).key === "Tab";
      if (!isMade && PRESSES.has(event.type) && !isTab) flushSync(() => setIsMade(true));
      (live.current?.[name] as Handler | undefined)?.(event);
    };

  return (
    <>
      <button
        type="button"
        tabIndex={0}
        aria-haspopup={popup}
        aria-expanded={false}
        {...props}
        {...attributes}
        {...Object.fromEntries(EVENTS.map((name) => [name, pass(name)]))}
        id={id}
        ref={button}
      >
        {children}
      </button>
      {isMade ? root({ id, render: (next) => <Adopt props={next} adopt={adopt} /> }) : null}
    </>
  );
};

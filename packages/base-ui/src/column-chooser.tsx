import { Popover } from "@base-ui/react/popover";
import type { GridApi } from "@bmesh/core";
import {
  useColumnChooser,
  useGridMessages,
  usePortalContainer,
  type ColumnChooserItem,
  type ColumnChooserModel,
  type ColumnChooserOptions,
  type FormatGridMessage,
} from "@bmesh/react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { directionOf, type Direction } from "./use-header-menu";

export interface BMeshColumnChooserProps<TRow> extends ColumnChooserOptions {
  api: GridApi<TRow>;
  /** Content of the button. Default: "Columns". */
  children?: ReactNode;
}

const ZONE_LABEL = {
  start: "bmesh.columns.zoneStart",
  main: "bmesh.columns.zoneMain",
  end: "bmesh.columns.zoneEnd",
} as const;
const ZONES = ["start", "main", "end"] as const;

interface Drop {
  readonly id: string;
  readonly placement: "before" | "after";
}

const ColumnRow = ({
  item,
  drop,
  model,
  format,
  startDrag,
  keepFocus,
}: {
  item: ColumnChooserItem;
  drop: Drop | undefined;
  model: ColumnChooserModel;
  format: FormatGridMessage;
  startDrag: (event: PointerEvent<HTMLButtonElement>, item: ColumnChooserItem) => void;
  keepFocus: (id: string) => void;
}) => {
  const alwaysShownId = useId();
  const handleKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (step === 0) return;
    event.preventDefault();
    if (step < 0 ? !item.canMoveUp : !item.canMoveDown) return;
    keepFocus(item.id);
    model.move(item.id, step);
  };
  return (
    <li
      data-bmesh-chooser-item={item.id}
      data-bmesh-chooser-drop={drop?.id === item.id ? drop.placement : undefined}
    >
      <button
        type="button"
        data-bmesh-chooser-grip=""
        aria-label={item.moveLabel}
        onKeyDown={handleKeyDown}
        onPointerDown={(event) => startDrag(event, item)}
      />
      <label>
        <input
          type="checkbox"
          checked={item.visible}
          disabled={item.alwaysShown}
          aria-describedby={item.alwaysShown ? alwaysShownId : undefined}
          onChange={(event) => model.setVisible(item.id, event.currentTarget.checked)}
        />
        <span>{item.label}</span>
      </label>
      {item.alwaysShown ? (
        <small id={alwaysShownId}>{format("bmesh.columns.alwaysShown")}</small>
      ) : null}
      {item.linked ? <small>{format("bmesh.columns.linked")}</small> : null}
    </li>
  );
};

/** The content of the dialog: it is mounted, and listens to the grid, only while it is open. */
const ColumnChooserPanel = <TRow,>({
  api,
  options,
}: {
  api: GridApi<TRow>;
  options: ColumnChooserOptions;
}) => {
  const model = useColumnChooser(api, options);
  const format = useGridMessages(api);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [drop, setDrop] = useState<Drop | undefined>(undefined);
  /** The grip that was moved: the browser drops the focus of an element that changes its place. */
  const focusRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const id = focusRef.current;
    focusRef.current = undefined;
    if (id === undefined) return;
    const row = [
      ...(listRef.current?.querySelectorAll<HTMLElement>("[data-bmesh-chooser-item]") ?? []),
    ].find((element) => element.dataset.bmeshChooserItem === id);
    row?.querySelector<HTMLElement>("[data-bmesh-chooser-grip]")?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: "nearest" });
  });

  /** A drag changes nothing until it is released, and Escape gives it up. */
  const startDrag = (event: PointerEvent<HTMLButtonElement>, item: ColumnChooserItem) => {
    if (event.button !== 0) return;
    const grip = event.currentTarget;
    const { pointerId } = event;
    const list = listRef.current;
    let target: Drop | undefined;
    grip.setPointerCapture?.(pointerId);
    const move = ({ clientY }: globalThis.PointerEvent) => {
      const over = [
        ...(grip.closest("ul")?.querySelectorAll<HTMLElement>("[data-bmesh-chooser-item]") ?? []),
      ].find((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        return clientY >= top && clientY <= bottom;
      });
      const box = over?.getBoundingClientRect();
      const id = over?.dataset.bmeshChooserItem;
      target =
        box === undefined || id === undefined || id === item.id
          ? undefined
          : { id, placement: clientY < box.top + box.height / 2 ? "before" : "after" };
      setDrop(target);
      // A long list scrolls while the pointer is at its edge.
      const edge = list?.getBoundingClientRect();
      if (list && edge) {
        if (clientY < edge.top + 16) list.scrollTop -= 8;
        else if (clientY > edge.bottom - 16) list.scrollTop += 8;
      }
    };
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", release);
      grip.removeEventListener("pointercancel", end);
      grip.removeEventListener("keydown", cancel, true);
      setDrop(undefined);
    };
    const release = () => {
      end();
      if (target === undefined) return;
      focusRef.current = item.id;
      model.moveTo(item.id, target.id, target.placement);
    };
    const cancel = (key: globalThis.KeyboardEvent) => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      end();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", release);
    grip.addEventListener("pointercancel", end);
    grip.addEventListener("keydown", cancel, true);
  };

  return (
    <>
      <Popover.Title>{format("bmesh.columns.title")}</Popover.Title>
      <p data-bmesh-chooser-count="">
        {format("bmesh.columns.count", { visible: model.visibleCount, total: model.total })}
      </p>
      <input
        type="search"
        value={model.search}
        aria-label={format("bmesh.columns.search")}
        placeholder={format("bmesh.columns.search")}
        onChange={(event) => model.setSearch(event.currentTarget.value)}
      />
      <div ref={listRef} data-bmesh-chooser-list="">
        {ZONES.map((zone) => {
          const items = model.items.filter((item) => item.zone === zone);
          if (items.length === 0) return null;
          return (
            <section key={zone}>
              <h3>{format(ZONE_LABEL[zone])}</h3>
              <ul role="list" aria-label={format(ZONE_LABEL[zone])}>
                {items.map((item) => (
                  <ColumnRow
                    key={item.id}
                    item={item}
                    drop={drop}
                    model={model}
                    format={format}
                    startDrag={startDrag}
                    keepFocus={(id) => {
                      focusRef.current = id;
                    }}
                  />
                ))}
              </ul>
            </section>
          );
        })}
        {model.items.length === 0 ? <p>{format("bmesh.columns.noMatch")}</p> : null}
      </div>
      <div data-bmesh-chooser-actions="">
        <button type="button" disabled={!model.canReset} onClick={() => model.reset()}>
          {format("bmesh.columns.reset")}
        </button>
        <Popover.Close>{format("bmesh.columns.close")}</Popover.Close>
      </div>
      {/* Its own live region: the page behind a dialog may be hidden from a screen reader. */}
      <div role="status" aria-live="polite" className="bmesh-status">
        {model.announcement}
      </div>
    </>
  );
};

/**
 * A button that opens the list of columns (R-PRO-25): search, show and hide, move with the pointer or
 * with ArrowUp and ArrowDown on a grip, and reset. Opening it renders nothing of the grid.
 */
export const BMeshColumnChooser = <TRow,>({
  api,
  children,
  ...options
}: BMeshColumnChooserProps<TRow>) => {
  const format = useGridMessages(api);
  const portalContainer = usePortalContainer(api);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [direction, setDirection] = useState<Direction>("ltr");
  return (
    <Popover.Root
      modal="trap-focus"
      onOpenChange={(open) => {
        if (open) setDirection(directionOf(triggerRef.current));
      }}
    >
      <Popover.Trigger ref={triggerRef} data-bmesh-chooser-trigger="">
        {children ?? format("bmesh.columns.title")}
      </Popover.Trigger>
      <Popover.Portal container={portalContainer}>
        <Popover.Positioner side="bottom" align="start" sideOffset={4}>
          <Popover.Popup data-bmesh-column-chooser="" dir={direction}>
            <ColumnChooserPanel api={api} options={options} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
};

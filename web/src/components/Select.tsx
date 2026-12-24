import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { CheckIcon, ChevronDownIcon } from "./icons";
import { useAnchoredPosition } from "./useAnchoredPosition";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
}

interface SelectProps<T extends string> {
  /** Nombre accesible del selector y de su lista; también es la etiqueta visible, salvo con `hideLabel`. */
  label: string;
  hideLabel?: boolean;
  value: string;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
}

const PAGE = 8;
/** Tiempo tras el que lo tecleado para buscar se olvida. */
const TYPEAHEAD_MS = 600;

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/**
 * Selector propio (patrón «select-only combobox» de ARIA): el foco se queda en el botón y la opción resaltada se indica con
 * `aria-activedescendant`. La lista se pinta dentro del diálogo que contenga al selector (si lo hay) o en `body`.
 * Como el `<select>` nativo, si `value` no está entre las opciones se muestra la primera.
 */
export function Select<T extends string>({ label, hideLabel, value, options, onChange, disabled }: SelectProps<T>) {
  const id = useId();
  const listId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  /** El resaltado lo ha movido el ratón: Tab no debe confirmarlo (podría cambiar, p. ej., un rol sin querer). */
  const hovered = useRef(false);
  const [container, setContainer] = useState<Element | null>(null);
  const [active, setActive] = useState(0);

  const selectedIndex = Math.max(0, options.findIndex((o) => o.value === value));
  const selected = options[selectedIndex];
  const open = container !== null && !disabled && options.length > 0;
  const activeIndex = Math.min(active, options.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  useAnchoredPosition(open, buttonRef, listRef, { minWidth: 200, maxHeight: 260 });

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector("[data-active]")?.scrollIntoView?.({ block: "nearest" });
  }, [open, activeIndex]);

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      const target = event.target as Node;
      if (!buttonRef.current?.contains(target) && !listRef.current?.contains(target)) setContainer(null);
    }
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  /** Resalta una opción desde el teclado. */
  function highlight(index: number) {
    hovered.current = false;
    setActive(index);
  }

  function show(index = selectedIndex) {
    highlight(index);
    setContainer(buttonRef.current?.closest('[role="dialog"]') ?? document.body);
  }

  function close() {
    setContainer(null);
  }

  function choose(index: number) {
    close();
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
  }

  /** Busca por el principio de la etiqueta; repetir una letra recorre las que empiezan por ella. */
  function search(key: string, at: number) {
    const text = (at - typed.current.at > TYPEAHEAD_MS ? "" : typed.current.text) + fold(key);
    typed.current = { text, at };
    const repeated = [...text].every((c) => c === text[0]);
    const needle = repeated ? text[0]! : text;
    const start = (open ? activeIndex : selectedIndex) + (repeated ? 1 : 0);
    for (let step = 0; step < options.length; step++) {
      const index = (start + step) % options.length;
      if (fold(options[index]!.label).startsWith(needle)) {
        if (open) highlight(index);
        else show(index);
        return;
      }
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    const { key } = event;
    const last = options.length - 1;
    const typing = event.timeStamp - typed.current.at <= TYPEAHEAD_MS && typed.current.text !== "";
    if (key === "Escape") {
      // Cierra solo la lista: el diálogo o el panel que la contiene no debe enterarse.
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (key === "Tab") {
      if (!open) return;
      if (hovered.current) close();
      else choose(activeIndex);
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && (key !== " " || typing)) {
      event.preventDefault();
      search(key, event.timeStamp);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown", "Enter", " "].includes(key)) return;
    event.preventDefault();
    if (!open) {
      show(key === "Home" ? 0 : key === "End" ? last : selectedIndex);
      return;
    }
    if (key === "Enter" || key === " " || (key === "ArrowUp" && event.altKey)) choose(activeIndex);
    else if (key === "Home") highlight(0);
    else if (key === "End") highlight(last);
    else {
      const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? PAGE : -PAGE;
      highlight(Math.max(0, Math.min(last, activeIndex + step)));
    }
  }

  return (
    <>
      {!hideLabel && <label htmlFor={id}>{label}</label>}
      <button
        ref={buttonRef}
        id={id}
        type="button"
        className="select-trigger ghost"
        role="combobox"
        aria-label={hideLabel ? label : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(activeIndex) : undefined}
        disabled={disabled}
        title={selected?.label}
        onClick={() => {
          buttonRef.current?.focus();
          if (open) close();
          else show();
        }}
        onKeyDown={onKeyDown}
        // El navegador activa un botón al soltar Espacio aunque se haya cancelado la pulsación.
        onKeyUp={(e) => e.key === " " && e.preventDefault()}
        onBlur={close}
      >
        <span className="select-value">{selected?.label}</span>
        <ChevronDownIcon size={16} />
      </button>
      {open &&
        createPortal(
          // Sin foco propio: cancelar `mousedown` lo mantiene en el botón (también al usar la barra de desplazamiento).
          <ul ref={listRef} id={listId} className="select-list" role="listbox" aria-label={label} onMouseDown={(e) => e.preventDefault()}>
            {options.map((option, index) => (
              <li
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={index === selectedIndex}
                data-active={index === activeIndex ? "" : undefined}
                onPointerMove={() => {
                  hovered.current = true;
                  setActive(index);
                }}
                onClick={() => choose(index)}
              >
                <span>{option.label}</span>
                {index === selectedIndex && <CheckIcon size={14} />}
              </li>
            ))}
          </ul>,
          container,
        )}
    </>
  );
}

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { Select } from "./Select";

const OPTIONS = [
  { value: "a", label: "Alfa" },
  { value: "b", label: "Beta" },
  { value: "c", label: "Cítara" },
  { value: "d", label: "Coro" },
];

afterEach(cleanup);

const change = vi.fn();

function Harness({ initial = "a", disabled = false }: { initial?: string; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <Select
      label="Letra"
      value={value}
      options={OPTIONS}
      disabled={disabled}
      onChange={(next) => {
        change(next);
        setValue(next);
      }}
    />
  );
}

const combo = () => screen.getByRole("combobox", { name: "Letra" }) as HTMLButtonElement;
const key = (k: string) => fireEvent.keyDown(combo(), { key: k });
const active = () => document.getElementById(combo().getAttribute("aria-activedescendant")!)!.textContent;

describe("Select", () => {
  it("la etiqueta lo nombra, muestra el valor y abre la lista al hacer clic", () => {
    change.mockClear();
    render(<Harness initial="b" />);
    expect(screen.getByLabelText("Letra")).toBe(combo());
    expect(combo().textContent).toBe("Beta");
    expect(combo().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.click(combo());
    expect(combo().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("listbox", { name: "Letra" }).id).toBe(combo().getAttribute("aria-controls"));
    expect(screen.getByRole("option", { name: "Beta" }).getAttribute("aria-selected")).toBe("true");
    expect(active()).toBe("Beta");

    fireEvent.click(screen.getByRole("option", { name: "Coro" }));
    expect(change).toHaveBeenCalledWith("d");
    expect(combo().textContent).toBe("Coro");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("se maneja con flechas, Home, End y Enter o Espacio", () => {
    change.mockClear();
    render(<Harness />);
    key("ArrowDown");
    expect(active()).toBe("Alfa");
    key("ArrowDown");
    expect(active()).toBe("Beta");
    key("End");
    key("ArrowDown");
    expect(active()).toBe("Coro");
    key("Home");
    key("ArrowUp");
    expect(active()).toBe("Alfa");
    key("End");
    key("Enter");
    expect(change).toHaveBeenLastCalledWith("d");
    key(" ");
    key("ArrowUp");
    key(" ");
    expect(change).toHaveBeenLastCalledWith("c");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Tab elige la opción resaltada y Escape la descarta", () => {
    change.mockClear();
    render(<Harness />);
    key("ArrowDown");
    key("ArrowDown");
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(change).not.toHaveBeenCalled();
    key("ArrowDown");
    key("ArrowDown");
    key("Tab");
    expect(change).toHaveBeenCalledWith("b");
  });

  it("Tab no confirma lo resaltado con el ratón, pero sí si después se mueve con el teclado", () => {
    change.mockClear();
    render(<Harness />);
    key("ArrowDown");
    fireEvent.pointerMove(screen.getByRole("option", { name: "Beta" }));
    expect(active()).toBe("Beta");
    key("Tab");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(combo());
    fireEvent.pointerMove(screen.getByRole("option", { name: "Beta" }));
    key("ArrowDown");
    key("Tab");
    expect(change).toHaveBeenCalledWith("c");
  });

  it("escribir busca por el principio, sin distinguir tildes, y repetir la letra recorre las opciones", () => {
    render(<Harness />);
    key("c");
    expect(active()).toBe("Cítara");
    key("c");
    expect(active()).toBe("Coro");
    key("Escape");
    cleanup();
    render(<Harness />);
    key("c");
    key("i");
    expect(active()).toBe("Cítara");
  });

  it("elegir lo ya seleccionado no avisa de un cambio", () => {
    change.mockClear();
    render(<Harness />);
    fireEvent.click(combo());
    fireEvent.click(screen.getByRole("option", { name: "Alfa" }));
    expect(change).not.toHaveBeenCalled();
  });

  it("se cierra al pulsar fuera y al perder el foco", () => {
    render(<Harness />);
    fireEvent.click(combo());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(combo());
    fireEvent.blur(combo());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("deshabilitado no se abre", () => {
    render(<Harness disabled />);
    expect(combo().disabled).toBe(true);
    fireEvent.click(combo());
    key("ArrowDown");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("dentro de un diálogo la lista se pinta en él y Escape cierra la lista antes que el diálogo", () => {
    const close = vi.fn();
    render(
      <Modal title="Prueba" onClose={close}>
        <Harness />
      </Modal>,
    );
    fireEvent.click(combo());
    expect(screen.getByRole("dialog").contains(screen.getByRole("listbox"))).toBe(true);
    key("Escape");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(close).not.toHaveBeenCalled();
    key("Escape");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("si abajo no cabe, la lista se abre hacia arriba sin salirse de la ventana", () => {
    render(<Harness />);
    const bottom = window.innerHeight - 10;
    combo().getBoundingClientRect = () => ({ top: bottom - 40, bottom, left: window.innerWidth - 60, width: 50, height: 40, right: window.innerWidth - 10, x: 0, y: 0, toJSON: () => "" });
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(160);
    fireEvent.click(combo());
    const list = screen.getByRole("listbox");
    expect(list.dataset.placement).toBe("top");
    expect(list.style.bottom).toBe("54px");
    expect(parseFloat(list.style.left) + parseFloat(list.style.width)).toBeLessThanOrEqual(window.innerWidth - 8);
    height.mockRestore();
  });
});

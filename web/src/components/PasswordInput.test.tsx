import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasswordInput } from "./PasswordInput";

afterEach(cleanup);

describe("PasswordInput", () => {
  it("el ojo muestra y oculta sin enviar el formulario ni añadir barra o lista", () => {
    const submit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(
      <form onSubmit={submit}>
        <PasswordInput label="Contraseña" autoComplete="current-password" />
      </form>,
    );
    const input = screen.getByLabelText("Contraseña") as HTMLInputElement;
    const toggle = screen.getByRole("button", { name: "Mostrar contraseña" });
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("current-password");
    expect(input.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(toggle);
    expect(input.type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(input.type).toBe("password");
    expect(screen.queryByRole("list")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("enlaza el error con el campo", () => {
    render(<PasswordInput label="Contraseña" error="Falta la contraseña." />);
    const input = screen.getByLabelText("Contraseña");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("Falta la contraseña.");
  });
});

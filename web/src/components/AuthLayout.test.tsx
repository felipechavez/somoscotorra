import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import { AuthLayout } from "./AuthLayout";

afterEach(cleanup);

const renderLayout = () =>
  render(
    <AuthLayout title="Titular" subtitle="Subtítulo" footer={<p>Enlaces del formulario</p>}>
      <button type="button">Contenido</button>
    </AuthLayout>,
  );

describe("AuthLayout", () => {
  it("pinta logo, un único h1, subtítulo, contenido y el pie sin enlaces", () => {
    const { container } = renderLayout();
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Titular");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/images/cotorra-isotipo-128.png");
    expect(screen.getByText("Subtítulo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Contenido" })).toBeTruthy();
    expect(screen.getByText("Enlaces del formulario")).toBeTruthy();
    expect(screen.getByText(`© ${new Date().getFullYear()} Cotorra`)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(container.textContent).not.toMatch(/¿La olvidaste\?|Privacidad|Términos/);
    expect(container.querySelector("[style]")).toBeNull();
  });

  it("el pie muestra la versión de package.json", () => {
    const { container } = renderLayout();
    expect(container.querySelector(".auth-footer")?.textContent).toBe(`© ${new Date().getFullYear()} Cotorra · v${version}`);
  });

  it("el panel es decorativo: oculto a los lectores, sin enfocables ni temporizadores", () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const { container } = renderLayout();
    const preview = container.querySelector("aside")!;
    expect(preview.getAttribute("aria-hidden")).toBe("true");
    expect(preview.querySelector("a[href], button, input, select, textarea, [tabindex]")).toBeNull();
    expect(interval).not.toHaveBeenCalled();
  });
});

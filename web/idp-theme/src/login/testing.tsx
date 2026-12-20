import { render, screen } from "@testing-library/react";
import { createGetKcContextMock } from "keycloakify/login/KcContext";
import type { KcContext } from "keycloakify/login/KcContext";
import KcPage from "./KcPage";

// Solo para las pruebas: `kcContext` simulado, como el que Keycloak inyecta en la página.
const { getKcContextMock } = createGetKcContextMock({ kcContextExtension: { properties: {} }, kcContextExtensionPerPage: {} });

/** Errores de Keycloak por campo. */
export const fieldErrors = (errors: Record<string, string>) => ({
  existsError: (...names: string[]) => names.some((name) => name in errors),
  get: (name: string) => errors[name] ?? "",
  exists: (name: string) => name in errors,
});

export const mockContext = (pageId: KcContext["pageId"], overrides: Record<string, unknown> = {}) =>
  getKcContextMock({
    pageId,
    overrides: { locale: { currentLanguageTag: "es" }, messagesPerField: fieldErrors({}), ...overrides } as never,
  }) as KcContext;

/** Pinta una página del tema y espera a que aparezca su titular. */
export async function renderPage(pageId: KcContext["pageId"], overrides: Record<string, unknown> = {}) {
  const view = render(<KcPage kcContext={mockContext(pageId, overrides)} />);
  await screen.findByRole("heading", { level: 1 });
  return view;
}

export const title = () => screen.getByRole("heading", { level: 1 }).textContent;
export const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

/** Texto que describe el campo (ayudas y errores enlazados con `aria-describedby`). */
export const description = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");

/** Valores que enviaría el formulario de un botón. */
export const submitted = (button: HTMLElement) =>
  Object.fromEntries(new FormData((button as HTMLButtonElement).form!, button as HTMLButtonElement));

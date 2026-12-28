import { within } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect } from "vitest";

/** Trazos del `svg` de un icono, para saber cuál es y no solo que hay uno. */
export function drawing(element: Element | ReactElement): string {
  if (element instanceof Element) return element.querySelector("svg")!.innerHTML;
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(element);
  return holder.querySelector("svg")!.innerHTML;
}

/** Botón de solo icono: nombre accesible, `title`, el icono esperado y ningún texto. */
export function iconButton(name: string, icon: ReactElement, { title = name, scope = document.body }: { title?: string; scope?: HTMLElement } = {}): HTMLElement {
  const button = within(scope).getByRole("button", { name });
  expect(button.getAttribute("title")).toBe(title);
  expect(button.querySelectorAll("svg")).toHaveLength(1);
  expect(drawing(button)).toBe(drawing(icon));
  expect(button.textContent).toBe("");
  return button;
}

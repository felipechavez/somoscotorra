import { describe, expect, it } from "vitest";

// El correo es FreeMarker que rellena Keycloak: aquí se comprueban los archivos; el correo real, en las e2e.
const files = import.meta.glob<string>("./email/**/*.{ftl,properties}", { query: "?raw", import: "default", eager: true });
const read = (path: string) => {
  const content = files[`./email/${path}`];
  if (content === undefined) throw new Error(`Falta email/${path}`);
  return content.replace(/\r\n/g, "\n");
};

const html = () => read("html/password-reset.ftl");
const text = () => read("text/password-reset.ftl");
const messages = () =>
  new Map(
    read("messages/messages_es.properties")
      .split("\n")
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
/** Claves que pide una plantilla con `msg("...")`. */
const keys = (template: string) => [...template.matchAll(/msg\("([^"]+)"/g)].map((match) => match[1]!);
/** Expresiones `${...}` de una plantilla. */
const expressions = (template: string) => [...template.matchAll(/\$\{([^}]+)\}/g)].map((match) => match[1]!);

describe("correo de recuperación", () => {
  it("hereda de base, para que los demás correos sigan saliendo", () => {
    expect(read("theme.properties")).toMatch(/^parent=base$/m);
  });

  it("tiene versión HTML y de texto, cada una con su formato de salida", () => {
    expect(html().startsWith('<#ftl output_format="HTML">\n')).toBe(true);
    expect(text().startsWith('<#ftl output_format="plainText">\n')).toBe(true);
    expect(html()).toContain('href="${link}"');
    expect(text()).toContain("\n${link}\n");
    // Sin `?no_esc`, el enlace y los textos se escapan en HTML.
    expect(html()).not.toContain("no_esc");
  });

  it.each([["HTML", html], ["texto", text]])("la versión %s no lleva URL externas, imágenes ni datos del usuario", (_, template) => {
    const content = template();
    expect(content).not.toMatch(/https?:|\/\/|url\(|@import|<img|<link|<style|<script|<svg|src=/i);
    expect(content).not.toMatch(/\b(user|realmName|properties)\b\s*[.}?!)]/);
    for (const expression of expressions(content)) {
      expect(expression).toMatch(/^(link|msg\(".*\)|locale\.language|ltr\?then\('ltr','rtl'\))$/);
    }
    for (const [, href] of content.matchAll(/href="([^"]*)"/g)) expect(href).toBe("${link}");
  });

  it("las dos versiones dicen lo mismo: qué es, cuánto dura, el segundo factor y qué hacer si no se pidió", () => {
    const common = ["cotorraResetIntro", "cotorraResetExpiry", "cotorraResetSecondFactor", "cotorraResetIgnore"];
    for (const template of [html(), text()]) {
      expect(keys(template)).toEqual(expect.arrayContaining(common));
      expect(template).toContain("linkExpirationFormatter(linkExpiration)");
    }
  });

  it("todas las claves existen en español, con el asunto, y sin URL", () => {
    const known = messages();
    for (const key of ["passwordResetSubject", ...keys(html()), ...keys(text())]) expect(known.get(key), key).toBeTruthy();
    expect(known.get("passwordResetSubject")).toBe("Restablece tu contraseña de Cotorra");
    expect(known.get("cotorraResetExpiry")).toContain("{0}");
    expect(known.get("cotorraResetIgnore")).toContain("ignora este correo: tu contraseña no cambia");
    for (const value of known.values()) expect(value).not.toMatch(/https?:|@|'/);
  });
});

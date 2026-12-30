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
/** Lo único que admiten las plantillas, sin contar el logo del HTML. */
const ALLOWED = /^(link|msg\(".*\)|locale\.language|ltr\?then\('ltr','rtl'\))$/;
/** El logo sale del origen de Keycloak, nunca del enlace (ficha 018): así la clave no llega a la URL de la imagen. */
const LOGO = "${url.resourcesUrl?keep_before('/idp/')}/images/cotorra-isotipo-128.png";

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

  it.each([["HTML", html], ["texto", text]])("la versión %s no lleva URL externas, estilos externos ni datos del usuario", (_, template) => {
    const content = template();
    expect(content).not.toMatch(/https?:|\/\/|url\(|@import|<link|<style|<script|<svg/i);
    expect(content).not.toMatch(/\b(user|realmName|properties)\b\s*[.}?!)]/);
    // Sin más directivas ni macros que la cabecera: no se puede copiar el enlace a otra variable.
    expect([...content.matchAll(/<\/?[#@](?!--)\w*/g)].map((m) => m[0])).toEqual(["<#ftl"]);
    for (const [, href] of content.matchAll(/href="([^"]*)"/g)) expect(href).toBe("${link}");
  });

  it("la versión de texto no lleva imágenes ni más expresiones que el enlace y los textos", () => {
    expect(text()).not.toMatch(/<img|src=/i);
    for (const expression of expressions(text())) expect(expression).toMatch(ALLOWED);
  });

  it("la única imagen del HTML es el logo, decorativo y de 40 px", () => {
    const images = html().match(/<img\b[^>]*>/gi) ?? [];
    expect(images).toHaveLength(1);
    const attributes = new Map([...images[0]!.matchAll(/\s([\w-]+)="([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
    expect(attributes.get("src")).toBe(LOGO);
    expect(attributes.get("alt")).toBe("");
    expect(attributes.get("width")).toBe("40");
    expect(attributes.get("height")).toBe("40");
    // Ninguna otra forma de pedir un recurso, tampoco sin comillas ni desde un comentario.
    expect(html().match(/src\s*=/gi)).toHaveLength(1);
    expect(html()).not.toMatch(/srcset|background\s*=|background-image|poster\s*=|<picture|<video|<audio|<iframe|<object|<embed/i);
  });

  it("en el HTML, la única expresión nueva es la del logo y el enlace solo es el destino del botón y del pie", () => {
    // `keep_before('/idp/')` lleva comillas y paréntesis pero no llaves: la expresión se captura entera.
    const logoExpression = LOGO.slice(2, LOGO.indexOf("}"));
    const others = expressions(html()).filter((expression) => expression !== logoExpression);
    expect(expressions(html())).toHaveLength(others.length + 1);
    for (const expression of others) expect(expression).toMatch(ALLOWED);

    expect(expressions(html()).filter((expression) => /\blink\b/.test(expression))).toEqual(["link", "link"]);
    const toLink = expect.stringContaining('href="${link}"');
    expect(html().match(/<a\b[^>]*>/gi)).toEqual([toLink, toLink]);
    // Nunca como texto visible ni dentro de otro atributo: quitados los dos destinos, no queda.
    expect(html().replaceAll('href="${link}"', "")).not.toContain("${link}");
    expect(html()).toContain('>${msg("cotorraResetFallbackLink")}</a>.');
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

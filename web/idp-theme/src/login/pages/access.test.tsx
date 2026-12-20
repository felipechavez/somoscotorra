import { cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PASSWORD_MISMATCH_ERROR, PASSWORD_POLICY_ERROR } from "../../../../src/components/passwordPolicy";
import { useI18n } from "../i18n";
import { description, fieldErrors, input, mockContext, renderPage, submitted, title } from "../testing";

afterEach(cleanup);

const VALIDA = "Clave-Ficticia-1";
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
/** `false` si la página ha cancelado el envío. */
const submit = (name: string) => fireEvent.submit(screen.getByRole("button", { name }).closest("form")!);
const rules = () =>
  within(screen.getByRole("list", { name: "Requisitos de la contraseña" })).getAllByRole("listitem").map((item) => item.textContent);

describe("login", () => {
  const context = { realm: { registrationAllowed: true }, url: { loginAction: "/accion" } };

  it("usa los nombres de Keycloak, el ojo sin barra y enlaza al registro de la app", async () => {
    const { container } = await renderPage("login.ftl", context);
    expect(title()).toBe("Vuelve a la conversación.");
    expect(input("Correo electrónico").name).toBe("username");
    expect(input("Contraseña").name).toBe("password");
    expect(screen.getByRole("button", { name: "Mostrar contraseña" }).querySelector("svg")).not.toBeNull();
    expect(screen.queryByRole("list", { name: "Requisitos de la contraseña" })).toBeNull();
    expect(screen.getByRole("link", { name: "Regístrate" }).getAttribute("href")).toBe("/register");
    expect(container.querySelector("form")?.getAttribute("action")).toBe("/accion");
    expect(container.querySelector("[style]")).toBeNull();
  });

  it("con el registro de Keycloak cerrado sigue enlazando al registro de la app", async () => {
    await renderPage("login.ftl", { realm: { registrationAllowed: false }, url: { loginAction: "/accion" } });
    expect(screen.getByRole("link", { name: "Regístrate" }).getAttribute("href")).toBe("/register");
  });

  it("enlaza el error de Keycloak con la contraseña, una sola vez y como texto", async () => {
    await renderPage("login.ftl", {
      ...context,
      messagesPerField: fieldErrors({ username: "Usuario o contrase&ntilde;a incorrectos." }),
      message: { type: "error", summary: "Usuario o contraseña incorrectos." },
    });
    expect(description(input("Contraseña"))).toBe("Usuario o contraseña incorrectos.");
    expect(input("Contraseña").getAttribute("aria-invalid")).toBe("true");
    expect(input("Correo electrónico").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getAllByText("Usuario o contraseña incorrectos.")).toHaveLength(1);
  });

  it("al reautenticar solo pide la contraseña, sin registro, y permite usar otra cuenta", async () => {
    await renderPage("login.ftl", {
      ...context,
      usernameHidden: true,
      auth: { showUsername: true, attemptedUsername: "usuario@example.com" },
    });
    expect(screen.queryByLabelText("Correo electrónico")).toBeNull();
    expect(screen.queryByRole("link", { name: "Regístrate" })).toBeNull();
    expect(screen.getByRole("link", { name: "Usar otra cuenta" })).toBeTruthy();
  });

  it("desactiva el botón al enviar", async () => {
    await renderPage("login.ftl", context);
    submit("Entrar");
    expect((screen.getByRole("button", { name: "Entrando…" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("registro", () => {
  const context = { url: { registrationAction: "/alta", loginUrl: "/entrar" } };
  const fill = (password: string, confirm: string) => {
    type("Contraseña", password);
    type("Repite la contraseña", confirm);
  };

  it("pide los campos que espera Keycloak, con barra, lista y repetición como la web", async () => {
    await renderPage("register.ftl", context);
    expect(title()).toBe("Únete a la conversación.");
    expect([input("Correo electrónico"), input("Nombre visible"), input("Contraseña"), input("Repite la contraseña")].map((i) => i.name))
      .toEqual(["email", "displayName", "password", "password-confirm"]);
    expect(rules().every((text) => text?.endsWith("(pendiente)"))).toBe(true);
    type("Contraseña", "abc");
    expect(rules().filter((text) => text?.endsWith("(cumplido)"))).toEqual(["Una letra minúscula (a-z) (cumplido)"]);
    expect(description(input("Contraseña"))).toContain("Débil");
    type("Contraseña", VALIDA);
    expect(document.querySelector(".password-strength")?.getAttribute("data-level")).toBe("4");
    expect(description(input("Contraseña"))).toContain("Al menos 10 caracteres");
    expect(screen.getByRole("link", { name: "Inicia sesión" }).getAttribute("href")).toBe("/entrar");
  });

  it.each([
    ["corta", "corta", PASSWORD_POLICY_ERROR, "Contraseña"],
    [VALIDA, "Otra-Ficticia-2", PASSWORD_MISMATCH_ERROR, "Repite la contraseña"],
  ])("no envía «%s» repetida como «%s»", async (password, confirm, message, label) => {
    await renderPage("register.ftl", context);
    fill(password, confirm);
    expect(submit("Crear cuenta")).toBe(false);
    expect(description(input(label))).toContain(message);
    expect(input(label).getAttribute("aria-invalid")).toBe("true");
  });

  it("envía una contraseña válida y repetida", async () => {
    await renderPage("register.ftl", context);
    fill(VALIDA, VALIDA);
    expect(submit("Crear cuenta")).toBe(true);
  });

  it("muestra los errores de Keycloak en su campo", async () => {
    await renderPage("register.ftl", { ...context, messagesPerField: fieldErrors({ password: "Rechazada por el servidor." }) });
    expect(description(input("Contraseña"))).toContain("Rechazada por el servidor.");
  });

  it("todos los controles se alcanzan con el teclado", async () => {
    const { container } = await renderPage("register.ftl", context);
    const controls = [...container.querySelectorAll<HTMLElement>("main :is(input:not([type=hidden]), button, a[href])")];
    expect(controls).toHaveLength(7);
    for (const control of controls) expect(control.tabIndex).toBe(0);
  });
});

describe("cambio de contraseña", () => {
  const context = { url: { loginAction: "/accion" }, isAppInitiatedAction: true };

  it("usa los nombres de Keycloak y no envía una repetición distinta", async () => {
    await renderPage("login-update-password.ftl", context);
    expect(title()).toBe("Elige una contraseña nueva.");
    expect(input("Contraseña nueva").name).toBe("password-new");
    expect(input("Repite la contraseña nueva").name).toBe("password-confirm");
    expect(screen.getByRole("list", { name: "Requisitos de la contraseña" })).toBeTruthy();
    type("Contraseña nueva", VALIDA);
    type("Repite la contraseña nueva", "Otra-Ficticia-2");
    expect(submit("Guardar contraseña")).toBe(false);
    expect(description(input("Repite la contraseña nueva"))).toContain(PASSWORD_MISMATCH_ERROR);
  });

  it("«Cancelar» envía sin validar la contraseña", async () => {
    await renderPage("login-update-password.ftl", context);
    const cancel = screen.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement;
    const event = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: cancel });
    expect(cancel.form!.dispatchEvent(event)).toBe(true);
    expect(submitted(cancel)).toMatchObject({ "cancel-aia": "true" });
  });
});

describe("error, información y páginas por defecto", () => {
  it("el error se anuncia como alerta y sin HTML", async () => {
    await renderPage("error.ftl", { message: { type: "error", summary: "Sesi&oacute;n <b>caducada</b>." }, client: { baseUrl: "/" } });
    expect(screen.getByRole("alert").textContent).toBe("Sesión caducada.");
    expect(screen.getByRole("link", { name: "Volver a Cotorra" })).toBeTruthy();
  });

  it("la información ofrece continuar", async () => {
    await renderPage("info.ftl", {
      message: { type: "info", summary: "Acción pendiente" },
      messageHeader: undefined,
      actionUri: "/seguir",
      skipLink: false,
    });
    expect(title()).toBe("Acción pendiente");
    expect(screen.getByRole("link", { name: "Continuar" }).getAttribute("href")).toBe("/seguir");
  });

  it("una página por defecto de Keycloakify va dentro del marco de la app", async () => {
    const { container } = await renderPage("login-page-expired.ftl");
    await waitFor(() => expect(container.querySelector(".auth-layout .auth-form a")).not.toBeNull());
  });
});

describe("mensajes", () => {
  it("el de la política del realm es el mismo que el de la web", async () => {
    const kcContext = mockContext("login.ftl");
    const { result } = renderHook(() => useI18n({ kcContext }));
    await waitFor(() => expect(result.current.i18n.isFetchingTranslations).toBe(false));
    const { msgStr } = result.current.i18n;
    for (const key of ["invalidPasswordRegexPatternMessage", "invalidPasswordMinLengthMessage", "invalidPasswordMaxLengthMessage"] as const) {
      expect(msgStr(key)).toBe(PASSWORD_POLICY_ERROR);
    }
    expect(msgStr("accountTemporarilyDisabledMessage")).toBe(msgStr("invalidUserMessage"));
  });
});

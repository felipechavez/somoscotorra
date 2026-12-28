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

describe("recuperación por correo", () => {
  const forgot = () => screen.queryByRole("link", { name: "¿La olvidaste?" });
  const realm = { resetPasswordAllowed: true };
  const url = { loginAction: "/accion", loginUrl: "/entrar", loginResetCredentialsUrl: "/recuperar" };
  const reachable = (container: HTMLElement) => {
    const controls = [...container.querySelectorAll<HTMLElement>("main :is(input:not([type=hidden]), button, a[href])")];
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control.tabIndex).toBe(0);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(container.querySelector("[style]")).toBeNull();
    return controls.length;
  };

  it("la entrada ofrece «¿La olvidaste?» con la función activa", async () => {
    const { container } = await renderPage("login.ftl", { realm, url });
    expect(forgot()?.getAttribute("href")).toBe("/recuperar");
    // Correo, contraseña, ojo, «¿La olvidaste?», «Entrar» y «Regístrate».
    expect(reachable(container)).toBe(6);
  });

  it("no la ofrece con la función apagada", async () => {
    await renderPage("login.ftl", { realm: { resetPasswordAllowed: false }, url });
    expect(forgot()).toBeNull();
  });

  it("no la ofrece al reautenticar", async () => {
    await renderPage("login.ftl", { realm, url, usernameHidden: true });
    expect(forgot()).toBeNull();
  });

  it("la página envía `username` a la acción de Keycloak y permite volver", async () => {
    const { container } = await renderPage("login-reset-password.ftl", { url, auth: {} });
    expect(title()).toBe("Recupera tu contraseña.");
    const field = input("Correo electrónico");
    expect(field.name).toBe("username");
    const send = screen.getByRole("button", { name: "Enviar enlace" }) as HTMLButtonElement;
    expect(send.form?.getAttribute("action")).toBe("/accion");
    expect(send.form?.getAttribute("method")).toBe("post");
    type("Correo electrónico", "usuario@example.com");
    expect(submitted(send)).toEqual({ username: "usuario@example.com" });
    expect(screen.getByRole("link", { name: "Volver" }).getAttribute("href")).toBe("/entrar");
    expect(reachable(container)).toBe(3);
    fireEvent.submit(send.form!);
    expect((screen.getByRole("button", { name: "Enviando…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("muestra el error de Keycloak en el campo, una sola vez", async () => {
    await renderPage("login-reset-password.ftl", {
      url,
      auth: {},
      messagesPerField: fieldErrors({ username: "Escribe tu correo electr&oacute;nico." }),
      message: { type: "error", summary: "Escribe tu correo electrónico." },
    });
    expect(description(input("Correo electrónico"))).toBe("Escribe tu correo electrónico.");
    expect(input("Correo electrónico").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getAllByText("Escribe tu correo electrónico.")).toHaveLength(1);
  });

  /** Los textos del tema, los mismos que el servidor pone en `message.summary`. */
  const themeMessages = async () => {
    const kcContext = mockContext("login.ftl");
    const { result } = renderHook(() => useI18n({ kcContext }));
    await waitFor(() => expect(result.current.i18n.isFetchingTranslations).toBe(false));
    return result.current.i18n.msgStr;
  };

  it("el aviso de correo enviado se anuncia como estado y no confirma que la cuenta exista", async () => {
    const summary = (await themeMessages())("emailSentMessage");
    expect(summary).toBe(
      "Si hay una cuenta con ese correo, recibirás un enlace para elegir una contraseña nueva. Caduca en 15 minutos. Revisa también el correo no deseado.",
    );
    await renderPage("login.ftl", { realm, url, message: { type: "success", summary } });
    expect(screen.getByRole("status").textContent).toBe(summary);
    expect(screen.getByRole("status").className).toBe("kc-notice");
  });

  it.each(["info", "warning"])("un mensaje `%s` sigue como texto de ayuda, sin recuadro", async (type) => {
    await renderPage("login.ftl", { realm, url, message: { type, summary: "Aviso" } });
    expect(screen.getByRole("status").className).toBe("hint");
  });

  it("el enlace caducado y el usado tienen texto propio que invita a pedir otro", async () => {
    const msg = await themeMessages();
    for (const key of ["expiredActionMessage", "expiredActionTokenNoSessionMessage", "expiredActionTokenSessionExistsMessage"] as const) {
      expect(msg(key)).toContain("Para pedir otro, entra en Cotorra y pulsa «¿La olvidaste?».");
    }
    expect(msg("expiredActionMessage")).toContain("ya se ha usado");
    expect(msg("expiredActionTokenNoSessionMessage")).toContain("ha caducado");
  });

  it.each([
    ["sin cliente", { client: undefined }],
    ["con un cliente sin URL", { client: { clientId: "cotorra-api", baseUrl: undefined } }],
  ])("la página de error %s enlaza a /login", async (_, overrides) => {
    const { container } = await renderPage("error.ftl", { message: { type: "error", summary: "Este enlace ha caducado." }, ...overrides });
    expect(screen.getByRole("alert").textContent).toBe("Este enlace ha caducado.");
    expect(screen.getByRole("link", { name: "Volver a Cotorra" }).getAttribute("href")).toBe("/login");
    reachable(container);
  });

  it("la página de error con URL la conserva, y con `skipLink` no enlaza", async () => {
    const message = { type: "error", summary: "Error" };
    await renderPage("error.ftl", { message, client: { baseUrl: "/inicio" } });
    expect(screen.getByRole("link", { name: "Volver a Cotorra" }).getAttribute("href")).toBe("/inicio");
    cleanup();
    await renderPage("error.ftl", { message, client: { baseUrl: undefined }, skipLink: true });
    expect(screen.queryByRole("link")).toBeNull();
  });

  const info = { messageHeader: undefined, requiredActions: undefined, pageRedirectUri: undefined, actionUri: undefined, skipLink: false };

  const updated = { ...info, messageHeader: "accountUpdatedTitle", message: { type: "success", summary: "Tu cuenta se ha actualizado." } };

  it("al terminar se lee «Contraseña cambiada» y se puede volver a Cotorra", async () => {
    const { container } = await renderPage("info.ftl", { ...updated, client: { clientId: "cotorra-api", baseUrl: undefined } });
    expect(title()).toBe("Contraseña cambiada");
    expect(screen.getByRole("status").textContent).toContain("en el navegador o en la app de escritorio");
    expect(screen.getByRole("link", { name: "Volver a Cotorra" }).getAttribute("href")).toBe("/login");
    reachable(container);
  });

  it("una acción enviada por un administrador no dice que se haya cambiado la contraseña", async () => {
    const server = { "x-keycloakify": { messages: { accountUpdatedTitle: "Cuenta actualizada" }, realmMessageBundleUserProfile: {}, realmMessageBundleTermsKey: {} } };
    await renderPage("info.ftl", { ...updated, ...server, client: { clientId: "_system", baseUrl: undefined }, skipLink: true });
    await waitFor(() => expect(title()).toBe("Cuenta actualizada"));
    expect(screen.getByRole("status").textContent).toBe("Tu cuenta se ha actualizado.");
  });

  it.each([
    ["otro encabezado", "otroEncabezado"],
    ["ningún encabezado", undefined],
  ])("con el cliente de la app y %s no dice «Contraseña cambiada»", async (_, messageHeader) => {
    await renderPage("info.ftl", { ...info, messageHeader, message: { type: "info", summary: "Aviso" }, client: { clientId: "cotorra-api" } });
    expect(document.body.textContent).not.toContain("Contraseña cambiada");
    expect(document.body.textContent).toContain("Aviso");
  });

  it.each([
    [{ pageRedirectUri: "/destino" }, "Volver a Cotorra", "/destino"],
    [{ actionUri: "/seguir" }, "Continuar", "/seguir"],
    [{ client: { baseUrl: "/inicio" } }, "Volver a Cotorra", "/inicio"],
  ])("la información con URL (%o) sigue igual", async (overrides, name, href) => {
    await renderPage("info.ftl", { ...info, message: { type: "info", summary: "Aviso" }, ...overrides });
    expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(href);
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("la información con `skipLink` no enlaza", async () => {
    await renderPage("info.ftl", { ...info, message: { type: "info", summary: "Aviso" }, client: { baseUrl: undefined }, skipLink: true });
    expect(screen.queryByRole("link")).toBeNull();
  });
});

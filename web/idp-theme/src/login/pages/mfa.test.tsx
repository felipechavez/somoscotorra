import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { description, fieldErrors, input, renderPage, submitted, title } from "../testing";

afterEach(cleanup);

const url = { loginAction: "/accion", resourcesPath: "/recursos" };
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("código de la app", () => {
  const context = { url, otpLogin: { userOtpCredentials: [{ id: "uno", userLabel: "Móvil" }] } };

  it("pide un código numérico de un solo uso, con el foco en él", async () => {
    await renderPage("login-otp.ftl", context);
    const code = input("Código de tu app de autenticación");
    expect([code.name, code.autocomplete, code.inputMode]).toEqual(["otp", "one-time-code", "numeric"]);
    expect(document.activeElement).toBe(code);
  });

  it("muestra el error en el campo y deja elegir dispositivo y método", async () => {
    await renderPage("login-otp.ftl", {
      url,
      otpLogin: { userOtpCredentials: [{ id: "uno", userLabel: "Móvil" }, { id: "dos", userLabel: "Tableta" }], selectedCredentialId: "dos" },
      messagesPerField: fieldErrors({ totp: "Código no válido." }),
      auth: { showTryAnotherWayLink: true },
    });
    expect(description(input("Código de tu app de autenticación"))).toBe("Código no válido.");
    expect(input("Tableta").checked).toBe(true);
    expect(submitted(button("Probar de otra forma"))).toEqual({ tryAnotherWay: "on" });
  });
});

describe("alta de la app de autenticación", () => {
  const totp = {
    totpSecret: "changeme",
    totpSecretEncoded: "AAAA BBBB",
    totpSecretQrCode: "cXI=",
    manualUrl: "/manual",
    qrUrl: "/qr",
    otpCredentials: [],
    policy: { type: "totp", digits: 6, period: 30, getAlgorithmKey: () => "SHA1" },
  };

  it("enseña el QR como imagen data: y envía el secreto y el código", async () => {
    await renderPage("login-config-totp.ftl", { url, totp, mode: null, isAppInitiatedAction: false });
    expect(screen.getByRole("img", { name: "Código QR para la app de autenticación" }).getAttribute("src")).toBe("data:image/png;base64, cXI=");
    expect(input("Código de la app").autocomplete).toBe("one-time-code");
    expect(input("Código de la app").inputMode).toBe("numeric");
    fireEvent.change(input("Código de la app"), { target: { value: "123456" } });
    expect(submitted(button("Activar"))).toEqual({ totp: "123456", userLabel: "", totpSecret: "changeme" });
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
  });

  it("en modo manual muestra la clave, conserva el modo y permite cancelar", async () => {
    await renderPage("login-config-totp.ftl", {
      url,
      totp,
      mode: "manual",
      isAppInitiatedAction: true,
      messagesPerField: fieldErrors({ totp: "Código no válido." }),
    });
    expect(screen.getByText("AAAA BBBB")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /QR/ })).toBeNull();
    expect(description(input("Código de la app"))).toBe("Código no válido.");
    expect(submitted(button("Activar")).mode).toBe("manual");
    expect(submitted(button("Cancelar"))["cancel-aia"]).toBe("true");
  });
});

describe("códigos de recuperación", () => {
  const recoveryAuthnCodesConfigBean = {
    generatedRecoveryAuthnCodesList: ["AAAABBBBCCCC", "DDDDEEEEFFFF"],
    generatedRecoveryAuthnCodesAsString: "AAAABBBBCCCC,DDDDEEEEFFFF",
    generatedAt: 1,
  };

  it("no deja continuar hasta confirmar que se han guardado", async () => {
    await renderPage("login-recovery-authn-code-config.ftl", { url, recoveryAuthnCodesConfigBean });
    expect(screen.getByText("AAAA-BBBB-CCCC")).toBeTruthy();
    expect(button("Continuar").disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "He guardado los códigos en un lugar seguro." }));
    expect(button("Continuar").disabled).toBe(false);
    expect(submitted(button("Continuar"))).toMatchObject({ generatedRecoveryAuthnCodes: "AAAABBBBCCCC,DDDDEEEEFFFF", generatedAt: "1" });
  });

  it("copia, descarga e imprime sin recursos externos", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const createObjectURL = vi.fn(() => "blob:ficticio");
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const print = vi.spyOn(window, "print").mockImplementation(() => {});

    await renderPage("login-recovery-authn-code-config.ftl", { url, recoveryAuthnCodesConfigBean });
    fireEvent.click(button("Copiar"));
    fireEvent.click(button("Descargar"));
    fireEvent.click(button("Imprimir"));

    expect(writeText.mock.calls[0]?.[0]).toContain("2: DDDD-EEEE-FFFF");
    await waitFor(() => expect(screen.getByText("Códigos copiados.")).toBeTruthy());
    expect(createObjectURL).toHaveBeenCalled();
    expect(click).toHaveBeenCalled();
    expect(print).toHaveBeenCalled();
  });

  it("avisa si no se puede copiar", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await renderPage("login-recovery-authn-code-config.ftl", { url, recoveryAuthnCodesConfigBean });
    fireEvent.click(button("Copiar"));
    expect(screen.getByText(/No se han podido copiar/)).toBeTruthy();
  });

  it("pide el número de código que toca y muestra su error", async () => {
    await renderPage("login-recovery-authn-code-input.ftl", {
      url,
      recoveryAuthnCodesInputBean: { codeNumber: 3 },
      messagesPerField: fieldErrors({ recoveryCodeInput: "Código no válido." }),
    });
    const code = input("Código de recuperación número 3");
    expect(code.name).toBe("recoveryCodeInput");
    expect(description(code)).toBe("Código no válido.");
    expect(document.activeElement).toBe(code);
  });
});

describe("elección de método y passkeys", () => {
  it("cada método es un botón que envía su ejecución", async () => {
    await renderPage("select-authenticator.ftl", {
      url,
      auth: {
        authenticationSelections: [
          { authExecId: "uno", displayName: "otp-display-name", helpText: "otp-help-text" },
          { authExecId: "dos", displayName: "webauthn-display-name", helpText: "webauthn-help-text" },
        ],
      },
    });
    const option = await screen.findByRole("button", { name: /Aplicación de autenticador/ });
    expect(submitted(option)).toEqual({ authenticationExecution: "uno" });
  });

  const webauthn = {
    url,
    challenge: "reto",
    rpId: "localhost",
    createTimeout: 0,
  };

  it("el alta tiene los campos que rellena el script de Keycloak y lo carga del mismo origen", async () => {
    await renderPage("webauthn-register.ftl", {
      ...webauthn,
      userid: "id",
      username: "usuario@example.com",
      signatureAlgorithms: ["-7"],
      rpEntityName: "Cotorra",
      excludeCredentialIds: "",
      isAppInitiatedAction: true,
    });
    expect(title()).toBe("Añade una passkey.");
    expect(document.querySelector("#register #attestationObject")).not.toBeNull();
    expect(button("Crear passkey").id).toBe("registerWebAuthn");
    expect(submitted(button("Cancelar"))["cancel-aia"]).toBe("true");
    await waitFor(() => expect(document.head.innerHTML + document.body.innerHTML).toContain("/recursos/js/webauthnRegister.js"));
  });

  it("el uso tiene el botón y los campos que espera el script", async () => {
    await renderPage("webauthn-authenticate.ftl", {
      ...webauthn,
      isUserIdentified: "true",
      userVerification: "preferred",
      authenticators: { authenticators: [{ credentialId: "credencial", label: "Portátil" }] },
      shouldDisplayAuthenticators: false,
    });
    expect(button("Usar passkey").id).toBe("authenticateWebAuthnButton");
    expect(document.querySelector<HTMLInputElement>("#authn_select input")?.value).toBe("credencial");
    expect(document.querySelector("#webauth #signature")).not.toBeNull();
  });

  it("tras un error permite reintentar el mismo método", async () => {
    await renderPage("webauthn-error.ftl", {
      url,
      execution: "ejecucion",
      isAppInitiatedAction: false,
      message: { type: "error", summary: "No se pudo autenticar." },
    });
    expect(screen.getByRole("alert").textContent).toBe("No se pudo autenticar.");
    expect(submitted(button("Reintentar"))).toEqual({ authenticationExecution: "ejecucion", isSetRetry: "retry" });
  });
});

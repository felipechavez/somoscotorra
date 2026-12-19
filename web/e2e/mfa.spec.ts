import { execSync } from "node:child_process";
import type { Page } from "@playwright/test";
import {
  altaDeTotp, añadirAutenticadorVirtual, codigoBase, dejarPasarUnSegundo, entrarConCodigoDeRecuperacion, entrarConKeycloak, entrarConPasskey, escribirCredenciales, esOidc, esperarApp,
  esperarKeycloak, expect, guardarCodigosDeRecuperacion, nuevaCuenta, reautenticarConKeycloak, siguienteCodigoTotp, test,
} from "./support";

// Verificación en dos pasos (modo oidc): alta obligatoria de TOTP, código erróneo, códigos de recuperación, passkeys con el
// autenticador virtual de Chromium, quitar un factor con reautenticación y restablecimiento por el administrador.
test.beforeEach(() => {
  test.skip(!esOidc(), "Solo con la API en AUTH_MODE=oidc.");
});

const salir = async (page: Page) => {
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login$/);
};

const metodos = (page: Page) => page.getByRole("list", { name: "Métodos de verificación" });

test("la primera entrada obliga a dar de alta una app de autenticación y entrega los códigos de recuperación", async ({ browser }) => {
  const contexto = await browser.newContext();
  try {
    const page = await contexto.newPage();
    const cuenta = nuevaCuenta("alta");
    await page.goto("/register");
    await page.getByLabel("Código de invitación (opcional)").fill(codigoBase());
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await esperarKeycloak(page);
    await page.getByLabel("Correo electrónico").fill(cuenta.email);
    await page.getByLabel("Nombre visible").fill(cuenta.displayName);
    await page.getByLabel("Contraseña", { exact: true }).fill(cuenta.password);
    await page.getByLabel("Repite la contraseña", { exact: true }).fill(cuenta.password);
    await page.getByRole("button", { name: "Crear cuenta" }).click();

    // Sin segundo factor no se sigue: Keycloak pide dar de alta TOTP antes de volver a la app.
    await expect(page.getByRole("heading", { level: 1, name: "Protege tu cuenta." })).toBeVisible();
    await expect(page.getByRole("img", { name: "Código QR para la app de autenticación" })).toBeVisible();
    await altaDeTotp(page, cuenta);

    // Después, los códigos de recuperación: no se continúa sin confirmar que se han guardado.
    await expect(page.getByRole("button", { name: "Continuar" })).toBeDisabled();
    await guardarCodigosDeRecuperacion(page, cuenta);
    await esperarApp(page);
    expect(cuenta.recuperacion).toHaveLength(12);
  } finally {
    await contexto.close();
  }
});

test("entrar con TOTP: un código erróneo no entra y el correcto sí", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "totp" });
  await salir(page);

  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await expect(page.getByRole("heading", { level: 1, name: "Confirma que eres tú." })).toBeVisible();
  await page.getByLabel("Código de tu app de autenticación").fill("000000");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator(".field-error")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Servidores" })).toHaveCount(0);

  await page.getByLabel("Código de tu app de autenticación").fill(await siguienteCodigoTotp(cuenta));
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarApp(page);
});

test("un código de recuperación permite entrar una sola vez", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "recuperacion" });
  const usado = cuenta.recuperacion![0]!;
  await salir(page);

  await entrarConCodigoDeRecuperacion(page, cuenta);
  await salir(page);

  // Keycloak pide el siguiente código; el ya usado se rechaza aunque se escriba a mano.
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await page.getByRole("button", { name: "Probar de otra forma" }).click();
  await page.getByRole("button", { name: /autenticación de recuperación/i }).click();
  await page.getByLabel(/^Código de recuperación número \d+$/).fill(usado.codigo);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator(".field-error")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Servidores" })).toHaveCount(0);
});

test("añadir una passkey, entrar con ella y quitar la app de autenticación con la identidad confirmada", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "passkey" });
  await añadirAutenticadorVirtual(page);
  await dejarPasarUnSegundo(page);

  await page.goto("/settings/security");
  await expect(page.getByRole("heading", { name: "Seguridad" })).toBeVisible();
  await expect(metodos(page).getByRole("listitem")).toHaveCount(2);
  await expect(metodos(page)).toContainText("App de autenticación");
  await expect(metodos(page)).toContainText("Códigos de recuperación");
  await expect(metodos(page)).toContainText("Quedan 12 códigos");
  // Con un único segundo factor no hay forma de quitarlo y se explica por qué.
  await expect(page.getByText("Es tu único segundo factor")).toBeVisible();

  // Añadir la passkey: Keycloak pide confirmar contraseña y segundo factor, y luego abre el alta.
  await page.getByRole("button", { name: "Añadir passkey" }).click();
  await reautenticarConKeycloak(page, cuenta);
  await expect(page.getByRole("heading", { level: 1, name: "Añade una passkey." })).toBeVisible();
  await page.getByRole("button", { name: "Crear passkey" }).click();
  await expect(page).toHaveURL(/\/settings\/security$/, { timeout: 20_000 });
  await expect(page.getByText(/cambio en tu verificación en dos pasos está guardado/)).toBeVisible();
  await expect(metodos(page)).toContainText("Passkey");
  await expect(metodos(page).getByRole("listitem")).toHaveCount(3);

  // Añadir un factor no cuenta como reautenticación: para quitar uno hay que confirmar la identidad.
  await page.reload();
  await expect(page.getByRole("button", { name: /^Quitar/ })).toHaveCount(0);
  await dejarPasarUnSegundo(page);
  await page.getByRole("button", { name: "Confirmar identidad" }).click();
  await reautenticarConKeycloak(page, cuenta);
  await expect(page).toHaveURL(/\/settings\/security$/);
  await page.getByRole("button", { name: /^Quitar App de autenticación/ }).click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByRole("button", { name: "Quitar", exact: true }).click();
  await expect(metodos(page).getByRole("listitem")).toHaveCount(2);
  await expect(metodos(page)).not.toContainText("App de autenticación");
  await expect(page.getByRole("navigation", { name: "Servidores" })).toBeVisible();
  // La passkey es ahora el único segundo factor: no se ofrece quitarla.
  await expect(page.getByRole("button", { name: /^Quitar Passkey/ })).toBeDisabled();

  // Entrar con contraseña y passkey, sin app de autenticación.
  await salir(page);
  await entrarConPasskey(page, cuenta);
});

test("quitar un método sin reautenticación reciente pide confirmar la identidad", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "quitar" });
  await añadirAutenticadorVirtual(page);
  await dejarPasarUnSegundo(page);
  await page.goto("/settings/security");
  await page.getByRole("button", { name: "Añadir passkey" }).click();
  await reautenticarConKeycloak(page, cuenta);
  await page.getByRole("button", { name: "Crear passkey" }).click();
  await expect(metodos(page)).toContainText("Passkey", { timeout: 20_000 });

  // Sin `rat` en la sesión (otra entrada normal, sin reautenticar) no hay botón «Quitar» y sí «Confirmar identidad».
  await salir(page);
  await entrarConKeycloak(page, cuenta);
  await page.goto("/settings/security");
  await expect(metodos(page).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("button", { name: /^Quitar/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Confirmar identidad" }).click();
  await reautenticarConKeycloak(page, cuenta);
  await expect(page).toHaveURL(/\/settings\/security$/);
  await expect(page.getByRole("button", { name: /^Quitar/ })).not.toHaveCount(0);
});

test("regenerar los códigos de recuperación reemplaza los anteriores", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "regenerar" });
  const antiguo = cuenta.recuperacion![0]!;

  await dejarPasarUnSegundo(page);
  await page.goto("/settings/security");
  await page.getByRole("button", { name: "Regenerar códigos de recuperación" }).click();
  await reautenticarConKeycloak(page, cuenta);
  await guardarCodigosDeRecuperacion(page, cuenta);
  await expect(page).toHaveURL(/\/settings\/security$/, { timeout: 20_000 });
  await expect(page.getByText(/cambio en tu verificación en dos pasos está guardado/)).toBeVisible();

  expect(cuenta.recuperacion).toHaveLength(12);
  expect(cuenta.recuperacion!.some((c) => c.codigo === antiguo.codigo)).toBe(false);
  await salir(page);
  await entrarConCodigoDeRecuperacion(page, cuenta);
});

const COMANDO_ADMIN = process.env.E2E_IDP_ADMIN_COMMAND;

test("mfa-reset del administrador: la sesión cae y la siguiente entrada obliga a dar de alta una app nueva", async ({ nuevaSesion }) => {
  test.skip(!COMANDO_ADMIN, "Define E2E_IDP_ADMIN_COMMAND con el comando que ejecuta `idp-admin` contra esta API (ver README).");
  const { page, cuenta, id } = await nuevaSesion({ prefijo: "reset" });
  const anterior = cuenta.totpSecreto;

  execSync(`${COMANDO_ADMIN} mfa-reset ${id}`, { stdio: "pipe", timeout: 60_000 });

  // Su sesión ya no vale.
  await page.reload();
  await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });

  // Contraseña y, en lugar del segundo factor anterior, el alta obligatoria de uno nuevo.
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await altaDeTotp(page, cuenta);
  expect(cuenta.totpSecreto).not.toBe(anterior);
  await guardarCodigosDeRecuperacion(page, cuenta);
  await esperarApp(page);
});

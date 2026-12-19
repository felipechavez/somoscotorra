import type { Page } from "@playwright/test";
import {
  completarRegistroEnKeycloak, crearInvitacion, dejarPasarUnSegundo, crearServidor, entrarConKeycloak, escribirCredenciales, escribirTotp, esOidc, esperarApp, esperarKeycloak,
  expect, nuevaCuenta, reautenticarConKeycloak, secretoAleatorio, sufijo, test,
} from "./support";

// Flujos con Keycloak (modo oidc): el tema real, la invitación, la reautenticación y el cierre de sesión. Se saltan en
// `local` y `dual`, que no tienen estas pantallas (ver README: «Pruebas e2e con Keycloak»).
test.beforeEach(() => {
  test.skip(!esOidc(), "Solo con la API en AUTH_MODE=oidc.");
});

const salir = async (page: Page) => {
  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/login$/);
};

const requisitos = (page: Page) => page.getByRole("list", { name: "Requisitos de la contraseña" });

test("registro con invitación por el tema: la cuenta entra al servidor invitado", async ({ nuevaSesion, request, browser }) => {
  const anfitrion = await nuevaSesion({ prefijo: "anfitrion" });
  const servidor = await crearServidor(request, anfitrion, `Invitados ${sufijo()}`);
  const invitacion = await crearInvitacion(request, anfitrion, servidor.id);

  const contexto = await browser.newContext();
  try {
    const page = await contexto.newPage();
    await page.goto(`/invite/${invitacion.code}`);
    await expect(page.getByRole("heading", { level: 1, name: "Te han invitado a Cotorra." })).toBeVisible();
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await completarRegistroEnKeycloak(page, nuevaCuenta("invitado"));
    // Tras el callback la app vuelve a la invitación, la acepta y abre el servidor.
    await expect(page.getByRole("heading", { name: servidor.name, level: 1 })).toBeVisible({ timeout: 20_000 });
  } finally {
    await contexto.close();
  }
});

test("«Ya tengo cuenta» en una invitación entra con Keycloak y acepta la invitación", async ({ nuevaSesion, request }) => {
  const anfitrion = await nuevaSesion({ prefijo: "anfitrion" });
  const servidor = await crearServidor(request, anfitrion, `Conocidos ${sufijo()}`);
  const invitacion = await crearInvitacion(request, anfitrion, servidor.id);
  const existente = await nuevaSesion({ prefijo: "existente" });
  await salir(existente.page);

  await existente.page.goto(`/invite/${invitacion.code}`);
  await existente.page.getByRole("button", { name: "Ya tengo cuenta" }).click();
  await esperarKeycloak(existente.page);
  await escribirCredenciales(existente.page, existente.cuenta);
  await escribirTotp(existente.page, existente.cuenta);
  await expect(existente.page.getByRole("heading", { name: servidor.name, level: 1 })).toBeVisible({ timeout: 20_000 });
});

test("sin invitación y con otros usuarios, el alta termina en /login con el aviso y el enlace a /register", async ({ browser }) => {
  const contexto = await browser.newContext();
  try {
    const page = await contexto.newPage();
    await page.goto("/register");
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await completarRegistroEnKeycloak(page, nuevaCuenta("sinInvitacion"));

    await expect(page).toHaveURL(/\/login\?error=invite_required$/);
    await expect(page.getByRole("alert")).toContainText("necesitas una invitación");
    await expect(page.getByRole("navigation", { name: "Servidores" })).toHaveCount(0);
    await page.getByRole("link", { name: "Introducir mi código de invitación" }).click();
    await expect(page).toHaveURL(/\/register$/);
  } finally {
    await contexto.close();
  }
});

test("un código de invitación inexistente vuelve a /register con el aviso y sin llegar a Keycloak", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Código de invitación (opcional)").fill(`no-existe-${sufijo()}`);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page).toHaveURL(/\/register\?error=invite_invalid$/);
  await expect(page.getByRole("alert")).toContainText("no es válida");
});

test("/login muestra «Entrar» y no navega sola a Keycloak", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Entrar" })).toBeVisible();
  await expect(page.getByLabel("Contraseña")).toHaveCount(0);
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await expect(page.getByRole("heading", { level: 1, name: "Vuelve a la conversación." })).toBeVisible();
});

test("el registro del tema conserva repetición, ojo, barra y lista de requisitos", async ({ page }) => {
  await page.goto("/register");
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await esperarKeycloak(page);

  const campo = page.getByLabel("Contraseña", { exact: true });
  await expect(requisitos(page).getByRole("listitem")).toHaveCount(5);
  await campo.fill("abc");
  await expect(page.getByText("Débil")).toBeVisible();
  await campo.fill(secretoAleatorio());
  await expect(page.getByText("Fuerte")).toBeVisible();
  await expect(requisitos(page).getByText("(pendiente)")).toHaveCount(0);

  const ojo = page.getByRole("button", { name: "Mostrar contraseña" }).first();
  await ojo.click();
  await expect(campo).toHaveAttribute("type", "text");
  await expect(ojo).toHaveAttribute("aria-pressed", "true");

  // La repetición distinta no se envía: el error sale en su campo, sin salir del formulario.
  await page.getByLabel("Correo electrónico").fill(nuevaCuenta("tema").email);
  await page.getByLabel("Nombre visible").fill("Tema");
  await page.getByLabel("Repite la contraseña", { exact: true }).fill(`${secretoAleatorio()}x`);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(page.getByText("Las contraseñas no coinciden.")).toBeVisible();
  await expect(page).toHaveURL(/\/idp\//);
});

test("una contraseña incorrecta en Keycloak da un error y no abre sesión", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "claveMala" });
  await salir(page);

  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, { email: cuenta.email, password: nuevaCuenta().password });
  // El tema pone el error de credenciales en el campo de la contraseña.
  await expect(page.locator(".field-error")).toBeVisible();
  await expect(page).toHaveURL(/\/idp\//);
  await expect(page.getByRole("navigation", { name: "Servidores" })).toHaveCount(0);
});

test("cambiar la contraseña: reautentica, mantiene esta sesión, cierra la otra y la nueva permite volver a entrar", async ({ nuevaSesion, browser }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "clave" });
  const nueva = secretoAleatorio();

  // Segunda sesión de la misma cuenta en otro contexto.
  const otroContexto = await browser.newContext();
  const otra = await otroContexto.newPage();
  try {
    await entrarConKeycloak(otra, cuenta);

    await dejarPasarUnSegundo(page);
    await page.goto("/settings/account");
    await expect(page.getByRole("heading", { name: "Mi cuenta" })).toBeVisible();
    // En oidc no hay formulario de contraseña: un botón lleva a Keycloak.
    await expect(page.getByLabel("Contraseña actual")).toHaveCount(0);
    await page.getByRole("button", { name: "Cambiar contraseña" }).click();
    await reautenticarConKeycloak(page, cuenta);

    // Pantalla del tema: nueva contraseña con barra, lista y repetición.
    await expect(page.getByRole("heading", { level: 1, name: "Elige una contraseña nueva." })).toBeVisible();
    await expect(requisitos(page).getByRole("listitem")).toHaveCount(5);
    await page.getByLabel("Contraseña nueva", { exact: true }).fill(nueva);
    await page.getByLabel("Repite la contraseña nueva", { exact: true }).fill(nueva);
    await page.getByRole("button", { name: "Guardar contraseña" }).click();

    // De vuelta en la app: se anuncia el resultado y el parámetro se limpia de la URL.
    await expect(page.getByText(/Contraseña cambiada/)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/\/settings\/account$/);
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Servidores" })).toBeVisible();
    await expect(page.getByText(/Contraseña cambiada/)).toHaveCount(0);

    // La otra sesión cae.
    await otra.reload();
    await expect(otra).toHaveURL(/\/login$/, { timeout: 20_000 });
  } finally {
    await otroContexto.close();
  }

  await salir(page);
  // La contraseña antigua ya no sirve.
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await expect(page.locator(".field-error")).toBeVisible();
  // La nueva sí.
  await entrarConKeycloak(page, { ...cuenta, password: nueva });
});

test("el correo exige confirmar la identidad: sin reautenticación no hay botón que envíe", async ({ nuevaSesion }) => {
  const { page, cuenta } = await nuevaSesion({ prefijo: "correo" });
  const nuevo = nuevaCuenta("correoNuevo").email;

  await dejarPasarUnSegundo(page);
  await page.goto("/settings/account");
  await expect(page.getByLabel("Confirma con tu contraseña")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Guardar correo" })).toHaveCount(0);
  const confirmar = page.getByRole("button", { name: "Confirmar identidad" });
  await expect(confirmar).toHaveCount(1);
  await confirmar.click();
  await reautenticarConKeycloak(page, cuenta);

  // Vuelve a la misma pantalla con la identidad confirmada.
  await expect(page).toHaveURL(/\/settings\/account$/);
  await page.getByLabel("Correo electrónico").fill(nuevo);
  await page.getByRole("button", { name: "Guardar correo" }).click();
  await expect(page.getByText("Correo actualizado.")).toBeVisible();
  await page.reload();
  await esperarApp(page);
  await expect(page.getByLabel("Correo electrónico")).toHaveValue(nuevo);
});

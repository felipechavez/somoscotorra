import type { Browser, Page } from "@playwright/test";
import {
  correoPara, elegirContraseñaNueva, enlaceDe, esperarContraseñaRechazada, numeroDeCorreosPara, pedirEnlaceDeRecuperacion,
} from "./keycloak";
import {
  codigoBase, entrarConCodigoDeRecuperacion, entrarConKeycloak, escribirCredenciales, escribirTotp, esOidc,
  esperarKeycloak, expect, nuevaCuenta, secretoAleatorio, test, tokenDeSesion, usarCodigoDeRecuperacion, type Cuenta,
} from "./support";

// Recuperación de contraseña por correo (modo oidc, plan 015). Además de la pila de las e2e, hace falta el realm con la
// recuperación activada (`idp-admin recovery --apply`) y Mailpit (ver docs/referencia.md: «Pruebas»).
test.beforeEach(() => {
  test.skip(!esOidc(), "Solo con la API en AUTH_MODE=oidc.");
});

/** Ejecuta `accion` en un navegador recién abierto, sin cookies ni sesión. */
async function enOtroNavegador<T>(browser: Browser, accion: (page: Page) => Promise<T>): Promise<T> {
  const contexto = await browser.newContext();
  try {
    return await accion(await contexto.newPage());
  } finally {
    await contexto.close();
  }
}

/** Pide el enlace, lo lee del buzón, lo abre en la misma página y supera el segundo factor con la app de autenticación. */
async function abrirEnlaceConTotp(page: Page, cuenta: Cuenta): Promise<string> {
  await pedirEnlaceDeRecuperacion(page, cuenta.email);
  const enlace = enlaceDe(await correoPara(cuenta.email));
  await page.goto(enlace);
  await escribirTotp(page, cuenta);
  return enlace;
}

async function metodosDe(page: Page): Promise<{ id: string; type: string; createdAt: string | null; remaining: number | null }[]> {
  const { accessToken } = await tokenDeSesion(page);
  const respuesta = await page.request.get("/api/me/mfa", { headers: { Authorization: `Bearer ${accessToken}` } });
  expect(respuesta.status()).toBe(200);
  const { methods } = (await respuesta.json()) as { methods: { id: string; type: string; createdAt: string | null; remaining: number | null }[] };
  return methods.map(({ id, type, createdAt, remaining }) => ({ id, type, createdAt, remaining })).sort((a, b) => a.id.localeCompare(b.id));
}

test("recuperar con TOTP: la contraseña nueva entra, la antigua no y la otra sesión abierta vuelve a /login", async ({ nuevaSesion, browser, baseURL }) => {
  const { page: otraSesion, cuenta } = await nuevaSesion({ prefijo: "recupera" });
  const nueva = secretoAleatorio();

  await enOtroNavegador(browser, async (page) => {
    await pedirEnlaceDeRecuperacion(page, cuenta.email);
    const correo = await correoPara(cuenta.email);
    const enlace = enlaceDe(correo);

    // RF-07: las dos versiones, sin datos de la persona ni más direcciones que el enlace y, en el HTML, el logo (ficha 018).
    expect(correo.asunto).toBe("Restablece tu contraseña de Cotorra");
    expect(correo.remitente).toBe("Cotorra");
    expect(enlace.startsWith(`${baseURL}/idp/realms/cotorra/`)).toBe(true);
    for (const cuerpo of [correo.texto, correo.html]) {
      expect(cuerpo).toContain("15 minutos");
      expect(cuerpo).toContain("segundo factor");
      expect(cuerpo).toContain("tu contraseña no cambia");
      expect(cuerpo).not.toContain(cuenta.email);
      expect(cuerpo).not.toContain(cuenta.displayName);
      expect(cuerpo).not.toMatch(/<link|@import|url\(/i);
    }
    expect(correo.texto).not.toMatch(/<img/i);
    // Una sola imagen, del origen de la app y sin nada del enlace ni de la persona en su dirección.
    const logo = `${baseURL}/images/cotorra-isotipo-128.png`;
    const imagenes = correo.html.match(/<img\b[^>]*>/gi) ?? [];
    expect(imagenes).toHaveLength(1);
    expect(/\ssrc="([^"]*)"/.exec(imagenes[0]!)?.[1]).toBe(logo);
    expect(new Set(correo.texto.match(/https?:\/\/\S+/g))).toEqual(new Set([enlace]));
    expect(new Set([...correo.html.matchAll(/https?:\/\/[^"<\s]+/g)].map((m) => m[0].replaceAll("&amp;", "&")))).toEqual(new Set([enlace, logo]));
    // El botón y el pie llevan al enlace, y la dirección no se ve escrita (la completa está en la versión de texto).
    expect([...correo.html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"))).toEqual([enlace, enlace]);
    const textoVisible = correo.html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, "");
    expect(textoVisible).toContain("Si el botón no funciona,");
    expect(textoVisible).not.toMatch(/https?:|action-token|key=/);
    // Sin cookies (como lo pide un cliente de correo). Con un 200 no basta: si el archivo falta se sirve index.html.
    const respuestaLogo = await fetch(logo);
    expect(respuestaLogo.status).toBe(200);
    expect(respuestaLogo.headers.get("content-type")).toBe("image/png");

    await page.goto(enlace);
    // RF-04: antes del segundo factor no hay dónde escribir la contraseña.
    await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);
    await escribirTotp(page, cuenta);
    await elegirContraseñaNueva(page, nueva);

    // RF-05 y RF-10: sin sesión abierta, con la vuelta a la app.
    await expect(page.getByRole("status")).toContainText("Ya puedes volver a Cotorra");
    await page.getByRole("link", { name: "Volver a Cotorra" }).click();
    await expect(page).toHaveURL(/\/login$/);

    await esperarContraseñaRechazada(page, cuenta);
    // Al entrar con la nueva, el callback cierra las sesiones antiguas antes de abrir esta (no hace falta esperar a la reconciliación).
    await entrarConKeycloak(page, { ...cuenta, password: nueva });

    await otraSesion.reload();
    await expect(otraSesion).toHaveURL(/\/login$/, { timeout: 20_000 });
    // La sesión nueva sigue viva.
    await page.reload();
    await expect(page.getByRole("navigation", { name: "Servidores" })).toBeVisible();
  });
});

test("recuperar con un código de recuperación", async ({ nuevaSesion, browser }) => {
  const { cuenta } = await nuevaSesion({ prefijo: "conCodigo" });
  const nueva = secretoAleatorio();

  await enOtroNavegador(browser, async (page) => {
    await pedirEnlaceDeRecuperacion(page, cuenta.email);
    await page.goto(enlaceDe(await correoPara(cuenta.email)));
    await usarCodigoDeRecuperacion(page, cuenta);
    await elegirContraseñaNueva(page, nueva);
    await entrarConKeycloak(page, { ...cuenta, password: nueva });
  });
});

test("los segundos factores siguen siendo los mismos después de recuperar", async ({ nuevaSesion, browser }) => {
  const { page: sesion, cuenta } = await nuevaSesion({ prefijo: "factores" });
  const antes = await metodosDe(sesion);
  expect(antes.map((m) => m.type).sort()).toEqual(["recovery-codes", "totp"]);
  const nueva = secretoAleatorio();

  await enOtroNavegador(browser, async (page) => {
    await abrirEnlaceConTotp(page, cuenta);
    await elegirContraseñaNueva(page, nueva);
    await entrarConKeycloak(page, { ...cuenta, password: nueva });

    // Mismos identificadores, fechas de alta y códigos sin gastar.
    expect(await metodosDe(page)).toEqual(antes);
  });

  // Los códigos de antes siguen sirviendo.
  await enOtroNavegador(browser, (page) => entrarConCodigoDeRecuperacion(page, { ...cuenta, password: nueva }));
});

test("sin segundo factor se deniega y la contraseña anterior sigue valiendo", async ({ page, request }) => {
  // Cuenta creada por el registro de la app y sin primera entrada: tiene contraseña y ningún segundo factor.
  const cuenta = nuevaCuenta("sinFactor");
  const alta = await request.post("/api/auth/oidc/register", {
    data: { email: cuenta.email, displayName: cuenta.displayName, password: cuenta.password, inviteCode: codigoBase() },
  });
  expect(alta.status()).toBe(201);

  await pedirEnlaceDeRecuperacion(page, cuenta.email);
  await page.goto(enlaceDe(await correoPara(cuenta.email)));

  await expect(page.getByRole("alert")).toHaveText(
    "Esta cuenta aún no tiene un segundo factor y no se puede recuperar por correo. Pide ayuda a un administrador.",
  );
  await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Volver a Cotorra" }).click();
  await expect(page).toHaveURL(/\/login$/);

  // La contraseña de siempre se acepta: Keycloak pasa al alta obligatoria del segundo factor.
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await expect(page.getByRole("heading", { level: 1, name: "Protege tu cuenta." })).toBeVisible();
});

test("un correo sin cuenta da la misma pantalla y no sale ningún correo", async ({ nuevaSesion, browser }) => {
  const { cuenta } = await nuevaSesion({ prefijo: "existe" });
  const inexistente = nuevaCuenta("noExiste").email;

  const pantalla = (email: string) =>
    enOtroNavegador(browser, async (page) => {
      await pedirEnlaceDeRecuperacion(page, email);
      return page.locator("body").innerText();
    });

  const sinCuenta = await pantalla(inexistente);
  const conCuenta = await pantalla(cuenta.email);
  expect(sinCuenta).toBe(conCuenta);

  // El envío va dentro de la petición: con el aviso en pantalla, el correo de la cuenta que existe ya está en el buzón.
  await correoPara(cuenta.email);
  expect(await numeroDeCorreosPara(inexistente)).toBe(0);
});

test("un enlace ya usado no permite otro cambio", async ({ nuevaSesion, browser }) => {
  const { cuenta } = await nuevaSesion({ prefijo: "usado" });
  const nueva = secretoAleatorio();

  const enlace = await enOtroNavegador(browser, async (page) => {
    const usado = await abrirEnlaceConTotp(page, cuenta);
    await elegirContraseñaNueva(page, nueva);
    return usado;
  });

  await enOtroNavegador(browser, async (page) => {
    await page.goto(enlace);
    await expect(page.getByRole("alert")).toContainText("Este enlace ya se ha usado o ha caducado.");
    await expect(page.getByLabel("Contraseña nueva", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Código de tu app de autenticación")).toHaveCount(0);
    await entrarConKeycloak(page, { ...cuenta, password: nueva });
  });
});

test("el enlace abierto en otro navegador completa la recuperación", async ({ nuevaSesion, browser }) => {
  const { cuenta } = await nuevaSesion({ prefijo: "otroNavegador" });
  const nueva = secretoAleatorio();

  await enOtroNavegador(browser, (page) => pedirEnlaceDeRecuperacion(page, cuenta.email));
  const enlace = enlaceDe(await correoPara(cuenta.email));

  await enOtroNavegador(browser, async (page) => {
    await page.goto(enlace);
    await escribirTotp(page, cuenta);
    await elegirContraseñaNueva(page, nueva);
    await entrarConKeycloak(page, { ...cuenta, password: nueva });
  });
});

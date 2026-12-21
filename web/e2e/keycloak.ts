import { createHmac } from "node:crypto";
import { expect, type Page } from "@playwright/test";

/**
 * Pantallas reales del tema de Keycloak (modo `oidc`): primera entrada tras el registro de la app con alta obligatoria de TOTP, entrada, código de recuperación
 * y reautenticación. Sin dependencias: el generador TOTP es el de RFC 6238 (D-45).
 */

const ALFABETO_BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PASO_TOTP_S = 30;

/** Cuenta ficticia de la prueba, con lo que Keycloak le entregó al dar de alta el segundo factor. */
export interface CuentaConFactores {
  email: string;
  displayName: string;
  password: string;
  /** Secreto de la app de autenticación (base32), tal como lo muestra el modo manual del alta. */
  totpSecreto?: string;
  /** Pasos de 30 s ya gastados: Keycloak rechaza un código TOTP usado dos veces. */
  totpUsados?: number[];
  /** Códigos de recuperación sin usar, en el orden en que Keycloak los pide (el número N pide la posición N). */
  recuperacion?: { numero: number; codigo: string }[];
}

export function decodificarBase32(texto: string): Buffer {
  const limpio = texto.replace(/[\s=-]/g, "").toUpperCase();
  let bits = 0;
  let valor = 0;
  const salida: number[] = [];
  for (const letra of limpio) {
    const indice = ALFABETO_BASE32.indexOf(letra);
    if (indice < 0) throw new Error("Secreto TOTP no válido (no es base32).");
    valor = (valor << 5) | indice;
    bits += 5;
    if (bits >= 8) {
      salida.push((valor >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(salida);
}

/** Código TOTP (RFC 6238: SHA-1, 6 dígitos, 30 s) del paso indicado. */
export function codigoTotp(secreto: string, paso: number): string {
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(paso));
  const hmac = createHmac("sha1", decodificarBase32(secreto)).update(contador).digest();
  const desplazamiento = hmac[hmac.length - 1]! & 0x0f;
  const binario =
    ((hmac[desplazamiento]! & 0x7f) << 24) | (hmac[desplazamiento + 1]! << 16) | (hmac[desplazamiento + 2]! << 8) | hmac[desplazamiento + 3]!;
  return String(binario % 1_000_000).padStart(6, "0");
}

export function pasoActual(ahora = Date.now()): number {
  return Math.floor(ahora / 1000 / PASO_TOTP_S);
}

/**
 * Siguiente código aceptable de la cuenta. Keycloak admite el paso anterior y el siguiente (ventana de ±1) y rechaza un código
 * ya usado: se elige el primer paso de la ventana sin gastar (el actual, luego el siguiente, luego el anterior) y, si los tres
 * están gastados, se espera al paso siguiente.
 */
export async function siguienteCodigoTotp(cuenta: CuentaConFactores): Promise<string> {
  if (!cuenta.totpSecreto) throw new Error("La cuenta no tiene secreto TOTP.");
  const usados = (cuenta.totpUsados ??= []);
  for (;;) {
    const actual = pasoActual();
    const paso = [actual, actual + 1, actual - 1].find((p) => !usados.includes(p));
    if (paso !== undefined) {
      usados.push(paso);
      // Se conserva solo la memoria reciente.
      if (usados.length > 12) usados.splice(0, usados.length - 12);
      return codigoTotp(cuenta.totpSecreto, paso);
    }
    await new Promise((resolver) => setTimeout(resolver, 1000));
  }
}

const ESTA_EN_KEYCLOAK = /\/idp\//;

export async function esperarKeycloak(page: Page): Promise<void> {
  await page.waitForURL(ESTA_EN_KEYCLOAK);
}

/** Espera a que la app termine de cargar con sesión (el flujo de Keycloak ya volvió por el callback de la API). */
export async function esperarApp(page: Page): Promise<void> {
  await expect(page.getByRole("navigation", { name: "Servidores" })).toBeVisible({ timeout: 20_000 });
}

/** Alta de la app de autenticación (pantalla «Protege tu cuenta»): lee la clave del modo manual y confirma con un código. */
export async function altaDeTotp(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: "Protege tu cuenta." })).toBeVisible();
  await page.getByRole("link", { name: "No puedo escanearlo" }).click();
  const clave = (await page.locator("#kc-totp-secret-key").innerText()).replace(/\s/g, "");
  expect(clave.length).toBeGreaterThanOrEqual(16);
  cuenta.totpSecreto = clave;
  await page.getByLabel("Código de la app").fill(await siguienteCodigoTotp(cuenta));
  await page.getByLabel(/Nombre del dispositivo/).fill("Móvil de pruebas");
  await page.getByRole("button", { name: "Activar" }).click();
}

/** Pantalla de códigos de recuperación tras el alta: los guarda en la cuenta y confirma. */
export async function guardarCodigosDeRecuperacion(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: "Guarda tus códigos de recuperación." })).toBeVisible();
  const textos = await page.locator("#kc-recovery-codes-list li").allInnerTexts();
  expect(textos).toHaveLength(12);
  cuenta.recuperacion = textos.map((texto, i) => ({ numero: i + 1, codigo: texto.replace(/[^A-Za-z0-9]/g, "") }));
  await page.getByLabel("He guardado los códigos en un lugar seguro.").check();
  await page.getByRole("button", { name: "Continuar" }).click();
}

/**
 * Registro por la interfaz (registro cerrado, RF-29): formulario de `/register` de la app (con el código de invitación, si hay),
 * que crea la cuenta por la API y lleva a Keycloak; allí la primera entrada con alta obligatoria de TOTP y códigos de
 * recuperación. Termina con la app cargada y la sesión abierta.
 */
export async function registrarConKeycloak(page: Page, cuenta: CuentaConFactores, inviteCode?: string): Promise<void> {
  await page.goto("/register");
  await enviarRegistroDeLaApp(page, cuenta, inviteCode);
  await primeraEntradaEnKeycloak(page, cuenta);
  await esperarApp(page);
}

/** Rellena y envía el formulario de registro de la app (la página ya está en `/register` o en una invitación con el formulario abierto). */
export async function enviarRegistroDeLaApp(page: Page, cuenta: CuentaConFactores, inviteCode?: string): Promise<void> {
  await page.getByLabel("Correo electrónico").fill(cuenta.email);
  await page.getByLabel("Nombre visible").fill(cuenta.displayName);
  await page.getByLabel("Contraseña", { exact: true }).fill(cuenta.password);
  await page.getByLabel("Repite la contraseña", { exact: true }).fill(cuenta.password);
  if (inviteCode) await page.getByLabel("Código de invitación (opcional)").fill(inviteCode);
  await page.getByRole("button", { name: "Crear cuenta" }).click();
}

/**
 * Tras crear la cuenta en la app: Keycloak llega con el correo ya escrito (`login_hint`), pide la contraseña, obliga a dar de
 * alta el TOTP y entrega los códigos de recuperación.
 */
export async function primeraEntradaEnKeycloak(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await esperarKeycloak(page);
  const correo = (await page.getByLabel("Correo electrónico").inputValue()).toLowerCase();
  expect(correo).toBe(cuenta.email.toLowerCase());
  await escribirCredenciales(page, cuenta);
  await altaDeTotp(page, cuenta);
  await guardarCodigosDeRecuperacion(page, cuenta);
}

/** Contraseña en la pantalla de entrada de Keycloak. */
export async function escribirCredenciales(page: Page, cuenta: Pick<CuentaConFactores, "email" | "password">): Promise<void> {
  // En una reautenticación Keycloak ya conoce la cuenta y puede ocultar el correo.
  const correo = page.getByLabel("Correo electrónico");
  if ((await correo.count()) > 0) await correo.fill(cuenta.email);
  await page.getByLabel("Contraseña", { exact: true }).fill(cuenta.password);
  await page.getByRole("button", { name: "Entrar" }).click();
}

/** Segundo factor con la app de autenticación (pantalla «Confirma que eres tú»). */
export async function escribirTotp(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: "Confirma que eres tú." })).toBeVisible();
  await page.getByLabel("Código de tu app de autenticación").fill(await siguienteCodigoTotp(cuenta));
  await page.getByRole("button", { name: "Entrar" }).click();
}

/**
 * Entrada por la interfaz: botón «Entrar» de la app, contraseña y TOTP en Keycloak. `desde` es la ruta con la que se empieza
 * (por defecto `/login`).
 */
export async function entrarConKeycloak(page: Page, cuenta: CuentaConFactores, desde = "/login"): Promise<void> {
  await page.goto(desde);
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await escribirTotp(page, cuenta);
  await esperarApp(page);
}

/** Entrada con un código de recuperación en lugar de la app: «Probar de otra forma» y el código que Keycloak pida. */
export async function entrarConCodigoDeRecuperacion(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await page.goto("/login");
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await usarCodigoDeRecuperacion(page, cuenta);
  await esperarApp(page);
}

/** En la pantalla del segundo factor: elige los códigos de recuperación y escribe el que se pide (y lo da por gastado). */
export async function usarCodigoDeRecuperacion(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: "Confirma que eres tú." })).toBeVisible();
  await page.getByRole("button", { name: "Probar de otra forma" }).click();
  await page.getByRole("button", { name: /autenticación de recuperación/i }).click();
  const etiqueta = await page.locator("label", { hasText: /^Código de recuperación número \d+$/ }).innerText();
  const numero = Number(/\d+/.exec(etiqueta)?.[0]);
  const guardados = cuenta.recuperacion ?? [];
  const indice = guardados.findIndex((c) => c.numero === numero);
  const elegido = guardados[indice];
  if (!elegido) throw new Error(`No hay código de recuperación guardado para el número ${numero}.`);
  guardados.splice(indice, 1);
  await page.getByLabel(/^Código de recuperación número \d+$/).fill(elegido.codigo);
  await page.getByRole("button", { name: "Entrar" }).click();
}

/** Reautenticación (`purpose=reauth`): contraseña y segundo factor otra vez, y de vuelta a la app. */
export async function reautenticarConKeycloak(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await escribirTotp(page, cuenta);
}

/** Autenticador de passkeys virtual de Chromium (CDP): sin hardware ni diálogos, con verificación de usuario resuelta. */
export async function añadirAutenticadorVirtual(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

/** En la pantalla del segundo factor: usa la passkey, tanto si Keycloak la ofrece primero como si hay que elegirla. */
export async function usarPasskey(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  if (!(await page.getByRole("button", { name: "Usar passkey" }).isVisible())) {
    await page.getByRole("button", { name: "Probar de otra forma" }).click();
    await page.getByRole("button", { name: /passkey|WebAuthn|llave de seguridad/i }).click();
  }
  await page.getByRole("button", { name: "Usar passkey" }).click();
}

/** Entrada con contraseña y passkey como segundo factor. */
export async function entrarConPasskey(page: Page, cuenta: CuentaConFactores): Promise<void> {
  await page.goto("/login");
  await page.getByRole("button", { name: "Entrar" }).click();
  await esperarKeycloak(page);
  await escribirCredenciales(page, cuenta);
  await usarPasskey(page);
  await esperarApp(page);
}

/**
 * Keycloak compara `max_age=0` con la hora de la última autenticación en segundos: si la reautenticación se pide en el mismo
 * segundo en que se entró, no la pide. Ninguna persona actúa tan rápido, pero una prueba sí: se deja pasar un segundo.
 */
export async function dejarPasarUnSegundo(page: Page): Promise<void> {
  await page.waitForTimeout(1100);
}

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { registrarConKeycloak, type CuentaConFactores } from "./keycloak";

export { expect } from "@playwright/test";
export {
  altaDeTotp, añadirAutenticadorVirtual, codigoTotp, decodificarBase32, dejarPasarUnSegundo, entrarConCodigoDeRecuperacion, entrarConKeycloak, escribirCredenciales, escribirTotp,
  enviarRegistroDeLaApp, entrarConPasskey, esperarApp, esperarKeycloak, guardarCodigosDeRecuperacion, primeraEntradaEnKeycloak,
  reautenticarConKeycloak, registrarConKeycloak, siguienteCodigoTotp, usarCodigoDeRecuperacion, usarPasskey,
} from "./keycloak";

const aquí = dirname(fileURLToPath(import.meta.url));
export const RUN_FILE = join(aquí, ".auth", "run.json");
export const CAPTURAS_DIR = join(aquí, "..", "e2e-capturas");

/** Datos de la ejecución que prepara global-setup: servidor base e invitación multiuso para registrar propietarios. */
interface Run {
  serverId: string;
  inviteCode: string;
  /** Modo de autenticación de la API (`GET /api/auth/options`). */
  mode: "local" | "dual" | "oidc";
}

/** En modo `oidc` la cuenta lleva además el secreto TOTP y los códigos de recuperación que entregó Keycloak al registrarla. */
export type Cuenta = CuentaConFactores;

/** Usuario ya registrado por la API, con su access token (solo para preparar escenarios). */
export interface Usuario {
  cuenta: Cuenta;
  id: string;
  token: string;
}

export interface Sesion extends Usuario {
  context: BrowserContext;
  page: Page;
}

export interface ServidorCreado {
  id: string;
  name: string;
}

function aleatorio(bytes = 4): string {
  return randomBytes(bytes).toString("hex");
}

/** Cuenta ficticia única por ejecución; la contraseña se genera en el momento. */
export function nuevaCuenta(prefijo = "e2e"): Cuenta {
  const id = aleatorio();
  return {
    email: `${prefijo}-${id}@example.com`,
    displayName: `${prefijo} ${id}`,
    password: secretoAleatorio(),
  };
}

/** Secreto efímero de prueba, distinto en cada llamada; el prefijo garantiza la política (10+, mayúscula, minúscula, número y símbolo). */
export function secretoAleatorio(): string {
  return "Pw-1".concat(aleatorio(9));
}

export function sufijo(): string {
  return aleatorio(3);
}

function ejecucion(): Run {
  return JSON.parse(readFileSync(RUN_FILE, "utf8")) as Run;
}

/** ¿La API de esta ejecución usa Keycloak (`AUTH_MODE=oidc`)? Cambia cómo se crean los usuarios y qué pantallas de acceso hay. */
export function esOidc(): boolean {
  return ejecucion().mode === "oidc";
}

/** Código de la invitación multiuso de la ejecución (registra propietarios; el registro está cerrado sin código). */
export function codigoBase(): string {
  return ejecucion().inviteCode;
}

async function comprobar(respuesta: Pick<APIResponse, "ok" | "status">, accion: string): Promise<void> {
  if (respuesta.ok()) return;
  const limite =
    respuesta.status() === 429
      ? " El límite de /api/auth está activo: pon RATE_LIMITING_ENABLED=false en infra/.env y reconstruye la API (ver README)."
      : "";
  throw new Error(`${accion}: HTTP ${respuesta.status()}.${limite}`);
}

function autorizacion(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

/**
 * Registra una cuenta por la API. Con `inviteCode` se une al servidor de esa invitación; sin él usa la invitación base
 * y abandona el servidor base, para no hacer crecer sus miembros. Si `request` es el de un contexto de navegador,
 * la cookie de refresh queda en ese contexto.
 */
export async function crearUsuario(request: APIRequestContext, inviteCode?: string, prefijo = "e2e"): Promise<Usuario> {
  if (esOidc()) {
    // Sin registro por contraseña: se crea por el tema de Keycloak, en un contexto de navegador propio y desechable.
    const context = await navegadorDelWorker().newContext();
    try {
      return (await crearUsuarioEnContexto(context, inviteCode, prefijo)).usuario;
    } finally {
      await context.close();
    }
  }
  const cuenta = nuevaCuenta(prefijo);
  const respuesta = await request.post("/api/auth/register", {
    data: { email: cuenta.email, displayName: cuenta.displayName, password: cuenta.password, inviteCode: inviteCode ?? codigoBase() },
  });
  await comprobar(respuesta, "No se pudo registrar la cuenta de prueba");
  const auth = (await respuesta.json()) as { accessToken: string; user: { id: string } };
  const usuario: Usuario = { cuenta, id: auth.user.id, token: auth.accessToken };
  if (!inviteCode) {
    await comprobar(
      await request.delete(`/api/servers/${ejecucion().serverId}/members/me`, { headers: autorizacion(usuario.token) }),
      "No se pudo salir del servidor base",
    );
  }
  return usuario;
}

/** Access token de la sesión del navegador, con el mismo lock que usa la app para que no choque con su refresh. */
export async function tokenDeSesion(page: Page): Promise<{ accessToken: string; user: { id: string } }> {
  return page.evaluate(async () => {
    const refrescar = async () => {
      const respuesta = await fetch("/api/auth/refresh", { method: "POST", credentials: "include" });
      if (!respuesta.ok) throw new Error(`refresh: HTTP ${respuesta.status}`);
      return (await respuesta.json()) as { accessToken: string; user: { id: string } };
    };
    return navigator.locks ? navigator.locks.request("somoscotorra-refresh", refrescar) : refrescar();
  });
}

/**
 * Crea un usuario por el tema de Keycloak en el contexto dado (la sesión queda abierta en la página devuelta, que ya tiene
 * la app cargada). Con `inviteCode` se une al servidor de esa invitación; sin él usa la invitación base y abandona el servidor base.
 */
export async function crearUsuarioEnContexto(
  context: BrowserContext,
  inviteCode?: string,
  prefijo = "e2e",
): Promise<{ usuario: Usuario; page: Page }> {
  const cuenta = nuevaCuenta(prefijo);
  const page = await context.newPage();
  await registrarConKeycloak(page, cuenta, inviteCode ?? codigoBase());
  const auth = await tokenDeSesion(page);
  const usuario: Usuario = { cuenta, id: auth.user.id, token: auth.accessToken };
  if (!inviteCode) {
    await comprobar(
      await context.request.delete(`/api/servers/${ejecucion().serverId}/members/me`, { headers: autorizacion(usuario.token) }),
      "No se pudo salir del servidor base",
    );
  }
  return { usuario, page };
}

export async function crearServidor(request: APIRequestContext, usuario: Usuario, nombre: string): Promise<ServidorCreado> {
  const respuesta = await request.post("/api/servers", { headers: autorizacion(usuario.token), data: { name: nombre } });
  await comprobar(respuesta, "No se pudo crear el servidor de prueba");
  return (await respuesta.json()) as ServidorCreado;
}

export async function crearInvitacion(
  request: APIRequestContext,
  usuario: Usuario,
  serverId: string,
  maxUses: number | null = null,
): Promise<{ id: string; code: string }> {
  const respuesta = await request.post(`/api/servers/${serverId}/invites`, {
    headers: autorizacion(usuario.token),
    data: { expiresAt: null, maxUses },
  });
  await comprobar(respuesta, "No se pudo crear la invitación de prueba");
  return (await respuesta.json()) as { id: string; code: string };
}

export async function crearCanal(request: APIRequestContext, usuario: Usuario, serverId: string, nombre: string): Promise<void> {
  const respuesta = await request.post(`/api/servers/${serverId}/channels`, {
    headers: autorizacion(usuario.token),
    data: { name: nombre, type: "Text" },
  });
  await comprobar(respuesta, "No se pudo crear el canal de prueba");
}

/** Canal de voz (`type: "Voice"` en la API). Devuelve su ID. */
export async function crearCanalDeVoz(request: APIRequestContext, usuario: Usuario, serverId: string, nombre: string, e2ee = false): Promise<{ id: string; name: string }> {
  const respuesta = await request.post(`/api/servers/${serverId}/channels`, {
    headers: autorizacion(usuario.token),
    data: e2ee ? { name: nombre, type: "Voice", e2ee: true } : { name: nombre, type: "Voice" },
  });
  await comprobar(respuesta, "No se pudo crear el canal de voz de prueba");
  return (await respuesta.json()) as { id: string; name: string };
}

export async function borrarCanal(request: APIRequestContext, usuario: Usuario, serverId: string, channelId: string): Promise<void> {
  await comprobar(
    await request.delete(`/api/servers/${serverId}/channels/${channelId}`, { headers: autorizacion(usuario.token) }),
    "No se pudo borrar el canal de prueba",
  );
}

export async function expulsarMiembro(request: APIRequestContext, propietario: Usuario, serverId: string, userId: string): Promise<void> {
  await comprobar(
    await request.delete(`/api/servers/${serverId}/members/${userId}`, { headers: autorizacion(propietario.token) }),
    "No se pudo expulsar al miembro de prueba",
  );
}

export async function cambiarRol(request: APIRequestContext, propietario: Usuario, serverId: string, userId: string, role: "Admin" | "Member"): Promise<void> {
  const respuesta = await request.patch(`/api/servers/${serverId}/members/${userId}`, {
    headers: autorizacion(propietario.token),
    data: { role },
  });
  await comprobar(respuesta, "No se pudo cambiar el rol de prueba");
}

/** Veta (PUT) o levanta el veto (DELETE) por la API; devuelve el estado HTTP para poder comprobar rechazos. */
export async function cambiarVeto(request: APIRequestContext, moderador: Usuario, serverId: string, userId: string, vetar: boolean): Promise<number> {
  const url = `/api/servers/${serverId}/bans/${userId}`;
  const headers = autorizacion(moderador.token);
  return (vetar ? await request.put(url, { headers }) : await request.delete(url, { headers })).status();
}

/** Silencio de servidor por la API (PUT/DELETE .../voice/mutes/{userId}). */
export async function cambiarSilencioDeServidor(request: APIRequestContext, moderador: Usuario, serverId: string, userId: string, silenciar: boolean): Promise<void> {
  const url = `/api/servers/${serverId}/voice/mutes/${userId}`;
  const headers = autorizacion(moderador.token);
  await comprobar(silenciar ? await request.put(url, { headers }) : await request.delete(url, { headers }), "No se pudo cambiar el silencio de servidor");
}

/** WAV como el que exige la API (PCM de 16 bits, mono, 48 000 Hz, cabecera de 44 bytes) con un tono ficticio. */
export function wavDeTono(ms: number, hz = 1000, amplitud = 0.8): Buffer {
  const muestras = 48 * ms;
  const wav = Buffer.alloc(44 + muestras * 2);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + muestras * 2, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(96_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(muestras * 2, 40);
  for (let i = 0; i < muestras; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / 48_000) * amplitud * 32_767), 44 + i * 2);
  return wav;
}

/** Añade un sonido al panel del servidor por la API (solo Admin o propietario). */
export async function crearSonido(
  request: APIRequestContext,
  usuario: Usuario,
  serverId: string,
  nombre: string,
  { emoji = null, ms = 1500 }: { emoji?: string | null; ms?: number } = {},
): Promise<{ id: string; name: string }> {
  const respuesta = await request.post(`/api/servers/${serverId}/sounds`, {
    headers: autorizacion(usuario.token),
    data: { name: nombre, emoji, audio: wavDeTono(ms).toString("base64") },
  });
  await comprobar(respuesta, "No se pudo crear el sonido de prueba");
  return (await respuesta.json()) as { id: string; name: string };
}

/** Estado HTTP de aceptar una invitación (para comprobar que una invitación revocada ya no sirve). */
export async function aceptarInvitacion(request: APIRequestContext, usuario: Usuario, codigo: string): Promise<number> {
  return (await request.post(`/api/invites/${encodeURIComponent(codigo)}/accept`, { headers: autorizacion(usuario.token) })).status();
}

/** Servidores del usuario según la API. */
export async function servidoresDe(request: APIRequestContext, usuario: Usuario): Promise<ServidorCreado[]> {
  const respuesta = await request.get("/api/servers", { headers: autorizacion(usuario.token) });
  await comprobar(respuesta, "No se pudo listar los servidores");
  return (await respuesta.json()) as ServidorCreado[];
}

/** Registro por la interfaz. Con `inviteCode` vacío y sesión anónima, el servidor lo rechazará. */
export async function registrarPorUi(page: Page, cuenta: Cuenta, inviteCode: string): Promise<void> {
  if (esOidc()) {
    await registrarConKeycloak(page, cuenta, inviteCode);
    return;
  }
  await page.goto("/register");
  await page.getByLabel("Correo electrónico").fill(cuenta.email);
  await page.getByLabel("Nombre visible").fill(cuenta.displayName);
  await page.getByLabel("Contraseña", { exact: true }).fill(cuenta.password);
  await page.getByLabel("Repite la contraseña", { exact: true }).fill(cuenta.password);
  await page.getByLabel("Código de invitación").fill(inviteCode);
  // Se espera la respuesta del registro: con un 429 (límite de /api/auth) no habrá navegación y el fallo debe decir por qué.
  const [respuesta] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/auth/register") && r.request().method() === "POST"),
    page.getByRole("button", { name: "Crear cuenta" }).click(),
  ]);
  await comprobar(respuesta, "No se pudo registrar la cuenta por la interfaz");
  await page.getByRole("navigation", { name: "Servidores" }).waitFor();
}

/** Abre el cajón de miembros si está cerrado (recuerda su estado en localStorage); si ya está abierto, no hace nada. */
export async function abrirMiembros(page: Page): Promise<void> {
  const boton = page.getByRole("button", { name: /^(Mostrar|Ocultar) miembros/ });
  await boton.waitFor();
  if ((await boton.getAttribute("aria-expanded")) !== "true") await boton.click();
  await page.getByRole("complementary", { name: "Miembros" }).waitFor();
}

let navegador: Browser | null = null;

function navegadorDelWorker(): Browser {
  if (!navegador) throw new Error("No hay navegador del worker: importa `test` de support.ts.");
  return navegador;
}

/**
 * Fixtures: `nuevaSesion()` crea un usuario en un contexto de navegador propio (la cookie de refresh queda en ese contexto)
 * y abre la aplicación con la sesión restaurada. En `local` se registra por la API; en `oidc`, por el tema de Keycloak.
 * Así cada prueba hace un registro y ningún login. Los contextos se cierran solos al terminar la prueba.
 */
export const test = base.extend<
  { nuevaSesion: (opciones?: { inviteCode?: string; prefijo?: string }) => Promise<Sesion>; _tiempoOidc: void },
  { _navegadorDelWorker: void }
>({
  _navegadorDelWorker: [
    async ({ browser }, entregar) => {
      navegador = browser;
      await entregar();
      navegador = null;
    },
    { scope: "worker", auto: true },
  ],
  // Registrarse por Keycloak (registro, alta de TOTP y códigos) tarda segundos: el tope de cada prueba se triplica en `oidc`.
  _tiempoOidc: [
    // Playwright exige desestructurar el primer argumento aunque no use ninguna fixture.
    // eslint-disable-next-line no-empty-pattern
    async ({}, entregar, testInfo) => {
      if (esOidc()) testInfo.setTimeout(testInfo.timeout * 3);
      await entregar();
    },
    { auto: true },
  ],
  nuevaSesion: async ({ browser }, entregar) => {
    const contextos: BrowserContext[] = [];
    await entregar(async ({ inviteCode, prefijo } = {}) => {
      const context = await browser.newContext();
      contextos.push(context);
      if (esOidc()) {
        const { usuario, page } = await crearUsuarioEnContexto(context, inviteCode, prefijo);
        return { ...usuario, context, page };
      }
      const usuario = await crearUsuario(context.request, inviteCode, prefijo);
      const page = await context.newPage();
      await page.goto("/");
      await page.getByRole("navigation", { name: "Servidores" }).waitFor();
      return { ...usuario, context, page };
    });
    for (const context of contextos) await context.close();
  },
});

import { crearCanalDeVoz, crearInvitacion, crearServidor, crearUsuario, expect, sufijo, test, type Sesion } from "./support";
import type { Page } from "@playwright/test";

// Supresión de ruido (incremento 3): interfaz y preferencia. Contra la API y LiveKit reales, con el micrófono falso de
// Chromium (ver playwright.config.ts). La CSP de producción no se prueba aquí (Vite no envía CSP): ver infra/PRODUCCION.md.
test.describe.configure({ timeout: 90_000 });

const KEY_ON = "somoscotorra.voice.noiseSuppression";
const KEY_THRESHOLD = "somoscotorra.voice.gateThreshold";

const panel = (page: Page) => page.getByRole("region", { name: "Conexión de voz" });
const estado = (page: Page) => panel(page).locator(".voice-status");
const seccion = (page: Page) => page.getByRole("region", { name: "Voz y audio" });
const interruptorPanel = (page: Page) => panel(page).getByLabel("Supresión de ruido");

async function abrirAjustes(page: Page): Promise<void> {
  const boton = panel(page).getByRole("button", { name: "Detalles y ajustes de voz" });
  if ((await boton.getAttribute("aria-expanded")) !== "true") await boton.click();
}

/** Un miembro con la página del servidor abierta y un canal de voz. */
async function conCanal(nuevaSesion: (o?: { inviteCode?: string; prefijo?: string }) => Promise<Sesion>, request: Parameters<typeof crearUsuario>[0]) {
  const dueno = await crearUsuario(request, undefined, "dueno");
  const servidor = await crearServidor(request, dueno, `Ruido ${sufijo()}`);
  const invitacion = await crearInvitacion(request, dueno, servidor.id);
  const canal = await crearCanalDeVoz(request, dueno, servidor.id, `sala-${sufijo()}`);
  const sesion = await nuevaSesion({ inviteCode: invitacion.code, prefijo: "ruido" });
  await sesion.page.goto(`/servers/${servidor.id}`);
  const boton = sesion.page.getByRole("complementary", { name: "Canales" }).getByRole("button", { name: `Canal de voz ${canal.name}` });
  await expect(boton).toBeVisible();
  return { sesion, boton };
}

test("la supresión está activa por defecto y la preferencia se conserva al recargar", async ({ nuevaSesion }) => {
  const { page } = await nuevaSesion();
  await page.goto("/settings/voice");
  const interruptor = seccion(page).getByLabel("Supresión de ruido");
  await expect(interruptor).toBeChecked();
  await expect(seccion(page).getByLabel("Sensibilidad de entrada")).toHaveValue("-50");

  await interruptor.uncheck();
  await seccion(page).getByLabel("Sensibilidad de entrada").evaluate((el: HTMLInputElement) => {
    // Con la supresión apagada la sensibilidad está deshabilitada y se explica.
    if (!el.disabled) throw new Error("la sensibilidad debería estar deshabilitada");
  });
  await expect(seccion(page).getByText(/actúa la del navegador/).first()).toBeVisible();
  await interruptor.check();
  await seccion(page).getByLabel("Sensibilidad de entrada").fill("-35");
  await expect(seccion(page).getByText("-35 dB")).toBeVisible();
  await interruptor.uncheck();
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY_ON)).toBe("off");
  expect(await page.evaluate((k) => localStorage.getItem(k), KEY_THRESHOLD)).toBe("-35");

  await page.reload();
  await expect(seccion(page).getByLabel("Supresión de ruido")).not.toBeChecked();
  await expect(seccion(page).getByLabel("Sensibilidad de entrada")).toHaveValue("-35");
});

test("«Probar micrófono» mide el nivel sin llamada y la captura termina al detener", async ({ nuevaSesion }) => {
  const { page } = await nuevaSesion();
  await page.goto("/settings/voice");
  await seccion(page).getByRole("button", { name: "Probar micrófono" }).click();
  await expect(seccion(page).getByRole("button", { name: "Detener prueba" })).toBeVisible({ timeout: 20_000 });
  // El medidor se mueve: el texto pasa a mostrar decibelios y si se transmite.
  await expect(seccion(page).getByTestId("noise-meter-text")).toHaveText(/dB · (No se transmite|Se transmite)/, { timeout: 20_000 });
  await seccion(page).getByRole("button", { name: "Detener prueba" }).click();
  await expect(seccion(page).getByRole("button", { name: "Probar micrófono" })).toBeVisible();
  await expect(seccion(page).getByTestId("noise-meter-text")).toHaveText(/Pulsa «Probar micrófono»/);
});

test("en llamada, apagar y encender la supresión no corta la llamada y el panel y Configuración van a la par", async ({ nuevaSesion, request }) => {
  const { sesion, boton } = await conCanal(nuevaSesion, request);
  const page = sesion.page;
  await boton.click();
  await expect(estado(page)).toHaveText("Conectado", { timeout: 25_000 });

  await abrirAjustes(page);
  await expect(interruptorPanel(page)).toBeChecked();
  // Sin aviso de fallo: la supresión carga sin problemas en el entorno de pruebas.
  await expect(page.getByTestId("noise-fallback")).toHaveCount(0);

  await interruptorPanel(page).uncheck();
  await expect(estado(page)).toHaveText("Conectado");
  await interruptorPanel(page).check();
  await expect(estado(page)).toHaveText("Conectado");

  // Configuración dentro de la llamada (navegación en la propia página: la llamada sigue).
  await page.getByRole("link", { name: "Configuración de usuario" }).click();
  await page.getByRole("link", { name: "Voz y audio" }).click();
  await expect(seccion(page).getByLabel("Supresión de ruido")).toBeChecked();

  await seccion(page).getByLabel("Supresión de ruido").uncheck();
  await abrirAjustes(page);
  await expect(interruptorPanel(page)).not.toBeChecked();
  await interruptorPanel(page).check();
  await expect(seccion(page).getByLabel("Supresión de ruido")).toBeChecked();
  await expect(estado(page)).toHaveText("Conectado");
  // En llamada no hay «Probar micrófono»: el medidor usa el de la llamada.
  await expect(seccion(page).getByRole("button", { name: "Probar micrófono" })).toHaveCount(0);
  await expect(seccion(page).getByRole("meter", { name: "Nivel de entrada" })).toBeVisible();
});

// Fallos de la supresión: la llamada sigue conectada con la supresión del navegador y se avisa (RF-10). Los dos fallos se
// provocan antes de que cargue la aplicación.
const FALLOS: Array<{ nombre: string; guion: () => void }> = [
  {
    nombre: "sin AudioWorkletNode",
    guion: () => {
      Object.defineProperty(window, "AudioWorkletNode", { value: undefined, configurable: true });
    },
  },
  {
    nombre: "con WebAssembly.compile fallando (como un bloqueo de la CSP)",
    guion: () => {
      WebAssembly.compile = () => Promise.reject(new Error("bloqueado"));
    },
  },
];

for (const fallo of FALLOS) {
  test(`${fallo.nombre}: avisa, la llamada sigue conectada y la preferencia sigue activa`, async ({ nuevaSesion, request }) => {
    const { sesion, boton } = await conCanal(nuevaSesion, request);
    const page = sesion.page;
    await page.addInitScript(fallo.guion);
    await page.reload();
    await boton.click();
    await expect(estado(page)).toHaveText("Conectado", { timeout: 25_000 });
    await expect(page.getByTestId("noise-fallback")).toHaveText("No se pudo activar la supresión de ruido: se usa la del navegador.", { timeout: 25_000 });
    await expect(estado(page)).toHaveText("Conectado");
    // El fallo no silencia ni deja «solo escuchando»: el botón sigue siendo «Silenciar».
    await expect(panel(page).getByRole("button", { name: "Silenciar" })).toBeVisible();
    // La preferencia no se toca: se reintenta al volver a entrar.
    expect(await page.evaluate((k) => localStorage.getItem(k), KEY_ON)).not.toBe("off");
  });
}

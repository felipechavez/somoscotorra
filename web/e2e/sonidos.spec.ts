import {
  borrarCanal, cambiarRol, cambiarSilencioDeServidor, crearCanalDeVoz, crearInvitacion, crearServidor, crearSonido, crearUsuario, expect, secretoAleatorio,
  sufijo, test, wavDeTono, type ServidorCreado, type Sesion, type Usuario,
} from "./support";
import type { APIRequestContext, Locator, Page, Request } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SOUND_EMOJIS } from "../src/voice/soundboard/names";

// Panel de sonidos (plan 021) contra la API, S3 y LiveKit reales. Para saber que algo suena no basta con el evento: se cuelga un
// AnalyserNode de la ganancia que va al altavoz y se mide la señal. Eso no demuestra que se oiga por un altavoz (T-20).
test.describe.configure({ timeout: 120_000 });
test.use({
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--mute-audio"] },
});

type NuevaSesion = (opciones?: { inviteCode?: string; prefijo?: string }) => Promise<Sesion>;

const CLAVE = secretoAleatorio();
/** Tono de los sonidos de prueba (ver `wavDeTono`): amplitud 0,8 y 1000 Hz. */
const AMPLITUD = 0.8;

/** La descarga del audio en S3: `…/sounds/{serverId}/{soundId}?firma`. */
const urlDelAudio = /\/sounds\/[0-9a-f]{32}\/[0-9a-f]{32}\?/;

const panelVoz = (page: Page) => page.getByRole("region", { name: "Conexión de voz" });
const estado = (page: Page) => panelVoz(page).locator(".voice-status");
const barra = (page: Page) => page.getByRole("complementary", { name: "Canales" });
const botonCanal = (page: Page, nombre: string) => barra(page).getByRole("button", { name: `Canal de voz ${nombre}` });
const participantes = (page: Page, canal: string) =>
  barra(page).getByRole("list", { name: `Participantes en ${canal}` }).getByTestId("voice-participant");
const botonSonidos = (page: Page) => panelVoz(page).getByRole("button", { name: "Sonidos", exact: true });
const panel = (page: Page) => page.getByRole("dialog", { name: "Sonidos" });
const sonido = (page: Page, nombre: string) => panel(page).getByRole("button", { name: `Reproducir «${nombre}»` });
const ensordecer = (page: Page) => panelVoz(page).getByRole("button", { name: "Ensordecer" });

type Medida = { arranques: number; pico: number; ahora: number; hz: number; contextos: AudioContextState[] };

/**
 * Cuenta los arranques de fuentes y mide la señal de los contextos que mandan una ganancia audible al altavoz: los de los
 * sonidos del panel. El sondeo del supresor de ruido también arranca una fuente, pero sale con ganancia cero.
 */
async function medirAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __audio: { arranques: number; pico: number; hz: number; tomas: AnalyserNode[] } };
    w.__audio = { arranques: 0, pico: 0, hz: 0, tomas: [] };
    const arrancar = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (w.__audio.tomas.some((t) => t.context === this.context)) w.__audio.arranques++;
      return arrancar.apply(this, args);
    };
    const conectar = AudioNode.prototype.connect as (this: AudioNode, destino: AudioNode) => AudioNode;
    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      const resultado = (conectar as (...a: unknown[]) => AudioNode).apply(this, args);
      if (this instanceof GainNode && this.gain.value > 0 && args[0] instanceof AudioDestinationNode) {
        const toma = this.context.createAnalyser();
        toma.fftSize = 2048;
        toma.smoothingTimeConstant = 0;
        conectar.call(this, toma);
        w.__audio.tomas.push(toma);
        const muestras = new Float32Array(toma.fftSize);
        const espectro = new Float32Array(toma.frequencyBinCount);
        setInterval(() => {
          if (toma.context.state !== "running") return;
          toma.getFloatTimeDomainData(muestras);
          const pico = muestras.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
          if (pico <= w.__audio.pico) return;
          w.__audio.pico = pico;
          toma.getFloatFrequencyData(espectro);
          w.__audio.hz = (espectro.indexOf(Math.max(...espectro)) * toma.context.sampleRate) / toma.fftSize;
        }, 10);
      }
      return resultado;
    } as typeof AudioNode.prototype.connect;
  });
}

const medida = (page: Page): Promise<Medida> =>
  page.evaluate(() => {
    const a = (window as unknown as { __audio: { arranques: number; pico: number; hz: number; tomas: AnalyserNode[] } }).__audio;
    // Pico de este instante (no el máximo acumulado), para saber si algo sigue sonando.
    let ahora = 0;
    for (const toma of a.tomas) {
      if (toma.context.state !== "running") continue;
      const muestras = new Float32Array(toma.fftSize);
      toma.getFloatTimeDomainData(muestras);
      for (const v of muestras) ahora = Math.max(ahora, Math.abs(v));
    }
    return { arranques: a.arranques, pico: a.pico, ahora, hz: a.hz, contextos: a.tomas.map((t) => t.context.state) };
  });

const reiniciarPico = (page: Page) => page.evaluate(() => void ((window as unknown as { __audio: { pico: number } }).__audio.pico = 0));

/** Espera a que suene por `vez`-ésima vez y comprueba que la señal es el tono de prueba al volumen indicado (0 a 1). */
async function esperarTono(page: Page, vez: number, volumen = 0.5, tono = 1000): Promise<void> {
  await expect.poll(async () => (await medida(page)).arranques).toBe(vez);
  await expect.poll(async () => (await medida(page)).pico).toBeGreaterThan(AMPLITUD * volumen * 0.9);
  const { pico, hz } = await medida(page);
  expect(pico).toBeLessThan(AMPLITUD * volumen * 1.1);
  expect(Math.abs(hz - tono)).toBeLessThan(50);
}

interface Escenario {
  dueno: Usuario;
  servidor: ServidorCreado;
  canales: { id: string; name: string }[];
  miembros: Sesion[];
}

/** Servidor desechable con canales de voz, `n` miembros con la página abierta y midiendo su audio, y el propietario por API. */
async function escenario(
  nuevaSesion: NuevaSesion, request: APIRequestContext, n: number, { canales = 1, e2ee = false } = {},
): Promise<Escenario> {
  const dueno = await crearUsuario(request, undefined, "dueno");
  const servidor = await crearServidor(request, dueno, `Sonidos ${sufijo()}`);
  const invitacion = await crearInvitacion(request, dueno, servidor.id);
  const salas: Escenario["canales"] = [];
  for (let i = 0; i < canales; i++) salas.push(await crearCanalDeVoz(request, dueno, servidor.id, `sala${i}-${sufijo()}`, e2ee));
  const miembros: Sesion[] = [];
  for (let i = 0; i < n; i++) {
    const sesion = await nuevaSesion({ inviteCode: invitacion.code, prefijo: "son" });
    await medirAudio(sesion.page);
    await sesion.page.goto(`/servers/${servidor.id}`);
    await expect(botonCanal(sesion.page, salas[0]!.name)).toBeVisible();
    miembros.push(sesion);
  }
  return { dueno, servidor, canales: salas, miembros };
}

/** Entra al canal y espera a constar en él: hasta que llega el webhook de LiveKit, la API respondería 409 al pulsar. */
async function entrar(sesion: Sesion, canal: string, clave?: string): Promise<void> {
  await botonCanal(sesion.page, canal).click();
  if (clave) {
    const dialogo = sesion.page.getByRole("dialog");
    await dialogo.getByLabel("Contraseña del canal").fill(clave);
    await dialogo.getByRole("button", { name: "Entrar" }).click();
  }
  await expect(estado(sesion.page)).toHaveText("Conectado", { timeout: 25_000 });
  await expect(participantes(sesion.page, canal).filter({ hasText: sesion.cuenta.displayName })).toBeVisible({ timeout: 20_000 });
}

async function abrirSonidos(page: Page): Promise<void> {
  await botonSonidos(page).click();
  await expect(panel(page)).toBeVisible();
}

test("lo que pulsa uno suena en los dos del canal y no en quien está en otro", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala, otra], miembros: [a, b, c] } = await escenario(nuevaSesion, request, 3, { canales: 2 });
  await crearSonido(request, dueno, servidor.id, "Bocina", { emoji: "📣" });
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  await entrar(c!, otra!.name);

  await abrirSonidos(a!.page);
  await expect(sonido(a!.page, "Bocina")).toBeEnabled();
  // Sin motivo de bloqueo, la región de estado sigue en el árbol de accesibilidad (para que se anuncie al llenarse) y no
  // ocupa sitio: el panel mide lo mismo que sin ella.
  const region = panel(a!.page).getByRole("status");
  await expect(region).toHaveCount(1);
  await expect(region).toBeEmpty();
  const alto = async () => (await panel(a!.page).boundingBox())!.height;
  const conRegion = await alto();
  const vacia = panel(a!.page).locator('[role="status"]');
  await vacia.evaluate((e: HTMLElement) => (e.style.display = "none"));
  expect(await alto()).toBe(conRegion);
  await vacia.evaluate((e: HTMLElement) => e.style.removeProperty("display"));

  await sonido(a!.page, "Bocina").click();
  await esperarTono(a!.page, 1);
  await esperarTono(b!.page, 1);
  expect(await medida(c!.page)).toMatchObject({ arranques: 0, pico: 0 });

  // Repetirlo no vuelve a descargarlo.
  const descargas: string[] = [];
  b!.page.on("request", (r) => void (r.url().endsWith("/audio") && descargas.push(r.url())));
  await sonido(a!.page, "Bocina").click();
  await expect.poll(async () => (await medida(b!.page)).arranques).toBe(2);
  expect(descargas).toEqual([]);

  // Salir cierra el contexto de audio: no queda nada vivo ni sonando.
  await panelVoz(a!.page).getByRole("button", { name: "Desconectar" }).click();
  await expect(panel(a!.page)).toHaveCount(0);
  await expect.poll(async () => (await medida(a!.page)).contextos).toEqual(["closed"]);
});

test("el volumen y el apagado son de cada uno y se conservan al recargar; el límite del canal se explica", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = await escenario(nuevaSesion, request, 2);
  await crearSonido(request, dueno, servidor.id, "Bocina");
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  await abrirSonidos(a!.page);
  await abrirSonidos(b!.page);

  await panel(a!.page).getByRole("slider", { name: "Volumen de los sonidos" }).fill("20");
  await a!.page.keyboard.press("Escape");
  await expect(botonSonidos(a!.page)).toBeFocused();
  await sonido(b!.page, "Bocina").click();
  await esperarTono(a!.page, 1, 0.2);
  await esperarTono(b!.page, 1, 0.5);

  const descargas: string[] = [];
  a!.page.on("request", (r) => void (r.url().endsWith("/audio") && descargas.push(r.url())));
  await abrirSonidos(a!.page);
  await panel(a!.page).getByRole("switch", { name: "Oír los sonidos" }).uncheck();
  await expect(sonido(a!.page, "Bocina")).toBeDisabled();
  await expect(panel(a!.page)).toContainText("Has apagado los sonidos");

  await a!.page.reload();
  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  await expect(panel(a!.page).getByRole("slider", { name: "Volumen de los sonidos" })).toHaveValue("20");
  await expect(panel(a!.page).getByRole("switch", { name: "Oír los sonidos" })).not.toBeChecked();
  // Que el tono anterior haya terminado: dos a la vez se suman.
  await expect.poll(async () => (await medida(b!.page)).ahora).toBeLessThan(0.01);
  await reiniciarPico(b!.page);
  await sonido(b!.page, "Bocina").click();
  await esperarTono(b!.page, 2);
  // Apagado: ni suena ni se descarga.
  expect(await medida(a!.page)).toMatchObject({ arranques: 0, pico: 0 });
  expect(descargas).toEqual([]);

  const aviso = panel(b!.page).getByRole("alert");
  await expect(async () => {
    await sonido(b!.page, "Bocina").click();
    await expect(aviso).toHaveText("El canal ha alcanzado el límite de sonidos. Inténtalo en unos segundos.", { timeout: 500 });
  }).toPass({ timeout: 8_000, intervals: [100] });
});

test("ensordecido corta y no suena ni deja pulsar; con silencio de servidor oye pero no pulsa", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = await escenario(nuevaSesion, request, 2);
  await crearSonido(request, dueno, servidor.id, "Largo", { ms: 5000 });
  await crearSonido(request, dueno, servidor.id, "Lento");
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  await abrirSonidos(a!.page);
  await sonido(a!.page, "Largo").click();
  await expect.poll(async () => (await medida(b!.page)).ahora).toBeGreaterThan(0.3);

  // Se corta en el acto (quedan 5 s de sonido) y al volver a oír no se reanuda.
  await ensordecer(b!.page).click();
  await expect.poll(async () => (await medida(b!.page)).ahora, { timeout: 1_000, intervals: [50] }).toBeLessThan(0.01);
  await ensordecer(b!.page).click();
  await expect(ensordecer(b!.page)).toHaveAttribute("aria-pressed", "false");
  await b!.page.waitForTimeout(300);
  expect((await medida(b!.page)).ahora).toBeLessThan(0.01);

  // Ensordecido: ni suena ni se puede pulsar, y el panel dice por qué.
  await ensordecer(b!.page).click();
  await abrirSonidos(b!.page);
  await expect(sonido(b!.page, "Largo")).toBeDisabled();
  await expect(panel(b!.page).getByRole("status").filter({ hasText: "Estás ensordecido" })).toBeVisible();
  const antes = (await medida(b!.page)).arranques;
  await sonido(a!.page, "Largo").click();
  await expect.poll(async () => (await medida(a!.page)).arranques).toBe(2);
  await b!.page.waitForTimeout(1_000);
  expect((await medida(b!.page)).arranques).toBe(antes);
  await ensordecer(b!.page).click();

  // Ensordecerse mientras se descarga y volver a oír antes de que termine: ese sonido ya no suena.
  let soltar!: () => void;
  const retenida = new Promise<void>((resolve) => (soltar = resolve));
  let pedida = false;
  await b!.page.route(urlDelAudio, async (route) => {
    pedida = true;
    await retenida;
    await route.continue().catch(() => undefined); // abortada por el cliente
  });
  await sonido(a!.page, "Lento").click();
  await expect.poll(() => pedida).toBe(true);
  await ensordecer(b!.page).click();
  await expect(ensordecer(b!.page)).toHaveAttribute("aria-pressed", "true");
  await ensordecer(b!.page).click();
  await expect(ensordecer(b!.page)).toHaveAttribute("aria-pressed", "false");
  soltar();
  await b!.page.waitForTimeout(1_000);
  expect((await medida(b!.page)).arranques).toBe(antes);
  await b!.page.unroute(urlDelAudio);

  // Silencio de moderador: oye, pero no puede pulsar.
  await cambiarSilencioDeServidor(request, dueno, servidor.id, b!.id, true);
  if (!(await panel(b!.page).isVisible())) await abrirSonidos(b!.page);
  await expect(panel(b!.page).getByRole("status").filter({ hasText: "Un moderador te ha silenciado" })).toBeVisible({ timeout: 20_000 });
  await expect(sonido(b!.page, "Lento")).toBeDisabled();
  await sonido(a!.page, "Lento").click();
  await expect.poll(async () => (await medida(b!.page)).arranques).toBe(antes + 1);
});

test("apagar los sonidos o cambiar de canal corta lo que suena", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala, otra], miembros: [a] } = await escenario(nuevaSesion, request, 1, { canales: 2 });
  await crearSonido(request, dueno, servidor.id, "Largo", { ms: 5000 });
  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  await sonido(a!.page, "Largo").click();
  await expect.poll(async () => (await medida(a!.page)).ahora).toBeGreaterThan(0.3);

  // Apagar corta en el acto y volver a encender no lo reanuda.
  const interruptor = panel(a!.page).getByRole("switch", { name: "Oír los sonidos" });
  await interruptor.uncheck();
  await expect.poll(async () => (await medida(a!.page)).ahora, { timeout: 1_000, intervals: [50] }).toBeLessThan(0.01);
  await interruptor.check();
  await a!.page.waitForTimeout(300);
  expect((await medida(a!.page)).ahora).toBeLessThan(0.01);

  await sonido(a!.page, "Largo").click();
  await expect.poll(async () => (await medida(a!.page)).ahora).toBeGreaterThan(0.3);
  await entrar(a!, otra!.name);
  await expect(panel(a!.page)).toHaveCount(0);
  await expect.poll(async () => (await medida(a!.page)).contextos).toEqual(["closed"]);
});

test("con default-src y connect-src impuestas suena sin violaciones, y un <audio> a S3 sí la produce", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  const creado = await crearSonido(request, dueno, servidor.id, "Bocina");
  // Los orígenes de S3 y de LiveKit salen de la propia API, sean cuales sean los puertos.
  const headers = { Authorization: `Bearer ${dueno.token}` };
  const descarga = (await (await request.get(`/api/servers/${servidor.id}/sounds/${creado.id}/audio`, { headers })).json()) as { url: string };
  const s3 = new URL(descarga.url).origin;
  const voz = (await (await request.post(`/api/servers/${servidor.id}/channels/${sala!.id}/voice/token`, { headers })).json()) as { url: string };
  const livekit = new URL(voz.url);
  // Vite no envía CSP: se impone a los documentos. `script-src` y `style-src` solo abren lo que Vite necesita en desarrollo.
  const csp = [
    "default-src 'self'", `connect-src 'self' ${s3} ws://${livekit.host} http://${livekit.host}`,
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", `img-src 'self' ${s3}`, "worker-src 'self' blob:",
  ].join("; ");
  // Un documento servido por `route.fulfill` cuenta como de red pública y Chromium le cortaría los WebSocket a localhost.
  await a!.context.grantPermissions(["microphone", "local-network-access"]);
  await a!.page.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": csp } });
  });
  await a!.page.addInitScript(() => {
    const w = window as unknown as { __violaciones: string[] };
    w.__violaciones = [];
    document.addEventListener("securitypolicyviolation", (e) => w.__violaciones.push(e.effectiveDirective));
  });
  const violaciones = () => a!.page.evaluate(() => (window as unknown as { __violaciones: string[] }).__violaciones);
  await a!.page.reload();

  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  await sonido(a!.page, "Bocina").click();
  await esperarTono(a!.page, 1);
  expect(await violaciones()).toEqual([]);

  // Añadir (leer el archivo y decodificarlo) y quitar tampoco necesitan nada que la política no permita.
  // La escucha previa tampoco: suena con la política puesta.
  await anadir(a!.page).click();
  await elegir(a!.page, { name: "nuevo.wav", mimeType: "audio/wav", buffer: wavEstereo(1_000) });
  await reiniciarPico(a!.page);
  await dialogoAlta(a!.page).getByRole("button", { name: "Escuchar" }).click();
  await expect.poll(async () => (await medida(a!.page)).arranques).toBe(2);
  await expect.poll(async () => (await medida(a!.page)).pico).toBeGreaterThan(AMPLITUD * 0.5 * 0.9);
  await enviar(dialogoAlta(a!.page)).click();
  await expect(anadir(a!.page)).toBeFocused();
  await expect(sonido(a!.page, "nuevo")).toBeVisible();
  await quitarDesdeElPanel(a!.page, "nuevo");
  expect(await violaciones()).toEqual([]);

  // La política se aplica de verdad: el camino que no se usa queda bloqueado, igual que un destino ajeno.
  await a!.page.evaluate((url) => void new Audio(url).load(), descarga.url);
  await expect.poll(violaciones).toEqual(["media-src"]);
  await a!.page.evaluate(() => fetch("https://fuera.example.com/").catch(() => undefined));
  await expect.poll(violaciones).toEqual(["media-src", "connect-src"]);
});

test("en un canal cifrado suena en los dos y el panel avisa de que no va cifrado", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = await escenario(nuevaSesion, request, 2, { e2ee: true });
  await crearSonido(request, dueno, servidor.id, "Bocina");
  await entrar(a!, sala!.name, CLAVE);
  await entrar(b!, sala!.name, CLAVE);
  await abrirSonidos(a!.page);
  await expect(panel(a!.page)).toContainText("Los sonidos no van cifrados: el servidor sabe cuál se pulsa y cuándo.");
  await sonido(a!.page, "Bocina").click();
  await esperarTono(a!.page, 1);
  await esperarTono(b!.page, 1);
});

/** Posición y tamaño de la barra de botones: cuántas líneas ocupa y si algo se sale. */
const medirBarra = (page: Page) =>
  page.evaluate(() => {
    const fila = document.querySelector<HTMLElement>(".voice-controls")!;
    const hijos = [...fila.children].map((h) => h.getBoundingClientRect()).filter((r) => r.width > 0);
    const centros = hijos.map((r) => r.top + r.height / 2).sort((x, y) => x - y);
    const lineas = 1 + centros.filter((c, i) => i > 0 && c - centros[i - 1]! > 12).length;
    const caja = fila.getBoundingClientRect();
    return {
      lineas,
      barraLateral: Math.round(document.querySelector(".sidebar")!.getBoundingClientRect().width),
      util: Math.round(caja.width),
      ocupado: Math.round(Math.max(...hijos.map((r) => r.right)) - Math.min(...hijos.map((r) => r.left))),
      botones: [...fila.querySelectorAll(".dock-btn")].map((b) => Math.round(b.getBoundingClientRect().width)),
      desborda: fila.scrollWidth > fila.clientWidth,
    };
  });

for (const e2ee of [false, true]) {
  test(`diseño ${e2ee ? "con" : "sin"} candado: el panel cabe a 360, 800 y 1280 px y la barra cumple`, async ({ nuevaSesion, request }, testInfo) => {
    const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1, { e2ee });
    for (const [i, nombre] of ["Bocina", "Aplausos", "Redoble", "Un nombre de sonido muy largo", "Grillos", "Campana", "Trompeta", "Risas"].entries()) {
      await crearSonido(request, dueno, servidor.id, nombre, { emoji: i % 2 ? null : "🎺", ms: 100 });
    }
    await entrar(a!, sala!.name, e2ee ? CLAVE : undefined);

    for (const [ancho, alto] of [[1280, 720], [800, 600], [360, 640]] as const) {
      await a!.page.setViewportSize({ width: ancho, height: alto });
      const barraMedida = await medirBarra(a!.page);
      testInfo.annotations.push({ type: "barra", description: `${ancho}px ${e2ee ? "con" : "sin"} candado ${JSON.stringify(barraMedida)}` });
      console.log(`[barra] ${ancho}px ${e2ee ? "con" : "sin"} candado ${JSON.stringify(barraMedida)}`);
      expect(barraMedida.botones).toHaveLength(6);
      expect(barraMedida.desborda).toBe(false);
      if (ancho === 1280) expect(barraMedida.barraLateral).toBe(272);
      if (ancho === 800) expect(barraMedida.barraLateral).toBe(208);
      // En la barra de 13rem con candado puede ocupar dos líneas.
      expect(barraMedida.lineas).toBeLessThanOrEqual(ancho === 800 && e2ee ? 2 : 1);

      await abrirSonidos(a!.page);
      await expect(sonido(a!.page, "Risas")).toBeAttached();
      const caja = (await panel(a!.page).boundingBox())!;
      expect(caja.x).toBeGreaterThanOrEqual(0);
      expect(caja.y).toBeGreaterThanOrEqual(0);
      expect(caja.x + caja.width).toBeLessThanOrEqual(ancho);
      expect(caja.y + caja.height).toBeLessThanOrEqual(alto);
      // El último se alcanza desplazando el panel.
      await sonido(a!.page, "Risas").scrollIntoViewIfNeeded();
      await expect(sonido(a!.page, "Risas")).toBeInViewport();
      await a!.page.keyboard.press("Escape");
      await expect(panel(a!.page)).toHaveCount(0);
      await expect(botonSonidos(a!.page)).toBeFocused();
    }
  });
}

type Archivo = { name: string; mimeType: string; buffer: Buffer };

/** WAV de PCM de 16 bits con el mismo tono en sus dos canales: un formato que la API no admite tal cual. */
function wavEstereo(ms: number, hz = 1000, frecuencia = 44_100): Buffer {
  const muestras = Math.round((frecuencia * ms) / 1000);
  const wav = Buffer.alloc(44 + muestras * 4);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + muestras * 4, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(frecuencia, 24);
  wav.writeUInt32LE(frecuencia * 4, 28);
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(muestras * 4, 40);
  for (let i = 0; i < muestras; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * hz * i) / frecuencia) * AMPLITUD * 32_767);
    wav.writeInt16LE(v, 44 + i * 4);
    wav.writeInt16LE(v, 46 + i * 4);
  }
  return wav;
}

/** Un archivo comprimido de verdad (Opus en WebM), grabado por el propio navegador en tiempo real. */
async function grabarOpus(page: Page, ms: number): Promise<Buffer> {
  const base64 = await page.evaluate(async (duracion) => {
    const context = new AudioContext();
    await context.resume();
    const destino = context.createMediaStreamDestination();
    const oscilador = context.createOscillator();
    oscilador.frequency.value = 1000;
    oscilador.connect(destino);
    const grabador = new MediaRecorder(destino.stream, { mimeType: "audio/webm;codecs=opus" });
    const trozos: Blob[] = [];
    grabador.ondataavailable = (e) => trozos.push(e.data);
    const fin = new Promise((resolve) => (grabador.onstop = resolve));
    oscilador.start();
    grabador.start();
    await new Promise((resolve) => setTimeout(resolve, duracion));
    grabador.stop();
    await fin;
    await context.close();
    const url = await new Promise<string>((resolve) => {
      const lector = new FileReader();
      lector.onload = () => resolve(lector.result as string);
      lector.readAsDataURL(new Blob(trozos));
    });
    return url.slice(url.indexOf(",") + 1);
  }, ms);
  return Buffer.from(base64, "base64");
}

const dialogoAlta = (page: Page) => page.getByRole("dialog", { name: "Añadir sonido" });
const anadir = (page: Page) => panel(page).getByRole("button", { name: "Añadir", exact: true });
const quitar = (page: Page) => panel(page).getByRole("button", { name: "Quitar", exact: true });
const enviar = (dialogo: Locator) => dialogo.getByRole("button", { name: "Añadir", exact: true });
const elegir = (page: Page, archivo: Archivo) => dialogoAlta(page).getByLabel("Archivo de audio").setInputFiles(archivo);
const esAlta = (r: Request) => r.method() === "POST" && /\/api\/servers\/[^/]+\/sounds$/.test(r.url());

async function anadirDesdeElPanel(page: Page, archivo: Archivo): Promise<void> {
  await anadir(page).click();
  await elegir(page, archivo);
  await enviar(dialogoAlta(page)).click();
  await expect(dialogoAlta(page)).toHaveCount(0);
  await expect(anadir(page)).toBeFocused();
}

async function quitarDesdeElPanel(page: Page, nombre: string): Promise<void> {
  await quitar(page).click();
  await panel(page).getByRole("button", { name: `Quitar «${nombre}»` }).click();
  await page.getByRole("dialog", { name: "Quitar sonido" }).getByRole("button", { name: "Quitar" }).click();
  await expect(panel(page).getByRole("button", { name: `Quitar «${nombre}»` })).toHaveCount(0);
}

async function sonidosDe(request: APIRequestContext, usuario: Usuario, serverId: string) {
  const respuesta = await request.get(`/api/servers/${serverId}/sounds`, { headers: { Authorization: `Bearer ${usuario.token}` } });
  return ((await respuesta.json()) as { sounds: { id: string; name: string; emoji: string | null; durationMs: number }[] }).sounds;
}

test("un administrador añade un archivo de más de 5 s, los demás lo ven sin recargar y dura 5 s; después lo quita", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = await escenario(nuevaSesion, request, 2);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  await abrirSonidos(a!.page);
  await abrirSonidos(b!.page);
  await expect(panel(b!.page)).toContainText("Los añaden sus administradores.");
  await expect(anadir(b!.page)).toHaveCount(0);
  await expect(quitar(b!.page)).toHaveCount(0);

  const original: Archivo = { name: "grabacion-original-ficticia.wav", mimeType: "audio/wav", buffer: wavEstereo(7_000) };
  const enviados: Request[] = [];
  a!.page.on("request", (r) => void (r.postDataBuffer() && enviados.push(r)));
  const consola: string[] = [];
  a!.page.on("console", (m) => void consola.push(m.text()));

  await anadir(a!.page).click();
  await expect(dialogoAlta(a!.page).getByLabel("Archivo de audio")).toBeFocused();
  await expect(panel(a!.page)).toHaveCount(0);
  await elegir(a!.page, original);
  await expect(dialogoAlta(a!.page).getByLabel("Nombre")).toHaveValue("grabacion-original-ficticia");
  await expect(dialogoAlta(a!.page)).toContainText("Audio preparado: 7 s.");
  await dialogoAlta(a!.page).getByLabel("Nombre").fill("<b>Sirena</b>");
  await dialogoAlta(a!.page).getByRole("radio", { name: "Sirena" }).check();
  await enviar(dialogoAlta(a!.page)).click();
  await expect(anadir(a!.page)).toBeFocused();

  // El otro lo ve sin recargar, y el nombre es texto.
  await expect(sonido(b!.page, "<b>Sirena</b>")).toHaveText("🚨<b>Sirena</b>");
  expect(await sonidosDe(request, dueno, servidor.id)).toMatchObject([{ name: "<b>Sirena</b>", emoji: "🚨", durationMs: 5000 }]);

  // Sale un único cuerpo: el JSON con el WAV recortado. Ni el archivo ni su nombre.
  expect(enviados.filter(esAlta)).toHaveLength(1);
  const cuerpo = enviados.find(esAlta)!.postDataJSON() as Record<string, string>;
  expect(Object.keys(cuerpo).sort()).toEqual(["audio", "emoji", "name"]);
  const wav = Buffer.from(cuerpo.audio!, "base64");
  expect(wav.length).toBe(480_044);
  expect(wav.subarray(0, 44).equals(wavDeTono(5_000).subarray(0, 44))).toBe(true);
  expect(wav.readInt16LE(480_042)).toBe(0); // fundido final
  for (const r of enviados) {
    expect(r.postDataBuffer()!.includes(original.buffer.subarray(44, 4_044))).toBe(false);
    expect(r.postData()).not.toContain("grabacion-original");
  }
  expect(consola.join("\n")).not.toContain("grabacion-original");

  // Suena en los dos: estéreo a 44 100 Hz convertido sin cambiar el tono.
  await sonido(a!.page, "<b>Sirena</b>").click();
  await esperarTono(a!.page, 1);
  await esperarTono(b!.page, 1);

  // Cancelar la confirmación no borra y vuelve a la papelera; confirmar lo quita a todos.
  await quitar(a!.page).click();
  const papelera = panel(a!.page).getByRole("button", { name: "Quitar «<b>Sirena</b>»" });
  await papelera.click();
  await a!.page.keyboard.press("Escape");
  await expect(papelera).toBeFocused();
  expect(await sonidosDe(request, dueno, servidor.id)).toHaveLength(1);
  await papelera.press("Enter");
  await a!.page.getByRole("dialog", { name: "Quitar sonido" }).getByRole("button", { name: "Quitar" }).click();
  await expect(panel(a!.page)).toContainText("puedes añadir el primero");
  await expect(anadir(a!.page)).toBeVisible();
  await expect(panel(b!.page)).toContainText("Los añaden sus administradores.");
  expect(await sonidosDe(request, dueno, servidor.id)).toEqual([]);
});

test("formatos reales: comprimidos, largos y cortos se convierten; lo que no vale no sale del navegador", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  const altas: string[] = [];
  a!.page.on("request", (r) => void (esAlta(r) && altas.push(r.url())));

  const delRepositorio = (nombre: string): Archivo => ({
    name: nombre, mimeType: nombre.endsWith(".mp3") ? "audio/mpeg" : "audio/wav",
    buffer: readFileSync(fileURLToPath(new URL(`../public/sounds/${nombre}`, import.meta.url))),
  });
  await anadirDesdeElPanel(a!.page, delRepositorio("mute.mp3"));
  await anadirDesdeElPanel(a!.page, delRepositorio("entrada.wav"));
  await anadirDesdeElPanel(a!.page, { name: "largo.webm", mimeType: "audio/webm", buffer: await grabarOpus(a!.page, 6_500) });
  await anadirDesdeElPanel(a!.page, { name: "corto.wav", mimeType: "audio/wav", buffer: wavEstereo(300, 1000, 22_050) });

  const creados = await sonidosDe(request, dueno, servidor.id);
  console.log(`[formatos] ${JSON.stringify(creados.map((s) => [s.name, s.durationMs]))}`);
  expect(creados.map((s) => s.name)).toEqual(["mute", "entrada", "largo", "corto"]);
  const [mp3, , opus, corto] = creados;
  // Los cortos conservan su duración, sin relleno; el largo se queda en 5 s exactos.
  expect(mp3!.durationMs).toBeGreaterThan(0);
  expect(mp3!.durationMs).toBeLessThan(5000);
  expect(opus!.durationMs).toBe(5000);
  expect(corto!.durationMs).toBe(300);
  expect(altas).toHaveLength(4);

  await anadir(a!.page).click();
  for (const [archivo, motivo] of [
    [{ name: "texto.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("esto no es audio") }, "El navegador no puede leer este archivo como audio."],
    [{ name: "vacio.wav", mimeType: "audio/wav", buffer: Buffer.alloc(0) }, "El archivo está vacío."],
    [{ name: "enorme.wav", mimeType: "audio/wav", buffer: Buffer.alloc(10 * 1024 * 1024 + 1) }, "El archivo supera los 10 MB."],
  ] as const) {
    await elegir(a!.page, archivo);
    await expect(dialogoAlta(a!.page).getByRole("alert")).toHaveText(motivo);
    await expect(enviar(dialogoAlta(a!.page))).toBeDisabled();
  }
  expect(altas).toHaveLength(4);
});

test("la paleta entera la admite la API y con la cuota llena «Añadir» lo explica", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  expect(SOUND_EMOJIS).toHaveLength(24);
  // Las 24 altas van repartidas entre dos administradores: cada uno puede 10 por minuto.
  const otros = [dueno, await crearUsuario(request, (await crearInvitacion(request, dueno, servidor.id)).code, "adm")];
  await cambiarRol(request, dueno, servidor.id, otros[1]!.id, "Admin");
  otros.push(await crearUsuario(request, (await crearInvitacion(request, dueno, servidor.id)).code, "adm"));
  await cambiarRol(request, dueno, servidor.id, otros[2]!.id, "Admin");
  for (const [i, [emoji, nombre]] of SOUND_EMOJIS.entries()) await crearSonido(request, otros[i % 3]!, servidor.id, nombre, { emoji, ms: 20 });

  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  await expect(anadir(a!.page)).toBeDisabled();
  await expect(anadir(a!.page)).toHaveAccessibleDescription("El servidor ya tiene el máximo de 24 sonidos. Quita uno para añadir otro.");
  await anadir(a!.page).click({ force: true });
  await expect(dialogoAlta(a!.page)).toHaveCount(0);
  await quitarDesdeElPanel(a!.page, "Altavoz");
  await expect(anadir(a!.page)).toBeEnabled();
});

test("el diálogo: teclado, 360 px, doble envío, cierre a medias, pérdida del rol y fin de la llamada", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  const archivo: Archivo = { name: "uno.wav", mimeType: "audio/wav", buffer: wavEstereo(1_000) };
  const altas: string[] = [];
  a!.page.on("request", (r) => void (esAlta(r) && altas.push(r.url())));

  // Teclado: Enter abre, Escape vuelve a «Añadir», y la paleta se recorre con las flechas.
  await anadir(a!.page).press("Enter");
  await elegir(a!.page, archivo);
  await a!.page.keyboard.press("Escape");
  await expect(dialogoAlta(a!.page)).toHaveCount(0);
  await expect(anadir(a!.page)).toBeFocused();
  expect(altas).toEqual([]);
  await a!.page.keyboard.press("Enter");
  const radio = (nombre: string) => dialogoAlta(a!.page).getByRole("radio", { name: nombre });
  await radio("Altavoz").focus();
  await a!.page.keyboard.press("ArrowRight");
  await expect(radio("Megáfono")).toBeChecked();
  await expect(radio("Megáfono")).toBeFocused();

  // A 360 px el diálogo cabe entero y se llega al botón de enviar.
  await a!.page.setViewportSize({ width: 360, height: 640 });
  const caja = (await dialogoAlta(a!.page).boundingBox())!;
  expect(caja.x).toBeGreaterThanOrEqual(0);
  expect(caja.y).toBeGreaterThanOrEqual(0);
  expect(caja.x + caja.width).toBeLessThanOrEqual(360);
  expect(caja.y + caja.height).toBeLessThanOrEqual(640);
  await enviar(dialogoAlta(a!.page)).scrollIntoViewIfNeeded();
  await expect(enviar(dialogoAlta(a!.page))).toBeInViewport();
  await a!.page.setViewportSize({ width: 1280, height: 720 });

  // Doble clic con la subida retenida: un solo alta, y lo que se envió no se puede cambiar.
  let soltar!: () => void;
  const retenida = new Promise<void>((resolve) => (soltar = resolve));
  await a!.page.route("**/api/servers/*/sounds", async (route) => {
    if (route.request().method() === "POST") await retenida;
    await route.continue();
  });
  await elegir(a!.page, archivo);
  await enviar(dialogoAlta(a!.page)).dblclick();
  await expect(dialogoAlta(a!.page).getByRole("button", { name: "Subiendo…" })).toBeFocused();
  await expect(dialogoAlta(a!.page).getByLabel("Archivo de audio")).toBeDisabled();
  await expect(radio("Megáfono")).toBeDisabled();
  await expect(dialogoAlta(a!.page).getByRole("button", { name: "Cancelar" })).toHaveCount(0);
  await expect(dialogoAlta(a!.page).getByRole("button", { name: "Cerrar" })).toBeEnabled();
  soltar();
  await expect(dialogoAlta(a!.page)).toHaveCount(0);
  await expect(sonido(a!.page, "uno")).toBeVisible();
  expect(altas).toHaveLength(1);
  expect(await sonidosDe(request, dueno, servidor.id)).toHaveLength(1);
  await a!.page.unroute("**/api/servers/*/sounds");

  // Perder el rol con el diálogo abierto lo cierra y lo explica; recuperarlo devuelve los botones.
  await anadir(a!.page).click();
  await cambiarRol(request, dueno, servidor.id, a!.id, "Member");
  await expect(dialogoAlta(a!.page)).toHaveCount(0);
  await expect(panel(a!.page).getByRole("alert")).toHaveText("Ya no eres administrador de este servidor: no puedes añadir ni quitar sonidos.");
  await expect(anadir(a!.page)).toHaveCount(0);
  await expect(quitar(a!.page)).toHaveCount(0);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  await expect(anadir(a!.page)).toBeVisible();

  // Si la llamada termina con el diálogo abierto, no queda nada en pantalla.
  await anadir(a!.page).click();
  await borrarCanal(request, dueno, servidor.id, sala!.id);
  await expect(a!.page.getByRole("dialog")).toHaveCount(0);
  expect(altas).toHaveLength(1);
});

test("con la subida retenida se cierra el diálogo, se silencia y se vuelve a hablar, y el sonido aparece una sola vez", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1);
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  await entrar(a!, sala!.name);
  await abrirSonidos(a!.page);
  let soltar!: () => void;
  const retenida = new Promise<void>((resolve) => (soltar = resolve));
  let altas = 0;
  await a!.page.route("**/api/servers/*/sounds", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    altas++;
    await retenida;
    await route.continue();
  });

  await anadir(a!.page).click();
  await elegir(a!.page, { name: "retenido.wav", mimeType: "audio/wav", buffer: wavEstereo(500) });
  await enviar(dialogoAlta(a!.page)).click();
  await expect(dialogoAlta(a!.page)).toContainText("Puedes cerrar: la subida sigue.");
  await dialogoAlta(a!.page).getByRole("button", { name: "Cerrar" }).click();
  await expect(dialogoAlta(a!.page)).toHaveCount(0);
  await expect(anadir(a!.page)).toBeFocused();
  await expect(anadir(a!.page)).toBeDisabled();
  await expect(anadir(a!.page)).toHaveAccessibleDescription("Se está subiendo un sonido: espera a que termine para añadir otro.");

  // La barra de la llamada vuelve a estar a mano con la subida todavía en marcha.
  const silenciar = panelVoz(a!.page).getByRole("button", { name: "Silenciar" });
  await silenciar.click();
  await expect(silenciar).toHaveAttribute("aria-pressed", "true");
  await silenciar.click();
  await expect(silenciar).toHaveAttribute("aria-pressed", "false");
  await abrirSonidos(a!.page);
  await expect(anadir(a!.page)).toBeDisabled();
  await expect(sonido(a!.page, "retenido")).toHaveCount(0);

  soltar();
  await expect(sonido(a!.page, "retenido")).toHaveCount(1);
  await expect(anadir(a!.page)).toBeEnabled();
  expect(altas).toBe(1);
  expect((await sonidosDe(request, dueno, servidor.id)).map((s) => s.name)).toEqual(["retenido"]);
});

/** WAV mono a 48 000 Hz hecho de tramos seguidos de distinto tono: `[milisegundos, hercios]`. */
function wavPorTramos(...tramos: [number, number][]): Buffer {
  const partes = tramos.map(([ms, hz]) => wavDeTono(ms, hz).subarray(44));
  const datos = Buffer.concat(partes);
  const wav = Buffer.concat([wavDeTono(1).subarray(0, 44), datos]);
  wav.writeUInt32LE(36 + datos.length, 4);
  wav.writeUInt32LE(datos.length, 40);
  return wav;
}

/** Frecuencia del WAV por sus pasos por cero, sin contar los fundidos. */
function tonoDe(wav: Buffer, desde = 480, hasta = (wav.length - 44) / 2 - 480): number {
  let subidas = 0;
  for (let i = desde + 1; i < hasta; i++) if (wav.readInt16LE(44 + (i - 1) * 2) < 0 && wav.readInt16LE(44 + i * 2) >= 0) subidas++;
  return Math.round((subidas * 48_000) / (hasta - desde));
}

const deslizador = (page: Page, nombre: string) => dialogoAlta(page).getByRole("slider", { name: nombre, exact: true });
const resumen = (page: Page) => dialogoAlta(page).locator(".clip-summary");
const escuchar = (page: Page) => dialogoAlta(page).getByRole("button", { name: "Escuchar" });
const detener = (page: Page) => dialogoAlta(page).getByRole("button", { name: "Detener" });
const wavEnviado = (peticion: Request) => Buffer.from((peticion.postDataJSON() as { audio: string }).audio, "base64");

/** Dos en la llamada: `a`, administrador, con el panel abierto; `b`, miembro. */
async function altaEnLlamada(nuevaSesion: NuevaSesion, request: APIRequestContext): Promise<Escenario> {
  const datos = await escenario(nuevaSesion, request, 2);
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = datos;
  await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  await abrirSonidos(a!.page);
  return datos;
}

test("se elige con el teclado la parte de otro tono: eso es lo que se envía y lo que suena en los dos", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, miembros: [a, b] } = await altaEnLlamada(nuevaSesion, request);
  await anadir(a!.page).click();
  await elegir(a!.page, { name: "dos-tonos.wav", mimeType: "audio/wav", buffer: wavPorTramos([4_000, 1000], [3_000, 2000]) });
  await expect(resumen(a!.page)).toHaveText("De 0 s a 5 s · duración: 5 s");

  // «Inicio» a los 4 s con flechas: quedan 3 s hasta el final y «Duración» lo dice.
  await deslizador(a!.page, "Duración").press("End");
  await expect(deslizador(a!.page, "Duración")).toHaveAttribute("aria-valuetext", "5 segundos");
  for (let i = 0; i < 80; i++) await deslizador(a!.page, "Inicio").press("ArrowRight");
  await expect(deslizador(a!.page, "Inicio")).toHaveAttribute("aria-valuetext", "4 segundos");
  await expect(deslizador(a!.page, "Duración")).toHaveAttribute("aria-valuetext", "3 segundos");
  await expect(resumen(a!.page)).toHaveText("De 4 s a 7 s · duración: 3 s");

  const peticion = a!.page.waitForRequest(esAlta);
  await enviar(dialogoAlta(a!.page)).click();
  const wav = wavEnviado(await peticion);
  expect(wav.length).toBe(44 + 3 * 96_000);
  expect(wav.readInt16LE(44)).toBe(0); // fundido inicial
  expect(Math.abs(tonoDe(wav) - 2000)).toBeLessThan(5);
  await expect(anadir(a!.page)).toBeFocused();
  expect(await sonidosDe(request, dueno, servidor.id)).toMatchObject([{ name: "dos-tonos", durationMs: 3000 }]);

  await sonido(a!.page, "dos-tonos").click();
  await esperarTono(a!.page, 1, 0.5, 2000);
  await esperarTono(b!.page, 1, 0.5, 2000);
});

test("«Escuchar» suena solo en quien añade, sin peticiones, y «Detener», mover el tramo y cerrar lo cortan", async ({ nuevaSesion, request }) => {
  const { miembros: [a, b] } = await altaEnLlamada(nuevaSesion, request);
  await anadir(a!.page).click();
  await elegir(a!.page, { name: "largo.wav", mimeType: "audio/wav", buffer: wavPorTramos([7_000, 1000]) });
  await expect(escuchar(a!.page)).toBeVisible();
  const peticiones: string[] = [];
  a!.page.on("request", (r) => void (r.url().includes("/sounds") && peticiones.push(r.url())));
  const sonando = async () => (await medida(a!.page)).ahora;
  const callado = () => expect.poll(sonando, { timeout: 1_000, intervals: [50] }).toBeLessThan(0.01);

  await escuchar(a!.page).click();
  await expect(detener(a!.page)).toBeFocused();
  await esperarTono(a!.page, 1);
  await detener(a!.page).click();
  await callado();
  await expect(escuchar(a!.page)).toBeFocused();

  await escuchar(a!.page).click();
  await expect.poll(sonando).toBeGreaterThan(0.3);
  await deslizador(a!.page, "Inicio").press("ArrowRight");
  await callado();
  await expect(escuchar(a!.page)).toBeVisible();

  // Sin tocar nada, termina solo al acabar el tramo (0,1 s) y el botón vuelve a «Escuchar» con el foco.
  await deslizador(a!.page, "Duración").press("Home");
  await escuchar(a!.page).click();
  await expect(escuchar(a!.page)).toBeFocused();
  await callado();

  await deslizador(a!.page, "Duración").press("End");
  await escuchar(a!.page).click();
  await expect.poll(sonando).toBeGreaterThan(0.3);
  await a!.page.keyboard.press("Escape");
  await expect(dialogoAlta(a!.page)).toHaveCount(0);
  await callado();

  expect(peticiones).toEqual([]);
  expect(await medida(b!.page)).toMatchObject({ arranques: 0, pico: 0 });

  // La escucha usa el contexto de la llamada: al salir se cierra y no queda otro.
  await panelVoz(a!.page).getByRole("button", { name: "Desconectar" }).click();
  await expect.poll(async () => (await medida(a!.page)).contextos).toEqual(["closed"]);
});

/** WAV mono a 8 000 Hz de 4 minutos (3,8 MB): un tono de 1000 Hz salvo entre `desde` y `desde` + 5 s, a 2000 Hz. */
function wavDeCuatroMinutos(desde: number): Buffer {
  const frecuencia = 8_000;
  const muestras = 240 * frecuencia;
  const wav = Buffer.concat([wavDeTono(1).subarray(0, 44), Buffer.alloc(muestras * 2)]);
  wav.writeUInt32LE(36 + muestras * 2, 4);
  wav.writeUInt32LE(frecuencia, 24);
  wav.writeUInt32LE(frecuencia * 2, 28);
  wav.writeUInt32LE(muestras * 2, 40);
  for (let i = 0; i < muestras; i++) {
    const hz = i >= desde * frecuencia && i < (desde + 5) * frecuencia ? 2000 : 1000;
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / frecuencia) * AMPLITUD * 32_767), 44 + i * 2);
  }
  return wav;
}

const formaDeOnda = (page: Page) => dialogoAlta(page).locator(".clip-wave");
const agarre = (page: Page) => dialogoAlta(page).locator(".clip-grab");
const empujar = (page: Page, accion: string) => dialogoAlta(page).getByRole("button", { name: `Inicio: ${accion}` });

test("en un archivo de 4 minutos, un toque y los botones llevan «Inicio» al punto exacto, sin teclado", async ({ nuevaSesion, request }) => {
  const { miembros: [a] } = await altaEnLlamada(nuevaSesion, request);
  await anadir(a!.page).click();
  // El tono cambia a los 2 min 10,35 s: el paso 2607.
  await elegir(a!.page, { name: "cuatro-minutos.wav", mimeType: "audio/wav", buffer: wavDeCuatroMinutos(130.35) });
  await expect(dialogoAlta(a!.page)).toContainText("Audio preparado: 4 min 0 s.");

  const ancho = (await formaDeOnda(a!.page).boundingBox())!.width;
  await formaDeOnda(a!.page).click({ position: { x: (132.85 / 240) * ancho, y: 30 } });
  const tras = Number(await deslizador(a!.page, "Inicio").inputValue());
  // El toque deja el tramo cerca: a lo sumo, a un píxel.
  expect(Math.abs(tras - 2607)).toBeLessThanOrEqual(Math.ceil(4_800 / ancho) + 1);
  const falta = 2607 - tras;
  const sentido = falta > 0 ? "avanzar" : "retroceder";
  for (let i = 0; i < Math.floor(Math.abs(falta) / 20); i++) await empujar(a!.page, `${sentido} 1 segundo`).click();
  for (let i = 0; i < Math.abs(falta) % 20; i++) await empujar(a!.page, `${sentido} 0,05 segundos`).click();
  await expect(resumen(a!.page)).toHaveText("De 2 min 10,35 s a 2 min 15,35 s · duración: 5 s");

  const peticion = a!.page.waitForRequest(esAlta);
  await enviar(dialogoAlta(a!.page)).click();
  const wav = wavEnviado(await peticion);
  expect(wav.length).toBe(44 + 5 * 96_000);
  // Solo el tono elegido, también en los dos extremos.
  for (const [desde, hasta] of [[480, 4_800], [480, 239_520], [235_200, 239_520]] as const) {
    expect(Math.abs(tonoDe(wav, desde, hasta) - 2000)).toBeLessThan(15);
  }
});

test("con un archivo de 40,52 s, un toque al final de la onda da un tramo que acaba en el final exacto", async ({ nuevaSesion, request }) => {
  const { miembros: [a] } = await altaEnLlamada(nuevaSesion, request);
  await anadir(a!.page).click();
  await elegir(a!.page, { name: "final.wav", mimeType: "audio/wav", buffer: wavPorTramos([35_000, 1000], [5_520, 2000]) });
  await expect(dialogoAlta(a!.page)).toContainText("Audio preparado: 40,5 s.");
  const caja = (await formaDeOnda(a!.page).boundingBox())!;
  await formaDeOnda(a!.page).click({ position: { x: caja.width - 1, y: 30 } });
  // El último paso es parcial: 40,52 s es el final exacto y el tramo dura 4,97 s.
  await expect(resumen(a!.page)).toHaveText("De 35,55 s a 40,52 s · duración: 4,97 s");
  const peticion = a!.page.waitForRequest(esAlta);
  await enviar(dialogoAlta(a!.page)).click();
  const wav = wavEnviado(await peticion);
  expect(wav.length).toBe(44 + (40_520 - 35_550) * 96);
  expect(Math.abs(tonoDe(wav) - 2000)).toBeLessThan(5);
  await expect(sonido(a!.page, "final")).toBeVisible();
});

test.describe("con pantalla táctil", () => {
  test.use({ hasTouch: true });

  test("a 360 px el selector cabe, el tramo se arrastra con el dedo y el diálogo se desplaza empezando en la forma de onda", async ({ nuevaSesion, request }) => {
    const { dueno, servidor, canales: [sala], miembros: [a] } = await escenario(nuevaSesion, request, 1);
    await cambiarRol(request, dueno, servidor.id, a!.id, "Admin");
    await entrar(a!, sala!.name);
    await a!.page.setViewportSize({ width: 360, height: 640 });
    await abrirSonidos(a!.page);
    await anadir(a!.page).click();
    await elegir(a!.page, { name: "tactil.wav", mimeType: "audio/wav", buffer: wavDeCuatroMinutos(130) });

    const formulario = dialogoAlta(a!.page).locator("form");
    await expect(deslizador(a!.page, "Duración")).toBeAttached();
    expect(await formulario.evaluate((f) => f.scrollWidth - f.clientWidth)).toBeLessThanOrEqual(0);
    for (const control of [
      deslizador(a!.page, "Inicio"), deslizador(a!.page, "Duración"),
      ...["retroceder 1 segundo", "retroceder 0,05 segundos", "avanzar 0,05 segundos", "avanzar 1 segundo"].map((n) => empujar(a!.page, n)),
    ]) {
      const caja = (await control.boundingBox())!;
      expect(caja.height).toBeGreaterThanOrEqual(44);
      expect(caja.x + caja.width).toBeLessThanOrEqual(360);
    }

    const forma = dialogoAlta(a!.page).locator(".clip-wave");
    const tramo = agarre(a!.page);
    await forma.scrollIntoViewIfNeeded();
    const ancho = (await forma.boundingBox())!.width;
    // 5 s de 4 minutos son unos pocos píxeles: se agarra en 44, metidos hacia dentro junto al borde.
    const franja = (await tramo.boundingBox())!;
    expect(franja.width).toBeCloseTo(44, 0);
    expect(franja.x).toBeCloseTo((await forma.boundingBox())!.x, 0);
    expect((await dialogoAlta(a!.page).locator(".clip-window").boundingBox())!.width).toBeGreaterThanOrEqual(4);
    const cdp = await a!.context.newCDPSession(a!.page);
    const dedo = (type: "touchStart" | "touchMove" | "touchEnd", x = 0, y = 0) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });

    // Arrastrar en horizontal mueve el tramo entero.
    let caja = (await tramo.boundingBox())!;
    const desde = { x: caja.x + caja.width / 2, y: caja.y + caja.height / 2 };
    await dedo("touchStart", desde.x, desde.y);
    for (let i = 1; i <= 8; i++) await dedo("touchMove", desde.x + (ancho / 3) * (i / 8), desde.y);
    await dedo("touchEnd");
    await expect(resumen(a!.page)).toHaveText(/duración: 5 s$/);
    await expect.poll(async () => Number(await deslizador(a!.page, "Inicio").inputValue())).toBeGreaterThanOrEqual(1_400);
    const trasArrastrar = await resumen(a!.page).textContent();

    // Un toque fuera lo lleva allí.
    const onda = (await forma.boundingBox())!;
    // Chromium no genera el `click` del primer toque tras un arrastre inyectado por CDP (también en una página vacía):
    // se gasta en un texto sin acciones.
    await dialogoAlta(a!.page).locator(".clip-summary").tap();
    await a!.page.touchscreen.tap(onda.x + onda.width - 2, onda.y + onda.height / 2);
    await expect(resumen(a!.page)).toHaveText(/a 4 min 0 s · duración: 5 s$/);
    expect(await resumen(a!.page).textContent()).not.toBe(trasArrastrar);
    const trasTocar = await resumen(a!.page).textContent();

    // Desplazar el diálogo empezando sobre la forma de onda (dentro y fuera del tramo) no mueve el tramo.
    const posicion = () => formulario.evaluate((f) => f.scrollTop);
    for (const sobre of [tramo, forma]) {
      await formulario.evaluate((f) => (f.scrollTop = 0));
      await forma.scrollIntoViewIfNeeded();
      const antes = await posicion();
      caja = (await sobre.boundingBox())!;
      const x = sobre === tramo ? caja.x + caja.width / 2 : caja.x + 20;
      const y = caja.y + caja.height / 2;
      await dedo("touchStart", x, y);
      for (let i = 1; i <= 10; i++) await dedo("touchMove", x, y - i * 12);
      await dedo("touchEnd");
      await expect.poll(posicion).toBeGreaterThan(antes + 40);
      expect(await resumen(a!.page).textContent()).toBe(trasTocar);
    }

    await enviar(dialogoAlta(a!.page)).scrollIntoViewIfNeeded();
    await expect(enviar(dialogoAlta(a!.page))).toBeInViewport();
    await expect(dialogoAlta(a!.page).getByRole("button", { name: "Cancelar" })).toBeInViewport();
  });
});

const borde = (page: Page, nombre: string) => sonido(page, nombre).locator(".soundboard-progress");

/** La animación del borde: cuánto dura, por dónde va (0 a 1) y cuánto lleva rellenado. */
const animacionDe = (elemento: Locator) =>
  elemento.evaluate((e) => {
    const [animacion] = e.getAnimations();
    return {
      duracion: Number(animacion?.effect?.getTiming().duration ?? 0),
      progreso: animacion?.effect?.getComputedTiming().progress ?? null,
      angulo: parseFloat(getComputedStyle(e).getPropertyValue("--sound-progress")),
    };
  });

test("el borde del botón se rellena mientras suena, en los dos y lo que dura el audio", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = await escenario(nuevaSesion, request, 2);
  await crearSonido(request, dueno, servidor.id, "Largo", { ms: 5000 });
  await crearSonido(request, dueno, servidor.id, "Corto", { ms: 600 });
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  await abrirSonidos(a!.page);

  await sonido(a!.page, "Largo").click();
  await expect(borde(a!.page, "Largo")).toHaveCount(1);
  await expect(panel(a!.page).locator(".soundboard-progress")).toHaveCount(1);
  expect((await animacionDe(borde(a!.page, "Largo"))).duracion).toBeCloseTo(5000, 0);
  // Sin la máscara, el degradado pintaría el botón entero en vez de su borde.
  await expect(borde(a!.page, "Largo")).toHaveCSS("mask-composite", /exclude/);
  // Avanza, y el ángulo acompaña al tiempo.
  await expect.poll(async () => (await animacionDe(borde(a!.page, "Largo"))).progreso).toBeGreaterThan(0.3);
  const { progreso, angulo } = await animacionDe(borde(a!.page, "Largo"));
  expect(Math.abs(angulo - progreso! * 360)).toBeLessThan(30);

  // Quien abre el panel a mitad lo ve por donde va.
  await abrirSonidos(b!.page);
  await expect(borde(b!.page, "Largo")).toHaveCount(1);
  expect((await animacionDe(borde(b!.page, "Largo"))).progreso).toBeGreaterThan(0.3);

  // Repetirlo lo empieza de nuevo en los dos.
  await sonido(a!.page, "Largo").click();
  await expect.poll(async () => (await animacionDe(borde(a!.page, "Largo"))).progreso).toBeLessThan(0.25);
  await expect.poll(async () => (await animacionDe(borde(b!.page, "Largo"))).progreso).toBeLessThan(0.25);

  // Apagar los sonidos lo quita solo a quien los apaga.
  await panel(b!.page).getByRole("switch", { name: "Oír los sonidos" }).uncheck();
  await expect(panel(b!.page).locator(".soundboard-progress")).toHaveCount(0);
  await expect(borde(a!.page, "Largo")).toHaveCount(1);

  // Uno corto lo pierde solo al terminar.
  await sonido(a!.page, "Corto").click();
  await expect(borde(a!.page, "Corto")).toHaveCount(1);
  await expect(borde(a!.page, "Corto")).toHaveCount(0, { timeout: 3_000 });
  await expect(panel(a!.page).locator(".soundboard-progress")).toHaveCount(0, { timeout: 8_000 });

  // Con movimiento reducido: completo y sin animación mientras suena.
  await a!.page.emulateMedia({ reducedMotion: "reduce" });
  await sonido(a!.page, "Largo").click();
  await expect(borde(a!.page, "Largo")).toHaveCount(1);
  expect(await animacionDe(borde(a!.page, "Largo"))).toEqual({ duracion: 0, progreso: null, angulo: 360 });
});

test("quien pulsa se ve como al hablar en la sala, también silenciado, mientras suena en el equipo de quien mira", async ({ nuevaSesion, request }) => {
  const { dueno, servidor, canales: [sala], miembros: [a, b] } = await escenario(nuevaSesion, request, 2);
  await crearSonido(request, dueno, servidor.id, "Largo", { ms: 5000 });
  await entrar(a!, sala!.name);
  await entrar(b!, sala!.name);
  // Los dos silenciados: el micrófono falso pita y marcaría las filas por su cuenta.
  const silenciar = (page: Page) => panelVoz(page).getByRole("button", { name: "Silenciar" });
  for (const sesion of [a!, b!]) {
    await silenciar(sesion.page).click();
    await expect(silenciar(sesion.page)).toHaveAttribute("aria-pressed", "true");
  }
  const fila = (vista: Sesion, de: Sesion) => participantes(vista.page, sala!.name).filter({ hasText: de.cuenta.displayName });
  const sonando = async (vista: Sesion, de: Sesion) => {
    await expect(fila(vista, de)).toHaveAttribute("data-sounding", "true");
    await expect(fila(vista, de).locator(".avatar")).toHaveClass(/speaking/);
    await expect(fila(vista, de).locator(".speaking-bars")).toHaveCount(1);
    await expect(fila(vista, de)).toContainText("Reproduciendo un sonido");
    await expect(fila(vista, de).getByRole("img", { name: "Silenciado" })).toBeVisible();
    await expect(fila(vista, de)).toHaveAttribute("data-speaking", "false");
  };
  const callada = async (vista: Sesion, de: Sesion, timeout?: number) => {
    await expect(fila(vista, de)).not.toHaveAttribute("data-sounding", "true", { timeout });
    await expect(fila(vista, de).locator(".speaking-bars")).toHaveCount(0);
  };

  await abrirSonidos(a!.page);
  await sonido(a!.page, "Largo").click();
  for (const vista of [a!, b!]) {
    await sonando(vista, a!);
    await callada(vista, b!);
  }
  await expect(silenciar(a!.page)).toHaveAttribute("aria-pressed", "true");
  // Desaparece al terminar.
  for (const vista of [a!, b!]) await callada(vista, a!, 8_000);

  // Si los dos pulsan el mismo sonido, se ven los dos.
  await abrirSonidos(b!.page);
  await sonido(a!.page, "Largo").click();
  await sonido(b!.page, "Largo").click();
  for (const vista of [a!, b!]) {
    await sonando(vista, a!);
    await sonando(vista, b!);
  }

  // Quien apaga los sonidos deja de verlo; el otro, no.
  await panel(b!.page).getByRole("switch", { name: "Oír los sonidos" }).uncheck();
  await callada(b!, a!, 1_000);
  await callada(b!, b!, 1_000);
  await sonando(a!, a!);
  await sonando(a!, b!);
});

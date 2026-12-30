import {
  cambiarSilencioDeServidor, crearCanalDeVoz, crearInvitacion, crearServidor, crearSonido, crearUsuario, expect, secretoAleatorio, sufijo, test,
  type ServidorCreado, type Sesion, type Usuario,
} from "./support";
import type { APIRequestContext, Page } from "@playwright/test";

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
async function esperarTono(page: Page, vez: number, volumen = 0.5): Promise<void> {
  await expect.poll(async () => (await medida(page)).arranques).toBe(vez);
  await expect.poll(async () => (await medida(page)).pico).toBeGreaterThan(AMPLITUD * volumen * 0.9);
  const { pico, hz } = await medida(page);
  expect(pico).toBeLessThan(AMPLITUD * volumen * 1.1);
  expect(Math.abs(hz - 1000)).toBeLessThan(50);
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

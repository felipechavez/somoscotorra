import { afterEach, describe, expect, it, vi } from "vitest";
import { DEVICE_TIMEOUT_MS, DOWNLOAD_TIMEOUT_MS, LATE_MS, MAX_PLAYING, SoundPlayer, type PlayerDeps } from "./player";

class FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  connected: unknown = null;
  started = 0;
  stopped = 0;
  disconnected = 0;
  connect(node: unknown) { this.connected = node; }
  disconnect() { this.disconnected++; }
  start() { this.started++; }
  stop() { this.stopped++; }
}

class FakeGain {
  gain = { value: 1 };
  connected: unknown = null;
  disconnected = 0;
  connect(node: unknown) { this.connected = node; }
  disconnect() { this.disconnected++; }
}

class FakeContext {
  state: AudioContextState = "running";
  destination = {};
  sources: FakeSource[] = [];
  gains: FakeGain[] = [];
  closed = 0;
  resumes = 0;
  decodeFails = false;
  /** Sin gesto del usuario, `resume` de Chromium no se resuelve. */
  blocked = false;
  createGain() { const gain = new FakeGain(); this.gains.push(gain); return gain; }
  createBufferSource() { const source = new FakeSource(); this.sources.push(source); return source; }
  decodeAudioData(bytes: ArrayBuffer) {
    return this.decodeFails ? Promise.reject(new Error("no decodifica")) : Promise.resolve({ length: bytes.byteLength });
  }
  resume() {
    this.resumes++;
    if (this.blocked) return new Promise<void>(() => undefined);
    this.state = "running";
    return Promise.resolve();
  }
  close() { this.closed++; this.state = "closed"; return Promise.resolve(); }
  get playing() { return this.sources.filter((s) => s.started > 0 && s.stopped === 0); }
}

const URL_OK = "https://s3.example.com/sonido?firma=ficticia";

function setup(overrides: Partial<PlayerDeps> = {}) {
  const contexts: FakeContext[] = [];
  const clock = { now: 0 };
  const audioUrl = vi.fn(async () => URL_OK);
  const fetch = vi.fn(async () => new Response(new Uint8Array(8)));
  const deps: PlayerDeps = {
    audioUrl,
    fetch,
    createContext: () => {
      const context = new FakeContext();
      contexts.push(context);
      return context as unknown as AudioContext;
    },
    now: () => clock.now,
    ...overrides,
  };
  return { player: new SoundPlayer(deps), contexts, clock, audioUrl, fetch, context: () => contexts[0]! };
}

/** Un `fetch` que no responde hasta que la prueba quiera y que rechaza al abortarlo. */
function deferredFetch() {
  const pending: { resolve: () => void; signal: AbortSignal }[] = [];
  const fetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((resolve, reject) => {
    const signal = init.signal!;
    signal.addEventListener("abort", () => reject(new Error("abortada")));
    pending.push({ resolve: () => resolve(new Response(new Uint8Array(8))), signal });
  }));
  return { fetch, pending };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe("SoundPlayer: descarga y memoria", () => {
  it("no crea contexto de audio hasta el primer sonido y descarga sin credenciales", async () => {
    const t = setup();
    expect(t.contexts).toHaveLength(0);
    await t.player.play("s1", "a");
    expect(t.contexts).toHaveLength(1);
    expect(t.fetch).toHaveBeenCalledWith(URL_OK, expect.objectContaining({ credentials: "omit" }));
    expect(t.context().playing).toHaveLength(1);
    expect(t.context().sources[0]!.connected).toBe(t.context().gains[0]);
    expect(t.context().gains[0]!.connected).toBe(t.context().destination);
  });

  it("un sonido ya descargado no se vuelve a pedir", async () => {
    const t = setup();
    await t.player.play("s1", "a");
    await t.player.play("s1", "a");
    expect(t.audioUrl).toHaveBeenCalledTimes(1);
    expect(t.fetch).toHaveBeenCalledTimes(1);
    expect(t.context().playing).toHaveLength(2);
  });

  it("dos pulsaciones seguidas de un sonido sin descargar lo descargan una vez y suena dos", async () => {
    const t = setup();
    await Promise.all([t.player.play("s1", "a"), t.player.play("s1", "a")]);
    expect(t.fetch).toHaveBeenCalledTimes(1);
    expect(t.context().playing).toHaveLength(2);
  });

  it("si tarda más de 3 s en estar listo no suena esa vez, pero queda guardado", async () => {
    const { fetch, pending } = deferredFetch();
    const t = setup({ fetch });
    const first = t.player.play("s1", "a");
    await flush();
    t.clock.now = LATE_MS + 1;
    pending[0]!.resolve();
    await first;
    expect(t.context().sources).toHaveLength(0);
    await t.player.play("s1", "a");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(t.context().playing).toHaveLength(1);
  });

  it("justo a los 3 s todavía suena", async () => {
    const { fetch, pending } = deferredFetch();
    const t = setup({ fetch });
    const first = t.player.play("s1", "a");
    await flush();
    t.clock.now = LATE_MS;
    pending[0]!.resolve();
    await first;
    expect(t.context().playing).toHaveLength(1);
  });

  it("la descarga tiene un tope de tiempo y no deja temporizadores", async () => {
    vi.useFakeTimers();
    const { fetch, pending } = deferredFetch();
    const t = setup({ fetch });
    const first = t.player.play("s1", "a");
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TIMEOUT_MS);
    await first;
    expect(pending[0]!.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("SoundPlayer: cortes, volumen y límite", () => {
  it("el quinto sonido corta el más antiguo", async () => {
    const t = setup();
    for (let i = 0; i <= MAX_PLAYING; i++) await t.player.play("s1", "a");
    const { sources } = t.context();
    expect(sources).toHaveLength(MAX_PLAYING + 1);
    expect(t.context().playing).toEqual(sources.slice(1));
    expect(sources[0]!.disconnected).toBe(1);
  });

  it("uno que termina deja sitio y se desconecta", async () => {
    const t = setup();
    for (let i = 0; i < MAX_PLAYING; i++) await t.player.play("s1", "a");
    t.context().sources[2]!.onended!();
    await t.player.play("s1", "a");
    expect(t.context().sources[0]!.stopped).toBe(0);
    expect(t.context().sources[2]!.disconnected).toBe(1);
  });

  it("el volumen se aplica a la ganancia común, también con algo sonando", async () => {
    const t = setup();
    t.player.setVolume(20);
    await t.player.play("s1", "a");
    expect(t.context().gains[0]!.gain.value).toBeCloseTo(0.2);
    t.player.setVolume(80);
    expect(t.context().gains[0]!.gain.value).toBeCloseTo(0.8);
    t.player.setVolume(500);
    expect(t.context().gains[0]!.gain.value).toBe(1);
  });

  it("cortar detiene lo que suena y abandona lo que se descarga, sin reanudarlo después", async () => {
    const { fetch, pending } = deferredFetch();
    const t = setup({ fetch });
    const ready = t.player.play("s1", "a");
    await flush();
    pending[0]!.resolve();
    await ready;
    const loading = t.player.play("s1", "b");
    await flush();
    t.player.stop();
    expect(t.context().playing).toHaveLength(0);
    expect(pending[1]!.signal.aborted).toBe(true);
    await loading;
    expect(t.context().sources).toHaveLength(1);
    // Lo ya descargado se conserva; lo abortado se vuelve a pedir.
    await t.player.play("s1", "a");
    expect(fetch).toHaveBeenCalledTimes(2);
    const again = t.player.play("s1", "b");
    await flush();
    expect(fetch).toHaveBeenCalledTimes(3);
    pending[2]!.resolve();
    await again;
    expect(t.context().playing).toHaveLength(2);
  });

  it("cortar mientras se pide la URL impide la descarga", async () => {
    let answer!: (url: string) => void;
    const t = setup({ audioUrl: () => new Promise<string>((resolve) => (answer = resolve)) });
    const first = t.player.play("s1", "a");
    await flush();
    t.player.stop();
    answer(URL_OK);
    await first;
    expect(t.fetch).not.toHaveBeenCalled();
    expect(t.context().sources).toHaveLength(0);
  });

  it("si al estar listo ya no se permite, no suena", async () => {
    const t = setup();
    let allowed = true;
    const first = t.player.play("s1", "a", () => allowed);
    allowed = false;
    await first;
    expect(t.context().sources).toHaveLength(0);
  });

  it("cerrar corta todo, cierra el contexto una vez y no deja que vuelva a sonar", async () => {
    const t = setup();
    await t.player.play("s1", "a");
    t.player.close();
    t.player.close();
    expect(t.context().playing).toHaveLength(0);
    expect(t.context().closed).toBe(1);
    expect(t.context().gains[0]!.disconnected).toBe(1);
    await t.player.play("s1", "a");
    t.player.resume();
    expect(t.contexts).toHaveLength(1);
    expect(t.audioUrl).toHaveBeenCalledTimes(1);
  });
});

describe("SoundPlayer: fallos que no se propagan", () => {
  it.each(["javascript:alert(1)", "data:audio/wav;base64,AAAA", "/relativa", ""])("con la URL «%s» no descarga", async (url) => {
    const t = setup({ audioUrl: async () => url });
    await expect(t.player.play("s1", "a")).resolves.toBeUndefined();
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["la API falla", { audioUrl: () => Promise.reject(new Error("404")) }],
    ["la red falla", { fetch: () => Promise.reject(new TypeError("red")) }],
    ["S3 responde 403", { fetch: async () => new Response("", { status: 403 }) }],
  ] as [string, Partial<PlayerDeps>][])("si %s no suena ni lanza, y la siguiente vez se reintenta", async (_name, overrides) => {
    const t = setup(overrides);
    await expect(t.player.play("s1", "a")).resolves.toBeUndefined();
    await expect(t.player.play("s1", "a")).resolves.toBeUndefined();
    expect(t.context().sources).toHaveLength(0);
  });

  it("si no se puede decodificar no suena ni lanza", async () => {
    const t = setup();
    await t.player.play("s1", "a");
    t.context().decodeFails = true;
    await expect(t.player.play("s1", "b")).resolves.toBeUndefined();
    expect(t.context().sources).toHaveLength(1);
  });

  it("sin Web Audio no hace nada", async () => {
    const t = setup({ createContext: () => null });
    await expect(t.player.play("s1", "a")).resolves.toBeUndefined();
    expect(t.audioUrl).not.toHaveBeenCalled();
    t.player.resume();
    t.player.close();
  });

  it("si crear el contexto lanza, no se propaga", async () => {
    const t = setup({ createContext: () => { throw new Error("demasiados contextos"); } });
    await expect(t.player.play("s1", "a")).resolves.toBeUndefined();
  });

  it("con el audio suspendido y sin gesto no encola nada; tras reanudar con un gesto, suena", async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    context.state = "suspended";
    context.blocked = true;
    const t = setup({ createContext: () => context as unknown as AudioContext });
    const first = t.player.play("s1", "a");
    await vi.advanceTimersByTimeAsync(DEVICE_TIMEOUT_MS);
    await first;
    expect(context.resumes).toBe(1);
    expect(context.sources).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    context.blocked = false;
    t.player.resume();
    await t.player.play("s1", "a");
    expect(context.playing).toHaveLength(1);
  });
});

describe("SoundPlayer: altavoz", () => {
  function withSink() {
    const context = new FakeContext() as FakeContext & { setSinkId: ReturnType<typeof vi.fn> };
    context.setSinkId = vi.fn(async () => undefined);
    return context;
  }

  it("usa el altavoz elegido antes de empezar y vuelve al del sistema", async () => {
    const context = withSink();
    const t = setup({ createContext: () => context as unknown as AudioContext });
    t.player.setOutput("altavoz-ficticio");
    await t.player.play("s1", "a");
    expect(context.setSinkId.mock.calls).toEqual([["altavoz-ficticio"]]);
    t.player.setOutput("default");
    expect(context.setSinkId).toHaveBeenLastCalledWith("");
  });

  it("sin altavoz elegido no llama a setSinkId", async () => {
    const context = withSink();
    const t = setup({ createContext: () => context as unknown as AudioContext });
    t.player.setOutput("");
    await t.player.play("s1", "a");
    expect(context.setSinkId).not.toHaveBeenCalled();
  });

  it("si setSinkId falla suena igualmente", async () => {
    const context = withSink();
    context.setSinkId.mockRejectedValue(new Error("no existe"));
    const t = setup({ createContext: () => context as unknown as AudioContext });
    t.player.setOutput("altavoz-ficticio");
    await t.player.play("s1", "a");
    expect(context.playing).toHaveLength(1);
  });

  it("sin setSinkId suena por el del sistema, sin error", async () => {
    const t = setup();
    t.player.setOutput("altavoz-ficticio");
    await t.player.play("s1", "a");
    expect(t.context().playing).toHaveLength(1);
  });
});

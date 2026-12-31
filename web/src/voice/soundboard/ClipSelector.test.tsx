import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialClip, totalSteps, type Clip } from "./clip";
import { ClipSelector, LISTEN_DEAFENED_TEXT, LISTEN_FAILED_TEXT, LISTEN_MUTED_TEXT } from "./ClipSelector";
import { cutSound, type OpenedSound } from "./prepareSound";
import { soundboardSettings } from "./settings";

const sound = (seconds: number): OpenedSound => {
  const length = Math.round(seconds * 48_000);
  return { samples: new Float32Array(length).fill(0.5), length };
};

let finish: (played: boolean) => void;
const onPreview = vi.fn<(samples: Float32Array<ArrayBuffer>) => Promise<boolean>>();
const onStopPreview = vi.fn();
const changes: Clip[] = [];
const context = { clearRect: vi.fn(), fillRect: vi.fn(), fillStyle: "" };

beforeEach(() => {
  onPreview.mockReset().mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
  onStopPreview.mockReset();
  changes.length = 0;
  context.fillRect.mockClear();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
  // 300 px de ancho: con 15 s de audio, un paso por píxel.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 100, width: 300 } as DOMRect);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  soundboardSettings.setVolume(50);
  localStorage.clear();
});

function Probe({ audio, busy, deafened }: { audio: OpenedSound; busy: boolean; deafened: boolean }) {
  const [clip, setClip] = useState(() => initialClip(totalSteps(audio.samples.length)));
  return (
    <ClipSelector
      sound={audio}
      clip={clip}
      onChange={(next) => {
        changes.push(next);
        setClip(next);
      }}
      busy={busy}
      deafened={deafened}
      onPreview={onPreview}
      onStopPreview={onStopPreview}
    />
  );
}

function view(seconds = 10, { busy = false, deafened = false } = {}) {
  const audio = sound(seconds);
  const element = (props: { busy: boolean; deafened: boolean }) => (
    <StrictMode>
      <Probe audio={audio} {...props} />
    </StrictMode>
  );
  const rendered = render(element({ busy, deafened }));
  onStopPreview.mockClear();
  return {
    ...rendered,
    audio,
    set: (changed: { busy?: boolean; deafened?: boolean }) => rendered.rerender(element({ busy, deafened, ...changed })),
  };
}

const slider = (name: string) => screen.getByRole("slider", { name }) as HTMLInputElement;
const move = (name: string, value: number) => fireEvent.change(slider(name), { target: { value: String(value) } });
const listenButton = () => screen.getByRole("button", { name: /^(Escuchar|Detener)$/ }) as HTMLButtonElement;
const listen = () => act(async () => void fireEvent.click(listenButton()));
const tramo = () => document.querySelector<HTMLElement>(".clip-grab")!;
const wave = () => document.querySelector<HTMLElement>(".clip-wave")!;
const summary = () => document.querySelector(".clip-summary")!.textContent;
const nudge = (name: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Inicio: ${name} \\(`) }));
const touch = (type: "pointerDown" | "pointerMove" | "pointerUp", clientX: number) =>
  fireEvent[type](tramo(), { pointerId: 1, clientX, button: 0, pointerType: "touch" });
const tap = (clientX: number) => fireEvent.click(wave(), { clientX });
const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", clientX: number) =>
  fireEvent[type](tramo(), { pointerId: 1, clientX, button: 0 });

describe("selector de tramo: controles", () => {
  it("«Inicio» y «Duración» tienen nombre y dicen su valor en segundos; la forma de onda no se lee", () => {
    view(10);
    expect(listenButton().getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByRole("group", { name: "Tramo que se añade" })).toBeTruthy();
    expect(slider("Inicio").getAttribute("aria-valuetext")).toBe("0 segundos");
    expect(slider("Duración").getAttribute("aria-valuetext")).toBe("5 segundos");
    expect([slider("Inicio").min, slider("Inicio").max, slider("Duración").min, slider("Duración").max]).toEqual(["0", "198", "2", "100"]);
    expect(screen.getAllByRole("slider")).toHaveLength(2);
    expect(wave().getAttribute("aria-hidden")).toBe("true");
    expect(summary()).toBe("De 0 s a 5 s · duración: 5 s");
  });

  it("«Inicio» recorre el archivo entero; cerca del final el tramo se acorta y al volver recupera la duración", () => {
    view(754.5);
    expect(slider("Inicio").max).toBe("15088");
    move("Inicio", 15_050);
    expect(summary()).toBe("De 12 min 32,5 s a 12 min 34,5 s · duración: 2 s");
    expect(slider("Duración").value).toBe("40");
    expect(slider("Duración").getAttribute("aria-valuetext")).toBe("2 segundos");
    // «Duración» no pasa del final del archivo ni olvida la elegida.
    move("Duración", 100);
    expect(changes).toHaveLength(1);
    move("Inicio", 200);
    expect(summary()).toBe("De 10 s a 15 s · duración: 5 s");
    move("Duración", 2);
    expect(summary()).toBe("De 10 s a 10,1 s · duración: 0,1 s");
  });

  it("los cuatro botones mueven lo que dicen y se detienen en los bordes", () => {
    view(10);
    nudge("avanzar 1 segundo");
    expect(slider("Inicio").value).toBe("20");
    nudge("avanzar 0,05 segundos");
    expect(slider("Inicio").value).toBe("21");
    nudge("retroceder 0,05 segundos");
    expect(slider("Inicio").value).toBe("20");
    nudge("retroceder 1 segundo");
    nudge("retroceder 1 segundo");
    nudge("retroceder 0,05 segundos");
    expect(slider("Inicio").value).toBe("0");
    expect(changes).toHaveLength(4);
    move("Inicio", 197);
    nudge("avanzar 1 segundo");
    expect(slider("Inicio").value).toBe("198");
    expect(summary()).toBe("De 9,9 s a 10 s · duración: 0,1 s");
  });

  it("de 0,1 s o menos no hay deslizadores ni botones, y se puede escuchar entero", async () => {
    view(0.1);
    expect(screen.queryAllByRole("slider")).toEqual([]);
    expect(screen.getAllByRole("button")).toEqual([listenButton()]);
    tap(399);
    expect(changes).toEqual([]);
    await listen();
    expect(onPreview.mock.calls[0]![0]).toHaveLength(4_800);
  });

  it("la forma de onda se dibuja una vez por archivo, entera, y no al mover el tramo", () => {
    const audio = sound(60);
    // Solo suena la segunda mitad: el dibujo tiene que abarcarla.
    audio.samples.fill(0, 0, audio.samples.length / 2);
    render(<Probe audio={audio} busy={false} deafened={false} />);
    expect(context.fillRect).toHaveBeenCalledTimes(600);
    expect(context.fillRect.mock.calls[0]![3]).toBe(1);
    expect(context.fillRect.mock.calls[599]![3]).toBe(32);
    context.fillRect.mockClear();
    move("Inicio", 600);
    move("Duración", 40);
    nudge("avanzar 1 segundo");
    tap(350);
    expect(context.fillRect).not.toHaveBeenCalled();
  });

  it("la posición y el tamaño del tramo llegan a la hoja de estilos", () => {
    view(10);
    move("Inicio", 100);
    expect(wave().style.getPropertyValue("--clip-center")).toBe("75%");
    expect(wave().style.getPropertyValue("--clip-size")).toBe("50%");
  });

  it("sin contexto 2D funciona igual", () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    view(10);
    move("Inicio", 20);
    expect(slider("Inicio").value).toBe("20");
  });
});

describe("selector de tramo: arrastre", () => {
  it("arrastrar el tramo lo mueve entero y se detiene en los bordes", () => {
    view(15);
    pointer("pointerDown", 150);
    pointer("pointerMove", 180);
    // 3 px de umbral, que no se cuentan: el tramo no salta al empezar.
    expect(changes.at(-1)).toEqual({ start: 27, length: 100 });
    pointer("pointerMove", 900);
    expect(changes.at(-1)).toEqual({ start: 200, length: 100 });
    pointer("pointerMove", -900);
    expect(changes.at(-1)).toEqual({ start: 0, length: 100 });
    pointer("pointerUp", -900);
    changes.length = 0;
    pointer("pointerMove", 300);
    expect(changes).toEqual([]);
  });

  it("si el gesto pasa a ser un desplazamiento (`pointercancel`), el tramo vuelve a su sitio", () => {
    view(15);
    pointer("pointerDown", 150);
    pointer("pointerMove", 190);
    pointer("pointerCancel", 190);
    expect(changes.at(-1)).toEqual({ start: 0, length: 100 });
    changes.length = 0;
    pointer("pointerMove", 250);
    expect(changes).toEqual([]);
  });

  it("un toque fuera del tramo lo centra allí; sobre el tramo no lo mueve", () => {
    view(15);
    // El tramo se ve de 100 a 200 px.
    tap(150);
    tap(199);
    expect(changes).toEqual([]);
    tap(300);
    expect(changes).toEqual([{ start: 150, length: 100 }]);
  });

  it("junto a un tramo estrecho, un toque lo lleva allí aunque caiga en la franja para agarrarlo; sobre él no", () => {
    // 10 minutos: 5 s son 2,5 px de 300, que se ven como 4.
    view(600);
    fireEvent.click(tramo(), { clientX: 103 });
    expect(changes).toEqual([]);
    fireEvent.click(tramo(), { clientX: 115 });
    expect(changes).toEqual([{ start: 550, length: 100 }]);
  });

  it("el clic que sigue a un arrastre no cuenta; el siguiente sí", () => {
    view(15);
    pointer("pointerDown", 150);
    pointer("pointerMove", 180);
    pointer("pointerUp", 180);
    changes.length = 0;
    fireEvent.click(tramo(), { clientX: 350 });
    expect(changes).toEqual([]);
    tap(350);
    expect(changes).toHaveLength(1);
  });

  it("con el dedo, un temblor de menos de 10 px sigue siendo un toque; a partir de ahí arrastra sin saltar", () => {
    view(15);
    touch("pointerDown", 150);
    touch("pointerMove", 159);
    touch("pointerUp", 159);
    expect(changes).toEqual([]);
    fireEvent.click(tramo(), { clientX: 350 });
    expect(changes).toHaveLength(1);
    changes.length = 0;
    cleanup();
    view(15);
    touch("pointerDown", 150);
    touch("pointerMove", 161);
    expect(changes).toEqual([{ start: 1, length: 100 }]);
  });

  it("tras arrastrar con el dedo, que no deja clic, el siguiente toque vale", () => {
    view(15);
    touch("pointerDown", 150);
    touch("pointerMove", 200);
    touch("pointerUp", 200);
    changes.length = 0;
    fireEvent.pointerDown(wave(), { pointerId: 2, clientX: 350, pointerType: "touch" });
    tap(350);
    expect(changes).toHaveLength(1);
  });

  it("un temblor de menos de 3 px no es un arrastre", () => {
    view(600);
    pointer("pointerDown", 110);
    pointer("pointerMove", 112);
    pointer("pointerUp", 112);
    expect(changes).toEqual([]);
    fireEvent.click(tramo(), { clientX: 112 });
    expect(changes).toHaveLength(1);
  });
});

describe("selector de tramo: escuchar", () => {
  it("suena lo que se cortaría, el botón pasa a «Detener» y al terminar vuelve con el foco", async () => {
    const { audio } = view(10);
    move("Inicio", 20);
    listenButton().focus();
    await listen();
    expect(listenButton().textContent).toBe("Detener");
    expect(onPreview.mock.calls[0]![0]).toEqual(cutSound(audio, { start: 20, length: 100 }));
    await act(async () => finish(true));
    expect(listenButton().textContent).toBe("Escuchar");
    expect(document.activeElement).toBe(listenButton());
  });

  it("«Detener» la corta, y el final que llega tarde no toca la siguiente", async () => {
    view(10);
    await listen();
    const first = finish;
    await listen();
    expect(onStopPreview).toHaveBeenCalledTimes(1);
    expect(listenButton().textContent).toBe("Escuchar");
    await listen();
    await act(async () => first(true));
    expect(listenButton().textContent).toBe("Detener");
  });

  it.each([
    ["mover «Inicio»", () => move("Inicio", 10)],
    ["mover «Duración»", () => move("Duración", 50)],
    ["pulsar un botón de «Inicio»", () => nudge("avanzar 1 segundo")],
    ["tocar la forma de onda", () => fireEvent.click(wave(), { clientX: 350 })],
  ])("%s la corta", async (_name, act_) => {
    view(60);
    await listen();
    act_();
    expect(onStopPreview).toHaveBeenCalledTimes(1);
    expect(listenButton().textContent).toBe("Escuchar");
  });

  it("al desmontar (cerrar u otro archivo) se corta", async () => {
    const rendered = view(10);
    await listen();
    rendered.unmount();
    expect(onStopPreview).toHaveBeenCalledTimes(1);
  });

  it("ensordecido no se puede y se dice por qué", async () => {
    view(10, { deafened: true });
    expect(listenButton().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("status").textContent).toBe(LISTEN_DEAFENED_TEXT);
    expect(listenButton().getAttribute("aria-describedby")).toBe(screen.getByRole("status").id);
    await listen();
    expect(onPreview).not.toHaveBeenCalled();
  });

  it("con el volumen a 0 lo dice y deja escuchar", async () => {
    soundboardSettings.setVolume(0);
    view(10);
    expect(screen.getByRole("status").textContent).toBe(LISTEN_MUTED_TEXT);
    await listen();
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it("si el navegador no puede, lo explica", async () => {
    view(10);
    await listen();
    await act(async () => finish(false));
    expect(screen.getByRole("status").textContent).toBe(LISTEN_FAILED_TEXT);
    expect(listenButton().textContent).toBe("Escuchar");
  });

  it("mientras sube, todo desactivado, sin cambiar de sitio y con el foco conservado", async () => {
    const rendered = view(20);
    listenButton().focus();
    const count = () => document.querySelectorAll(".clip-selector *").length;
    const before = count();
    rendered.set({ busy: true });
    expect(screen.getAllByRole("slider").every((s) => (s as HTMLInputElement).disabled)).toBe(true);
    const nudges = screen.getAllByRole("button", { name: /^Inicio: / });
    // El nombre lleva el texto que se ve.
    expect(nudges.every((b) => b.getAttribute("aria-label")!.endsWith(`(${b.textContent})`))).toBe(true);
    expect(nudges).toHaveLength(4);
    expect(nudges.every((b) => b.getAttribute("aria-disabled") === "true")).toBe(true);
    nudge("avanzar 1 segundo");
    expect(listenButton().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(listenButton());
    expect(count()).toBe(before);
    await listen();
    pointer("pointerDown", 150);
    pointer("pointerMove", 200);
    fireEvent.click(wave(), { clientX: 350 });
    expect(onPreview).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
  });
});

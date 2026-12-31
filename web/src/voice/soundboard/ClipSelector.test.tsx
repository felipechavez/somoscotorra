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
  // 300 px de ancho: con la zona de 15 s, un paso por píxel.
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
const tramo = () => document.querySelector<HTMLElement>(".clip-window")!;
const wave = () => document.querySelector<HTMLElement>(".clip-wave")!;
const summary = () => document.querySelector(".clip-summary")!.textContent;
const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", clientX: number) =>
  fireEvent[type](tramo(), { pointerId: 1, clientX, button: 0 });

describe("selector de tramo: controles", () => {
  it("«Inicio» y «Fin» tienen nombre y dicen su valor en segundos; la forma de onda no se lee", () => {
    view(10);
    expect(listenButton().getAttribute("aria-describedby")).toBeNull();
    expect(screen.getByRole("group", { name: "Tramo que se añade" })).toBeTruthy();
    expect(slider("Inicio").getAttribute("aria-valuetext")).toBe("0 segundos");
    expect(slider("Fin").getAttribute("aria-valuetext")).toBe("5 segundos");
    expect([slider("Inicio").min, slider("Inicio").max, slider("Fin").max]).toEqual(["0", "200", "200"]);
    expect(wave().getAttribute("aria-hidden")).toBe("true");
    expect(summary()).toBe("De 0 s a 5 s · duración: 5 s");
    expect(screen.queryByRole("slider", { name: "Zona del archivo" })).toBeNull();
  });

  it("mover un extremo arrastra el otro al pasar de 5 s y la duración es la real", () => {
    view(10);
    move("Fin", 140);
    expect([slider("Inicio").value, slider("Fin").value]).toEqual(["40", "140"]);
    move("Inicio", 139);
    expect(slider("Inicio").value).toBe("138");
    expect(summary()).toBe("De 6,9 s a 7 s · duración: 0,1 s");
  });

  it("de 0,1 s o menos no hay deslizadores, y se puede escuchar entero", async () => {
    view(0.1);
    expect(screen.queryAllByRole("slider")).toEqual([]);
    fireEvent.click(wave(), { clientX: 399 });
    expect(changes).toEqual([]);
    await listen();
    expect(onPreview.mock.calls[0]![0]).toHaveLength(4_800);
  });

  it("más de 15 s: «Zona del archivo» aparece, llega al final y lleva el tramo consigo", () => {
    view(15);
    expect(screen.queryByRole("slider", { name: "Zona del archivo" })).toBeNull();
    cleanup();
    view(754.5);
    const zone = slider("Zona del archivo");
    expect(zone.max).toBe("740");
    expect(zone.getAttribute("aria-valuetext")).toBe("de 0 segundos a 15 segundos");
    move("Fin", 160);
    move("Zona del archivo", 740);
    expect(zone.getAttribute("aria-valuetext")).toBe("de 12 minutos y 19,5 segundos a 12 minutos y 34,5 segundos");
    expect(summary()).toBe("De 12 min 22,5 s a 12 min 27,5 s · duración: 5 s");
    expect([slider("Inicio").min, slider("Inicio").max]).toEqual(["14790", "15090"]);
  });

  it("la forma de onda se redibuja al cambiar de zona, no al mover el tramo", () => {
    view(60);
    expect(context.fillRect.mock.calls.length).toBeGreaterThanOrEqual(600);
    context.fillRect.mockClear();
    move("Inicio", 20);
    expect(context.fillRect).not.toHaveBeenCalled();
    move("Zona del archivo", 3);
    expect(context.fillRect).toHaveBeenCalledTimes(600);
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
    expect(changes.at(-1)).toEqual({ zone: 0, start: 30, end: 130 });
    pointer("pointerMove", 900);
    expect(changes.at(-1)).toEqual({ zone: 0, start: 200, end: 300 });
    pointer("pointerMove", -900);
    expect(changes.at(-1)).toEqual({ zone: 0, start: 0, end: 100 });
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
    expect(changes.at(-1)).toEqual({ zone: 0, start: 0, end: 100 });
    changes.length = 0;
    pointer("pointerMove", 250);
    expect(changes).toEqual([]);
  });

  it("un toque fuera del tramo lo lleva allí; sobre el tramo no lo mueve", () => {
    view(15);
    // Un punto que, fuera del tramo, sí lo movería.
    fireEvent.click(tramo(), { clientX: 180 });
    expect(changes).toEqual([]);
    fireEvent.click(wave(), { clientX: 300 });
    expect(changes).toEqual([{ zone: 0, start: 150, end: 250 }]);
  });
});

describe("selector de tramo: escuchar", () => {
  it("suena lo que se cortaría, el botón pasa a «Detener» y al terminar vuelve con el foco", async () => {
    const { audio } = view(10);
    move("Inicio", 20);
    listenButton().focus();
    await listen();
    expect(listenButton().textContent).toBe("Detener");
    expect(onPreview.mock.calls[0]![0]).toEqual(cutSound(audio, { zone: 0, start: 20, end: 100 }));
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
    ["mover «Fin»", () => move("Fin", 50)],
    ["mover la zona", () => move("Zona del archivo", 2)],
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

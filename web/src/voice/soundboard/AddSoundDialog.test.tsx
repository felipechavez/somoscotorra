import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { soundsApi } from "../../api/client";
import { ApiError } from "../../api/errors";
import { AddSoundDialog } from "./AddSoundDialog";
import { prepareSound, SoundFileError, TOO_BIG_TEXT, UNREADABLE_TEXT, type PreparedSound } from "./prepareSound";
import { UNKNOWN_RESULT_TEXT, uploadFailureText, UPLOADING_TEXT, type UploadSound } from "./upload";

vi.mock("./prepareSound", async (original) => ({ ...(await original<typeof import("./prepareSound")>()), prepareSound: vi.fn() }));

const prepare = vi.mocked(prepareSound);
const READY: PreparedSound = { audio: "AAAA", durationMs: 5000, trimmed: true };
const onAdded = vi.fn();
const onClose = vi.fn();
let create: ReturnType<typeof vi.fn<typeof soundsApi.create>>;

beforeEach(() => {
  create = vi.spyOn(soundsApi, "create").mockResolvedValue({ id: "n", name: "x", emoji: null, durationMs: 5000 });
  prepare.mockReset().mockResolvedValue(READY);
  for (const mock of [onAdded, onClose]) mock.mockClear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

let watching: () => boolean;
const upload: UploadSound = async (sound, watched) => {
  watching = watched;
  await soundsApi.create("s1", sound);
};

const view = () =>
  render(
    <StrictMode>
      <AddSoundDialog upload={upload} onAdded={onAdded} onClose={onClose} />
    </StrictMode>,
  );
const fileInput = () => screen.getByLabelText("Archivo de audio") as HTMLInputElement;
const nameInput = () => screen.getByLabelText("Nombre") as HTMLInputElement;
const submitButton = () => screen.getByRole("button", { name: /^(Añadir|Subiendo…)$/ }) as HTMLButtonElement;
const form = () => submitButton().closest("form")!;
const choose = (name = "bocina ficticia.mp3") =>
  act(async () => void fireEvent.change(fileInput(), { target: { files: [new File(["x"], name)] } }));
const submit = () => act(async () => void fireEvent.submit(form()));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("diálogo de alta", () => {
  it("empieza con el foco en el archivo, sin poder enviar y con el altavoz como icono", () => {
    view();
    expect(screen.getByRole("dialog", { name: "Añadir sonido" })).toBeTruthy();
    expect(document.activeElement).toBe(fileInput());
    expect(fileInput().accept).toBe("audio/*");
    expect(submitButton().disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "Altavoz" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("group", { name: "Icono (opcional)" })).toBeTruthy();
  });

  it("propone el nombre del archivo, anuncia lo preparado y envía solo nombre, emoji y audio", async () => {
    view();
    await choose("bocina ficticia.mp3");
    expect(nameInput().value).toBe("bocina ficticia");
    expect(screen.getByText("Audio preparado: 5 s (recortado).").getAttribute("role")).toBe("status");
    await submit();
    expect(create).toHaveBeenCalledExactlyOnceWith("s1", { name: "bocina ficticia", emoji: null, audio: "AAAA" });
    expect(onAdded).toHaveBeenCalledTimes(1);
  });

  it("el emoji elegido se envía y el nombre escrito no lo pisa otro archivo", async () => {
    view();
    await choose("uno.wav");
    await choose("dos.wav");
    expect(nameInput().value).toBe("dos");
    fireEvent.change(nameInput(), { target: { value: "Mi nombre" } });
    await choose("tres.wav");
    expect(nameInput().value).toBe("Mi nombre");
    fireEvent.click(screen.getByRole("radio", { name: "Trompeta" }));
    await submit();
    expect(create.mock.calls[0]![1]).toEqual({ name: "Mi nombre", emoji: "🎺", audio: "AAAA" });
  });

  it.each([TOO_BIG_TEXT, UNREADABLE_TEXT])("un archivo que no sirve lo explica y no pide nada: %s", async (text) => {
    prepare.mockRejectedValueOnce(new SoundFileError(text));
    view();
    await choose();
    expect(screen.getByRole("alert").textContent).toBe(text);
    expect(fileInput().getAttribute("aria-invalid")).toBe("true");
    expect(submitButton().disabled).toBe(true);
    await submit();
    expect(create).not.toHaveBeenCalled();
  });

  it("mientras prepara no se puede enviar y solo cuenta el último archivo elegido", async () => {
    const first = deferred<PreparedSound>();
    const second = deferred<PreparedSound>();
    prepare.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    view();
    await choose("uno.wav");
    expect(screen.getByText("Preparando el audio…")).toBeTruthy();
    await submit();
    await choose("dos.wav");
    await act(async () => second.resolve({ ...READY, audio: "DOS" }));
    await act(async () => first.resolve({ ...READY, audio: "UNO" }));
    await submit();
    expect(create).toHaveBeenCalledExactlyOnceWith("s1", expect.objectContaining({ audio: "DOS" }));
  });

  it("cancelar mientras prepara no envía nada, aunque termine después", async () => {
    const pending = deferred<PreparedSound>();
    prepare.mockReturnValueOnce(pending.promise);
    const rendered = view();
    await choose();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rendered.unmount();
    await act(async () => pending.resolve(READY));
    expect(create).not.toHaveBeenCalled();
  });

  it("dos envíos seguidos suben una sola vez y no se pierde el foco", async () => {
    const pending = deferred<never>();
    create.mockReturnValueOnce(pending.promise);
    view();
    await choose();
    submitButton().focus();
    act(() => {
      fireEvent.submit(form());
      fireEvent.submit(form());
    });
    await submit();
    fireEvent.click(submitButton());
    expect(create).toHaveBeenCalledTimes(1);
    expect(submitButton().textContent).toBe("Subiendo…");
    expect(submitButton().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(submitButton());
    expect(nameInput().readOnly).toBe(true);
  });

  it("mientras sube se puede cerrar con «Cerrar», Escape o fuera, y lo explica", async () => {
    create.mockReturnValueOnce(deferred<never>().promise);
    view();
    await choose();
    expect(screen.queryByRole("button", { name: "Cerrar" })).toBeNull();
    await submit();
    expect(screen.getByText(UPLOADING_TEXT).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("button", { name: "Cancelar" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("mientras sube no se puede cambiar el archivo ni el icono, y al fallar vuelven", async () => {
    const pending = deferred<never>();
    create.mockReturnValueOnce(pending.promise);
    view();
    await choose();
    const radios = () => screen.getAllByRole("radio") as HTMLInputElement[];
    radios()[0]!.focus();
    await submit();
    expect(fileInput().disabled).toBe(true);
    expect(radios().every((r) => r.disabled)).toBe(true);
    expect(document.getElementById(fileInput().getAttribute("aria-describedby")!.split(" ").at(-1)!)!.textContent).toBe(UPLOADING_TEXT);
    // El foco que estaba en lo que se desactiva pasa al botón de envío.
    expect(document.activeElement).toBe(submitButton());
    await act(async () => pending.reject(new ApiError(500, "Error", "Error del servidor.")));
    expect(fileInput().disabled).toBe(false);
    expect(radios().some((r) => r.disabled)).toBe(false);
  });

  it("si el diálogo desaparece mientras sube, avisa de que ya no lo mira y la respuesta no le hace nada", async () => {
    const pending = deferred<never>();
    create.mockReturnValueOnce(pending.promise);
    const rendered = view();
    await choose();
    await submit();
    expect(watching()).toBe(true);
    rendered.unmount();
    expect(watching()).toBe(false);
    await act(async () => pending.resolve(undefined as never));
    expect(onAdded).not.toHaveBeenCalled();
  });

  it.each([
    ["name", "El nombre es obligatorio.", "Nombre"],
    ["audio", "El audio no es válido.", "Archivo de audio"],
  ])("un error de %s sale junto a su campo, con el foco en él y sin perder lo escrito", async (field, message, label) => {
    create.mockRejectedValueOnce(new ApiError(400, "Error", "No válido", { [field]: [message] }));
    view();
    await choose();
    fireEvent.change(nameInput(), { target: { value: "Escrito" } });
    await submit();
    const input = screen.getByLabelText(label);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(input.getAttribute("aria-describedby")!.split(" ")[0]!)!.textContent).toBe(message);
    expect(screen.getByRole("alert").textContent).toBe(message);
    expect(document.activeElement).toBe(input);
    expect(nameInput().value).toBe("Escrito");
    await submit();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("un error de emoji sale junto a la paleta y enfoca la opción elegida", async () => {
    create.mockRejectedValueOnce(new ApiError(400, "Error", "No válido", { emoji: ["Debe ser un único emoji."] }));
    view();
    await choose();
    await submit();
    expect(screen.getByRole("group", { name: "Icono (opcional)" }).textContent).toContain("Debe ser un único emoji.");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Altavoz" }));
  });

  it.each([
    [403, "No tienes permiso para realizar esta acción."],
    [409, "El servidor ya tiene el máximo de 24 sonidos."],
    [429, "Has superado el límite de intentos. Inténtalo más tarde."],
  ])("un %i se muestra en el diálogo y se puede reintentar", async (status, detail) => {
    create.mockRejectedValueOnce(new ApiError(status, "Error", detail));
    view();
    await choose();
    await submit();
    expect(screen.getByRole("alert").textContent).toBe(detail);
    expect(nameInput().value).toBe("bocina ficticia");
    expect(onClose).not.toHaveBeenCalled();
    await submit();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("sin respuesta avisa de que puede haberse guardado", async () => {
    create.mockRejectedValueOnce(new ApiError(0, "Sin conexión", "No se pudo conectar con el servidor."));
    view();
    await choose();
    await submit();
    expect(screen.getByRole("alert").textContent).toBe(UNKNOWN_RESULT_TEXT);
  });

  it.each([
    [new ApiError(409, "Conflicto", "El servidor está lleno."), "No se ha añadido «Bocina»: El servidor está lleno."],
    [new ApiError(400, "Error", "No válido", { name: ["Nombre no válido."] }), "No se ha añadido «Bocina»: Nombre no válido."],
    [new ApiError(0, "Sin conexión", "x"), `«Bocina»: ${UNKNOWN_RESULT_TEXT}`],
    ["raro", "No se ha añadido «Bocina»: no se pudo añadir el sonido."],
  ])("el texto para el panel: %s", (error, text) => expect(uploadFailureText("Bocina", error)).toBe(text));

  it("no escribe nada en la consola, tampoco al fallar", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    prepare.mockRejectedValueOnce(new SoundFileError(UNREADABLE_TEXT));
    create.mockRejectedValueOnce(new ApiError(500, "Error", "Error del servidor."));
    view();
    await choose();
    await choose();
    await submit();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

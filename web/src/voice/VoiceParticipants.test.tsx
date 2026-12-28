import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { moderationApi } from "../api/client";
import { ApiError } from "../api/errors";
import type { VoiceParticipant } from "../api/types";
import { EyeIcon, HangUpIcon, MicIcon, MicOffIcon, ScreenOffIcon } from "../components/icons";
import { iconButton } from "../testing/iconButton";
import { VoiceParticipants } from "./VoiceParticipants";

vi.mock("../api/client", () => ({
  moderationApi: { mute: vi.fn(), unmute: vi.fn(), disconnect: vi.fn(), stopScreen: vi.fn() },
  accountApi: { avatarUrl: vi.fn() },
}));

afterEach(cleanup);

const participant = (over: Partial<VoiceParticipant> = {}): VoiceParticipant => ({
  userId: "u2", displayName: "Nombre Viejo", selfMute: false, selfDeaf: false, screenSharing: true, serverMuted: false, ...over,
});

function renderList(profileOf?: (id: string) => { displayName: string; avatarId: string | null } | undefined) {
  return render(
    <VoiceParticipants
      channelName="General"
      participants={[participant()]}
      speaking={new Set()}
      currentUserId="u1"
      onWatch={vi.fn()}
      moderation={{ serverId: "s1", actor: { id: "u1", role: "Owner" }, roleOf: () => "Member" }}
      encryption={{ u2: "encrypted" }}
      profileOf={profileOf}
    />,
  );
}

describe("VoiceParticipants: perfil desde los miembros", () => {
  it("tras un renombrado usa el nombre de los miembros en el texto y en los aria-label, no el del estado de voz", () => {
    const { container } = renderList(() => ({ displayName: "Nombre Nuevo", avatarId: null }));
    expect(screen.getByText("Nombre Nuevo")).toBeTruthy();
    expect(screen.queryByText("Nombre Viejo")).toBeNull();
    expect(screen.getByRole("button", { name: "Ver la transmisión de Nombre Nuevo" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Silenciar a Nombre Nuevo en el servidor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Desconectar a Nombre Nuevo de la voz" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cortar la pantalla de Nombre Nuevo" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Moderar a Nombre Nuevo" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Cifrado de extremo a extremo con Nombre Nuevo" })).toBeTruthy();
    expect(container.querySelector(".avatar")?.textContent).toBe("N");
  });

  it("si el usuario no está en los miembros se usa el nombre del estado de voz", () => {
    renderList(() => undefined);
    expect(screen.getByText("Nombre Viejo")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ver la transmisión de Nombre Viejo" })).toBeTruthy();
  });

  it("sin profileOf se comporta como antes", () => {
    renderList();
    expect(screen.getByText("Nombre Viejo")).toBeTruthy();
  });
});

describe("VoiceParticipants: botones de solo icono", () => {
  const name = "Nombre Viejo";
  const moderationLabels = [`Silenciar a ${name} en el servidor`, `Desconectar a ${name} de la voz`, `Cortar la pantalla de ${name}`];
  const icons = () => [
    iconButton(moderationLabels[0]!, <MicOffIcon />),
    iconButton(moderationLabels[1]!, <HangUpIcon />),
    iconButton(moderationLabels[2]!, <ScreenOffIcon />),
  ];

  it("cada botón lleva su icono; van en rojo desconectar y cortar pantalla", () => {
    renderList();
    iconButton(`Ver la transmisión de ${name}`, <EyeIcon />);
    expect(icons().map((b) => b.classList.contains("icon-danger"))).toEqual([false, true, true]);
  });

  it("con silencio de servidor el botón pasa a quitarlo, con el micrófono", () => {
    vi.clearAllMocks();
    render(
      <VoiceParticipants channelName="General" participants={[participant({ serverMuted: true })]} speaking={new Set()} currentUserId="u1"
        moderation={{ serverId: "s1", actor: { id: "u1", role: "Owner" }, roleOf: () => "Member" }} />,
    );
    fireEvent.click(iconButton(`Quitar silencio de servidor a ${name}`, <MicIcon />));
    expect(moderationApi.unmute).toHaveBeenCalledExactlyOnceWith("s1", "u2");
    expect(moderationApi.mute).not.toHaveBeenCalled();
  });

  it.each([
    ["mute", moderationLabels[0]!],
    ["disconnect", moderationLabels[1]!],
    ["stopScreen", moderationLabels[2]!],
  ] as const)("el botón llama solo a %s, con el servidor y el participante", (action, label) => {
    vi.clearAllMocks();
    renderList();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(moderationApi[action]).toHaveBeenCalledExactlyOnceWith("s1", "u2");
    for (const other of ["mute", "unmute", "disconnect", "stopScreen"] as const) {
      if (other !== action) expect(moderationApi[other]).not.toHaveBeenCalled();
    }
  });

  it("con una acción en curso se deshabilita la moderación, no «Ver», y tras un error se rehabilita y se avisa", async () => {
    let fail: (error: unknown) => void = () => undefined;
    vi.mocked(moderationApi.disconnect).mockReturnValue(new Promise<void>((_, reject) => { fail = reject; }));
    renderList();
    fireEvent.click(screen.getByRole("button", { name: moderationLabels[1] }));

    // `icons` vuelve a comprobar icono, nombre y `title` mientras están deshabilitados.
    for (const button of icons()) expect(button).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: `Ver la transmisión de ${name}` })).toHaveProperty("disabled", false);

    fail(new ApiError(409, "Conflicto", ""));
    expect((await screen.findByRole("alert")).textContent).toContain("Ese usuario ya no está en un canal de voz.");
    for (const button of icons()) expect(button).toHaveProperty("disabled", false);
  });
});

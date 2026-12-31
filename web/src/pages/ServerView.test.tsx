import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channelsApi, membersApi } from "../api/client";
import type { Channel, Member, VoiceChannelSnapshot } from "../api/types";
import { PencilIcon, TrashIcon } from "../components/icons";
import { soundPlayback } from "../voice/soundboard/playback";
import { iconButton } from "../testing/iconButton";
import { clearAvatarCache } from "../profile/avatarCache";
import { ServerView } from "./ServerView";

const handlers = new Map<string, (payload: never) => void>();
let voiceStates: Record<string, VoiceChannelSnapshot> = {};
let role: "Owner" | "Member" = "Owner";
let session: { channelId: string; speaking: string[] } | null = null;

vi.mock("../api/client", () => ({
  channelsApi: { list: vi.fn() },
  membersApi: { list: vi.fn() },
  accountApi: { avatarUrl: vi.fn(async () => ({ url: "https://s3.example.com/ana.webp", expiresAt: new Date(Date.now() + 3_600_000).toISOString() })) },
  moderationApi: {},
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", displayName: "Ana", email: "ana@example.com", avatarId: null } }) }));
vi.mock("../realtime/RealtimeContext", () => ({
  useRealtime: () => ({ ready: true, client: null }),
  useRealtimeEvent: (name: string, handler: (payload: never) => void) => { handlers.set(name, handler); },
}));
vi.mock("../chat/UnreadContext", () => ({
  useUnread: () => ({ unread: {}, refreshServer: vi.fn(), notificationPermission: "granted", requestNotifications: vi.fn() }),
}));
vi.mock("../voice/VoiceContext", () => ({
  useVoice: () => ({
    states: voiceStates, session, stageOpen: false, watchFrom: vi.fn(), loadServer: vi.fn(), updateNames: vi.fn(),
    join: vi.fn(), openStage: vi.fn(), closeStage: vi.fn(),
  }),
}));
vi.mock("../voice/VoiceDock", () => ({ useVoiceDockSlot: () => vi.fn() }));
vi.mock("../voice/StreamStage", () => ({ StreamStage: () => null }));
vi.mock("../chat/ChatChannel", () => ({ ChatChannel: () => <p>chat</p> }));
vi.mock("./ServersContext", () => ({ useServers: () => ({ servers: [{ id: "s1", name: "Servidor Ficticio", createdAt: "2026-01-01T00:00:00Z", role }] }) }));

const channels: Channel[] = [
  { id: "c1", serverId: "s1", name: "general", type: "Text", e2ee: false } as Channel,
  { id: "v1", serverId: "s1", name: "sala", type: "Voice", e2ee: false } as Channel,
];
const member = (userId: string, displayName: string, avatarId: string | null = null): Member => ({
  userId, displayName, avatarId, role: "Member", joinedAt: "2026-01-01T00:00:00Z", online: true,
});

beforeEach(() => {
  handlers.clear();
  role = "Owner";
  session = null;
  clearAvatarCache();
  localStorage.clear();
  vi.mocked(channelsApi.list).mockResolvedValue(channels);
  vi.mocked(membersApi.list).mockResolvedValue([member("u1", "Ana"), member("u2", "Luis")]);
  voiceStates = { v1: { channelId: "v1", version: 1, participants: [{ userId: "u2", displayName: "Luis", selfMute: false, selfDeaf: false, screenSharing: false, serverMuted: false }] } };
});
afterEach(cleanup);

function renderView() {
  return render(
    <MemoryRouter initialEntries={["/servers/s1"]}>
      <Routes><Route path="/servers/:serverId/*" element={<ServerView />} /></Routes>
    </MemoryRouter>,
  );
}

describe("ServerView: UserUpdated", () => {
  it("actualiza la fila del miembro (nombre y avatar) y la voz usa el nombre nuevo de los miembros", async () => {
    const { container } = renderView();
    await screen.findByText("chat");
    const voiceList = await screen.findByRole("list", { name: "Participantes en sala" });
    expect(within(voiceList).getByText("Luis")).toBeTruthy();
    expect(container.querySelector(".stack-avatar img")).toBeNull();

    act(() => handlers.get("UserUpdated")?.({ userId: "u2", displayName: "Luis Nuevo", avatarId: "a9" } as never));

    await waitFor(() => expect(within(voiceList).getByText("Luis Nuevo")).toBeTruthy());
    expect(screen.queryByText("Luis", { exact: true })).toBeNull();
    // El avatar nuevo llega a los miembros (pila de la cabecera y voz).
    await waitFor(() => expect(container.querySelectorAll("img.avatar-img").length).toBeGreaterThan(0));
  });

  it("un UserUpdated de alguien que no es miembro no cambia nada", async () => {
    renderView();
    const voiceList = await screen.findByRole("list", { name: "Participantes en sala" });
    act(() => handlers.get("UserUpdated")?.({ userId: "u9", displayName: "Extraño", avatarId: null } as never));
    expect(within(voiceList).getByText("Luis")).toBeTruthy();
    expect(screen.queryByText("Extraño")).toBeNull();
  });
});

describe("ServerView: tarjeta de perfil", () => {
  it("es un enlace a /settings con nombre y rol en su nombre accesible, sin chocar con «Ajustes» ni con la configuración del rail", async () => {
    renderView();
    await screen.findByText("chat");
    const link = screen.getByRole("link", { name: "Ana, Propietario: abrir mi cuenta" });
    expect(link.getAttribute("href")).toBe("/settings");
    expect(link.getAttribute("title")).toBe("Abrir mi cuenta");
    expect(within(link).getByText("Ana")).toBeTruthy();
    expect(within(link).getByText("Propietario")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Configuración de usuario/i })).toBeNull();
    expect(screen.getAllByRole("link", { name: /Ajustes/i })).toHaveLength(1);
  });
});

describe("ServerView: quien ha puesto un sonido", () => {
  const playing = [{ id: 1, soundId: "a", userId: "u2", startedAt: 0, durationMs: 1000 }];
  afterEach(() => soundPlayback.set([]));

  it.each([
    ["en la sala de la llamada se marca su fila mientras suena", "v1", true],
    ["en una sala que no es la de la llamada, no", "v2", null],
  ])("%s", async (_name, channelId, marked) => {
    session = { channelId, speaking: [] };
    renderView();
    const list = await screen.findByRole("list", { name: "Participantes en sala" });
    const row = () => within(list).getByTestId("voice-participant");
    act(() => soundPlayback.set(playing));
    expect(row().getAttribute("data-sounding")).toBe(marked && "true");
    act(() => soundPlayback.set([]));
    expect(row().getAttribute("data-sounding")).toBeNull();
  });

  it("un sonido sin `userId` (API anterior) en la sala de la llamada no marca a nadie", async () => {
    session = { channelId: "v1", speaking: [] };
    renderView();
    const list = await screen.findByRole("list", { name: "Participantes en sala" });
    act(() => soundPlayback.set([{ id: 1, soundId: "a", startedAt: 0, durationMs: 1000 }]));
    const rows = within(list).getAllByTestId("voice-participant");
    expect(rows.map((r) => r.getAttribute("data-sounding"))).toEqual([null]);
    expect(list.querySelector(".speaking-bars")).toBeNull();
  });
});

describe("ServerView: cabecera", () => {
  it("el título lleva el nombre completo del canal como texto y como tooltip (puede recortarse con elipsis)", async () => {
    renderView();
    await screen.findByText("chat");
    const title = screen.getByRole("heading", { level: 2, name: "general" });
    expect(title.getAttribute("title")).toBe("general");
  });
});

describe("ServerView: botones de canal", () => {
  it.each(["general", "sala"])("editar y borrar en «%s» son de solo icono y abren su diálogo", async (name) => {
    renderView();
    await screen.findByText("chat");
    const remove = iconButton(`Borrar ${name}`, <TrashIcon />);
    expect(remove.classList.contains("icon-danger")).toBe(true);
    const rename = iconButton(`Renombrar ${name}`, <PencilIcon />);
    expect(rename.classList.contains("icon-danger")).toBe(false);

    fireEvent.click(rename);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Renombrar canal" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));

    fireEvent.click(remove);
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Borrar canal" })).toBeTruthy();
  });

  it("un Member no tiene los botones", async () => {
    role = "Member";
    renderView();
    await screen.findByText("chat");
    expect(screen.queryByRole("button", { name: /^(Renombrar|Borrar) / })).toBeNull();
  });
});

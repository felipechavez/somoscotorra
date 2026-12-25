import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  tray: null as null | (() => void),
  trayState: vi.fn(),
  releaseToken: null as null | (() => void),
  setMine: vi.fn(async () => undefined),
  micCalls: [] as boolean[],
}));

vi.mock("livekit-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("livekit-client")>();
  class Room {
    static getLocalDevices = async () => [];
    canPlaybackAudio = true;
    remoteParticipants = new Map();
    localParticipant = {
      identity: "yo", name: "Yo", permissions: undefined, isMicrophoneEnabled: false,
      getTrackPublication: () => undefined,
      setMicrophoneEnabled: async (on: boolean) => void h.micCalls.push(on),
    };
    on() { return this; }
    removeAllListeners() {}
    async connect() {}
    async disconnect() {}
    getActiveDevice() { return undefined; }
  }
  return { ...actual, Room };
});
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("../api/client", () => ({
  voiceApi: {
    state: vi.fn(async () => []),
    setMine: h.setMine,
    token: () => new Promise((resolve) => (h.releaseToken = () => resolve({ url: "ws://livekit.invalid", token: "prueba", room: "r", e2ee: false }))),
  },
}));
vi.mock("../desktop", () => ({
  installUpdate: vi.fn(), onInstallUpdateRequested: () => () => undefined, onPushToTalk: () => () => undefined,
  onQuitRequested: () => () => undefined, quitApp: vi.fn(), setTrayMuteState: h.trayState,
  onTrayToggleMute: (handler: () => void) => {
    h.tray = handler;
    return () => undefined;
  },
}));
vi.mock("../desktop/settingsStore", () => ({ desktopSettings: { load: vi.fn() }, useDesktopSettings: () => null }));
vi.mock("../realtime/RealtimeContext", () => ({ useRealtimeEvent: () => undefined }));
vi.mock("./sounds", () => ({ playVoiceSound: vi.fn(), createVoiceSoundTracker: () => vi.fn() }));

import { useVoice, VoiceProvider } from "./VoiceContext";

afterEach(cleanup);

describe("VoiceProvider y «Silenciar» de la bandeja", () => {
  it("pulsado mientras se conecta, se entra silenciado", async () => {
    let voice!: ReturnType<typeof useVoice>;
    function Probe() {
      voice = useVoice();
      return null;
    }
    render(<VoiceProvider servers={[{ id: "s1", name: "S" } as never]} loaded><Probe /></VoiceProvider>);
    act(() => voice.join({ serverId: "s1", serverName: "S", channelId: "c1", channelName: "sala" }));
    await vi.waitFor(() => expect(h.releaseToken).not.toBeNull());

    act(() => h.tray!());
    expect(voice.session).toMatchObject({ status: "connecting", muted: true });
    expect(h.trayState).toHaveBeenLastCalledWith({ inCall: true, muted: true });

    await act(async () => h.releaseToken!());
    await vi.waitFor(() => expect(voice.session?.status).toBe("connected"));
    expect(voice.session?.muted).toBe(true);
    expect(h.micCalls).toEqual([]);
    expect(h.setMine).toHaveBeenCalledExactlyOnceWith("s1", true, false);
  });
});

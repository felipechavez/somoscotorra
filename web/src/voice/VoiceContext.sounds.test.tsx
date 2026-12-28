import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  session: null as unknown,
  listeners: new Map<string, (e: unknown) => void>(),
  played: [] as unknown[][],
  tracker: vi.fn(),
  muteListener: null as ((muted: boolean) => void) | null,
  deafenListener: null as ((deafened: boolean) => void) | null,
}));

vi.mock("./controller", () => ({
  VoiceController: class {
    subscribe = () => () => undefined;
    getSnapshot = () => h.session;
    attach() {}
    detach() {}
    setPushToTalk() { return () => undefined; }
    updateNames() {}
    updateChannelMode() {}
    terminate() {}
    hasPassword() { return true; }
    onMuteToggled(listener: (muted: boolean) => void) {
      h.muteListener = listener;
      return () => { h.muteListener = null; };
    }
    onDeafenToggled(listener: (deafened: boolean) => void) {
      h.deafenListener = listener;
      return () => { h.deafenListener = null; };
    }
  },
}));
vi.mock("./sounds", () => ({
  playVoiceSound: vi.fn(),
  createVoiceSoundTracker: () => h.tracker,
}));
vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("../api/client", () => ({ voiceApi: { state: vi.fn(async () => []) } }));
vi.mock("../desktop", () => ({
  installUpdate: vi.fn(), onInstallUpdateRequested: () => () => undefined, onPushToTalk: () => () => undefined,
  onQuitRequested: () => () => undefined, onTrayToggleMute: () => () => undefined, quitApp: vi.fn(), setTrayMuteState: vi.fn(),
}));
vi.mock("../desktop/settingsStore", () => ({ desktopSettings: { load: vi.fn() }, useDesktopSettings: () => null }));
vi.mock("../realtime/RealtimeContext", () => ({
  useRealtimeEvent: (name: string, fn: (e: unknown) => void) => { h.listeners.set(name, fn); },
}));

import { playVoiceSound } from "./sounds";
import { VoiceProvider } from "./VoiceContext";

const baseSession = {
  serverId: "s1", channelId: "c1", status: "connected", deafened: false, outputId: "", muted: false,
};

beforeEach(() => { h.tracker.mockReset(); h.listeners.clear(); vi.mocked(playVoiceSound).mockClear(); });
afterEach(cleanup);

describe("VoiceProvider alimenta el tracker de sonidos", () => {
  it("pasa sesión, participantes del canal, selfId y ensordecido", () => {
    h.session = { ...baseSession, deafened: true };
    render(<VoiceProvider servers={[{ id: "s1", name: "S" } as never]} loaded><div /></VoiceProvider>);
    // Sin snapshot cargado: lista null.
    expect(h.tracker).toHaveBeenLastCalledWith({ channelId: "c1", status: "connected" }, null, "u1", true);
    act(() => h.listeners.get("VoiceStateChanged")!({
      serverId: "s1", channelId: "c1", version: 1, participants: [{ userId: "u1" }, { userId: "u2" }],
    }));
    expect(h.tracker).toHaveBeenLastCalledWith(
      { channelId: "c1", status: "connected" }, [{ userId: "u1" }, { userId: "u2" }], "u1", true,
    );
  });

  it("sin sesión llama con null y conserva el último estado de ensordecido", () => {
    h.session = { ...baseSession, deafened: true };
    const { rerender } = render(<VoiceProvider servers={[{ id: "s1" } as never]} loaded><div /></VoiceProvider>);
    h.session = null;
    rerender(<VoiceProvider servers={[{ id: "s1" } as never]} loaded><span /></VoiceProvider>);
    // El controlador es el mismo y useSyncExternalStore relee el snapshot en el siguiente render.
    expect(h.tracker).toHaveBeenLastCalledWith(null, null, "u1", true);
  });
});

describe("VoiceProvider y los sonidos de silencio", () => {
  it("reproduce el que toca por el altavoz elegido y se da de baja al desmontar", () => {
    h.session = { ...baseSession, outputId: "altavoz1" };
    const { unmount } = render(<VoiceProvider servers={[{ id: "s1" } as never]} loaded><div /></VoiceProvider>);
    expect(playVoiceSound).not.toHaveBeenCalled();
    act(() => h.muteListener!(true));
    expect(playVoiceSound).toHaveBeenLastCalledWith("mute", "altavoz1");
    act(() => h.muteListener!(false));
    expect(playVoiceSound).toHaveBeenLastCalledWith("unmute", "altavoz1");
    unmount();
    expect(h.muteListener).toBeNull();
  });
});

describe("VoiceProvider y los sonidos de ensordecer", () => {
  it("reproduce el que toca, una vez por el altavoz elegido y se da de baja al desmontar", () => {
    h.session = { ...baseSession, outputId: "altavoz1" };
    const { unmount } = render(<VoiceProvider servers={[{ id: "s1" } as never]} loaded><div /></VoiceProvider>);
    expect(playVoiceSound).not.toHaveBeenCalled();
    act(() => h.deafenListener!(true));
    expect(playVoiceSound).toHaveBeenCalledExactlyOnceWith("deafen", "altavoz1");
    act(() => h.deafenListener!(false));
    expect(playVoiceSound).toHaveBeenCalledTimes(2);
    expect(playVoiceSound).toHaveBeenLastCalledWith("undeafen", "altavoz1");
    unmount();
    expect(h.deafenListener).toBeNull();
  });
});

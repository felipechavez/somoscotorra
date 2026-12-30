import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Member } from "../api/types";
import { PencilIcon, TrashIcon } from "../components/icons";
import { iconButton } from "../testing/iconButton";
import { clearAvatarCache } from "../profile/avatarCache";
import { MessageItem } from "./MessageItem";
import { msg } from "./testData";

vi.mock("../api/client", () => ({
  accountApi: { avatarUrl: vi.fn(async () => ({ url: "https://s3.example.com/luis.webp", expiresAt: new Date(Date.now() + 3_600_000).toISOString() })) },
  attachmentsApi: { prepare: vi.fn() },
}));

beforeEach(() => clearAvatarCache());
afterEach(cleanup);

const luis: Member = { userId: "u2", displayName: "Luis", avatarId: "a1", role: "Member", joinedAt: "2026-01-01T00:00:00Z", online: true };

function renderItem(members: Member[]) {
  return render(
    <ul>
      <MessageItem serverId="s1" message={msg(1)} grouped={false} members={members} userId="u1" canModerate={false}
        onEdit={vi.fn()} onDelete={vi.fn()} onMediaLoad={vi.fn()} />
    </ul>,
  );
}

describe("MessageItem: avatar del autor", () => {
  it("toma el avatar de la lista de miembros", async () => {
    const { container } = renderItem([luis]);
    await waitFor(() => expect(container.querySelector(".message-avatar img")?.getAttribute("src")).toBe("https://s3.example.com/luis.webp"));
  });

  it("un ex-miembro (no está en la lista) conserva la inicial", async () => {
    const { container } = renderItem([]);
    expect(container.querySelector(".message-avatar")?.textContent).toBe("L");
    expect(container.querySelector(".message-avatar img")).toBeNull();
  });
});

describe("MessageItem: botones", () => {
  const onDelete = vi.fn();
  const renderWith = (userId: string, canModerate: boolean) =>
    render(
      <ul>
        <MessageItem serverId="s1" message={msg(1)} grouped={false} members={[luis]} userId={userId} canModerate={canModerate}
          onEdit={vi.fn()} onDelete={onDelete} onMediaLoad={vi.fn()} />
      </ul>,
    );

  it("en un mensaje propio, editar y borrar son de solo icono; el editor conserva el texto", () => {
    renderWith(msg(1).author.id, false);
    expect(iconButton("Borrar mensaje", <TrashIcon />).classList.contains("icon-danger")).toBe(true);
    fireEvent.click(iconButton("Editar mensaje", <PencilIcon />));
    expect(screen.getByRole("button", { name: "Cancelar" }).textContent).toBe("Cancelar");
    expect(screen.getByRole("button", { name: "Guardar" }).textContent).toBe("Guardar");
  });

  it("un moderador solo ve la papelera en un mensaje ajeno", () => {
    renderWith("otro", true);
    const remove = iconButton("Borrar mensaje", <TrashIcon />);
    expect(screen.queryByRole("button", { name: "Editar mensaje" })).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(remove);
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(msg(1));
  });

  it("sin permiso no hay botones en un mensaje ajeno", () => {
    renderWith("otro", false);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

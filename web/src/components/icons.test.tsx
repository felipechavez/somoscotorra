import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BanIcon, FullscreenExitIcon, FullscreenIcon, MicOffIcon, PencilIcon, ScreenOffIcon, SpeakerOffIcon, TrashIcon, UserMinusIcon } from "./icons";

afterEach(cleanup);

const icons = { PencilIcon, TrashIcon, SpeakerOffIcon, FullscreenIcon, FullscreenExitIcon, MicOffIcon, ScreenOffIcon, UserMinusIcon, BanIcon };

describe("iconos de botón", () => {
  it.each(Object.entries(icons))("%s es decorativo, sin <title>, y aplica el tamaño", (_, Icon) => {
    const svg = render(<Icon size={16} />).container.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.querySelector("title")).toBeNull();
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("height")).toBe("16");
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
  });
});

import { describe, expect, it } from "vitest";
import { nameFromFile, SOUND_EMOJIS } from "./names";

describe("nombre propuesto", () => {
  it.each([
    ["bocina.mp3", "bocina"],
    ["mi.redoble final.wav", "mi.redoble final"],
    ["sin-extension", "sin-extension"],
    ["  con espacios  .ogg", "con espacios"],
    ["a\u0007b\u202ec.mp3", "abc"],
    [".mp3", ""],
    [`${"a".repeat(40)}.mp3`, "a".repeat(32)],
    // No parte un emoji por la mitad: el tope de la API va en unidades UTF-16.
    [`${"a".repeat(31)}🎺.mp3`, "a".repeat(31)],
    [`${"a".repeat(30)}🎺x.mp3`, `${"a".repeat(30)}🎺`],
  ])("%j", (file, name) => expect(nameFromFile(file)).toBe(name));

  it("la paleta no repite valores ni nombres y empieza por el altavoz", () => {
    expect(SOUND_EMOJIS[0]).toEqual([null, "Altavoz"]);
    expect(new Set(SOUND_EMOJIS.map(([v]) => v)).size).toBe(SOUND_EMOJIS.length);
    expect(new Set(SOUND_EMOJIS.map(([, l]) => l)).size).toBe(SOUND_EMOJIS.length);
  });
});

/** El mismo tope que la API, en unidades UTF-16. */
export const MAX_NAME_LENGTH = 32;

/** Nombre propuesto a partir del archivo: sin extensión ni caracteres de control, y sin partir un carácter al recortar. */
export function nameFromFile(fileName: string): string {
  const clean = fileName
    .replace(/\.[^.]*$/, "")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  let name = "";
  for (const { segment } of new Intl.Segmenter().segment(clean)) {
    if (name.length + segment.length > MAX_NAME_LENGTH) break;
    name += segment;
  }
  return name.trim();
}

/** Paleta de iconos: el valor que se guarda (null, el altavoz) y su nombre accesible. */
export const SOUND_EMOJIS: ReadonlyArray<readonly [string | null, string]> = [
  [null, "Altavoz"],
  ["📣", "Megáfono"],
  ["🎺", "Trompeta"],
  ["🥁", "Tambor"],
  ["🎵", "Nota musical"],
  ["🔔", "Campana"],
  ["🚨", "Sirena"],
  ["👏", "Aplausos"],
  ["🎉", "Fiesta"],
  ["😂", "Risa"],
  ["😭", "Llanto"],
  ["😱", "Susto"],
  ["🤔", "Duda"],
  ["🤡", "Payaso"],
  ["💀", "Calavera"],
  ["👍", "Pulgar arriba"],
  ["👎", "Pulgar abajo"],
  ["❤️", "Corazón"],
  ["🔥", "Fuego"],
  ["💥", "Explosión"],
  ["🚀", "Cohete"],
  ["🐸", "Rana"],
  ["🐶", "Perro"],
  ["🦗", "Grillo"],
];

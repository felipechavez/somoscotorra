// Mantiene la nota del tablero de Obsidian de cada plan. Atiende PostToolUse (Edit, Write): al guardar un
// documento de `.claude/plans/NNN-slug/`, crea o actualiza `wiki/planes/NNN-slug.md`.
// El estado sale de la línea `<!-- tablero: VALOR -->` de `tasks.md` (SDD) u `odd.md` (ODD).
// Nunca bloquea: el código de salida es siempre 0 y los avisos van en `additionalContext`.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SDD_DOCS = ["intent", "specs", "plan", "tasks"];
const DOCS = [...SDD_DOCS, "odd"];
const ESTADOS = ["pendiente", "en-curso", "revision", "hecho"];
const SLUG = /^\d{3}-[a-z0-9]+(-[a-z0-9]+)*$/;

function warn(message) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: `Tablero de planes: ${message}` },
    }),
  );
}

// Carpeta `NNN-slug` del documento guardado, o null si no es un documento de un plan de este repositorio.
function planSlug(file, cwd) {
  if (typeof file !== "string" || file.split(/[\\/]/).includes("..")) return null;
  const abs = resolve(cwd ?? ROOT, file);
  const plans = join(ROOT, ".claude", "plans");
  if (!existsSync(abs) || !existsSync(plans)) return null;
  const realPlans = realpathSync.native(plans);
  if (relative(realpathSync.native(ROOT), realPlans) !== join(".claude", "plans")) return null;
  const parts = relative(realPlans, realpathSync.native(abs)).split(sep);
  if (parts.length !== 2 || !SLUG.test(parts[0])) return null;
  return DOCS.some((doc) => parts[1] === `${doc}.md`) ? parts[0] : null;
}

function notesDir() {
  const dir = join(ROOT, "wiki", "planes");
  if (!existsSync(dir)) return null;
  const inside = relative(realpathSync.native(ROOT), realpathSync.native(dir));
  return inside === join("wiki", "planes") ? dir : null;
}

function readDocs(slug) {
  const docs = {};
  for (const name of DOCS) {
    const file = join(ROOT, ".claude", "plans", slug, `${name}.md`);
    if (existsSync(file)) docs[name] = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  }
  return docs;
}

// Solo cuenta un comentario que ocupa la línea entera.
function readMarker(text = "") {
  return /^<!-- tablero:(.*)-->[ \t\r]*$/m.exec(text)?.[1].trim();
}

function estadoFromBoxes(text = "") {
  const boxes = [...text.matchAll(/^[ \t]*[-*] \[([ xX])\]/gm)].map((m) => m[1] !== " ");
  if (!boxes.includes(true)) return "pendiente";
  return boxes.includes(false) ? "en-curso" : "hecho";
}

function currentBranch() {
  try {
    const branch = execFileSync("git", ["symbolic-ref", "--short", "-q", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (branch === "main") return "";
    return /^[\w./-]*$/.test(branch) ? branch : JSON.stringify(branch);
  } catch {
    return "";
  }
}

const docsLine = (slug, modo) =>
  `Documentos del plan: \`.claude/plans/${slug}/\` (${modo === "SDD" ? SDD_DOCS.join(", ") : "odd"}).`;

function newNote(slug, modo, estado, docs) {
  const first = DOCS.find((name) => docs[name] !== undefined);
  const h1 = /^# +(.+)$/m.exec(docs[first])?.[1].trim();
  const title = h1?.replace(/\s*:\s*(intención|requisitos|plan|tareas|ficha ODD)$/i, "") || slug;
  return `---
estado: ${estado}
modo: ${modo}
rama: ${currentBranch()}
---
# ${title}

${docsLine(slug, modo)}

## Notas
`;
}

// Cambia solo los valores necesarios. La nota se trata como latin1 para conservar sus bytes tal cual.
// Devuelve null si no reconoce el frontmatter.
function updateNote(note, slug, modo, marker) {
  const match = /^((?:\xEF\xBB\xBF)?---\r?\n)([\s\S]*?\r?\n)(---(?:\r?\n|$))/.exec(note);
  if (!match) return null;
  const [all, open, body, close] = match;
  const field = (name) => new RegExp(`^(${name}:)[ \\t]*([^\\r\\n]*)`, "m");
  const estado = field("estado").exec(body);
  const oldModo = field("modo").exec(body);
  // Un valor que sigue en las líneas de abajo (lista o bloque YAML) no se puede sustituir sin romper la nota.
  const continues = (name) =>
    new RegExp(`^${name}:[^\\n]*\\n(?:[ \\t]*(?:#[^\\n]*)?\\r?\\n)*(?:[ \\t]+[^ \\t\\r\\n#]|-[ \\t\\r\\n])`, "m").test(body);
  if (!estado || !oldModo || continues("estado") || continues("modo")) return null;

  let front = body;
  let rest = note.slice(all.length);
  if (marker && estado[2].trim().replace(/^(["'])(.*)\1$/, "$2") !== marker) {
    front = front.replace(field("estado"), `$1 ${marker}`);
  }
  if (modo === "SDD" && oldModo[2].trim() === "ODD") {
    front = front.replace(field("modo"), `$1 ${modo}`);
    const generated = docsLine(slug, "ODD");
    rest = rest
      .split("\n")
      .map((line) => (line.replace(/\r$/, "") === generated ? line.replace(generated, docsLine(slug, modo)) : line))
      .join("\n");
  }
  return open + front + close + rest;
}

function sync(input) {
  const slug = planSlug(input.tool_input?.file_path, input.cwd);
  const dir = slug && notesDir();
  if (!dir) return;

  const docs = readDocs(slug);
  const modo = SDD_DOCS.some((name) => docs[name] !== undefined) ? "SDD" : "ODD";
  const source = docs[modo === "SDD" ? "tasks" : "odd"];
  const marker = readMarker(source);
  const label = `wiki/planes/${slug}.md`;
  if (marker !== undefined && !ESTADOS.includes(marker)) {
    warn(`marcador no válido en el plan ${slug}; no se cambió ${label}. Valores: ${ESTADOS.join(", ")}.`);
    return;
  }

  const file = join(dir, `${slug}.md`);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) {
    writeFileSync(file, newNote(slug, modo, marker ?? estadoFromBoxes(source), docs), { flag: "wx" });
    return;
  }
  if (stat.isSymbolicLink()) {
    warn(`${label} es un enlace; no se cambió.`);
    return;
  }
  const note = readFileSync(file, "latin1");
  const updated = updateNote(note, slug, modo, marker);
  if (updated === null) warn(`no se reconoce el frontmatter de ${label}; no se cambió.`);
  else if (updated !== note) writeFileSync(file, updated, "latin1");
}

try {
  sync(JSON.parse(readFileSync(0, "utf8")));
} catch (error) {
  // Nunca bloquear: el tablero es secundario frente a la edición.
  warn(`no se pudo actualizar la nota (${error.code ?? error.name}).`);
}

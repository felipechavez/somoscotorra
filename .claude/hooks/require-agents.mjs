// Fuerza el uso de los agentes del proyecto. Atiende dos eventos:
// - UserPromptSubmit: lo que se escribe en stdout se añade al contexto de Claude.
// - PreToolUse (Edit, Write, NotebookEdit): solo `implementador` modifica el repositorio;
//   `planificador` solo puede escribir dentro de `.claude/plans/`. Excepción: la sesión
//   principal (sin `agent_type`) puede editar documentación (.md y .txt) del repositorio,
//   salvo bajo `.claude/` y `.githooks/` (agentes, hooks, planes y skills siguen protegidos).
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const REMINDER = `El usuario pide expresamente que uses los agentes del proyecto mediante la herramienta Agent. No necesitas pedir permiso para lanzarlos.
- Buscar o entender código: \`explorador\`.
- Crear o modificar código del repositorio: \`implementador\`. La sesión principal solo puede editar documentación trivial (.md y .txt) fuera de \`.claude/\` y \`.githooks/\`; el código siempre lo hace \`implementador\`.
- Planificar una tarea: \`planificador\`. Guarda los planes SDD en \`.claude/plans/NNN-slug/\`.
- Revisar cada implementación: \`supervisor\`, con la petición original y los informes de los otros agentes.
Sigue el flujo de AGENTS.md. En cambios triviales basta con \`implementador\` (o la sesión principal si es documentación). Si el mensaje no requiere explorar ni modificar el repositorio, responde directamente.
Si eres un subagente, ignora este aviso.`;

// Normaliza una ruta como lo hace Win32 antes de clasificarla. Lanza ante lo ambiguo y el hook,
// que captura el error, bloquea (ante la duda, bloquear):
// - quita los prefijos `\\?\`, `\\.\` y `\??\` (también con `/`), para que `\\?\d:\repo\x` valga como `d:\repo\x`;
// - cualquier ruta UNC (`\\host\share`, `//host/share`, `\\?\UNC\...`, `\\localhost\d$\...`) lanza, porque
//   no se puede distinguir de una ruta local; tampoco se admite un prefijo de dispositivo que no sea una unidad;
// - recorta puntos y espacios finales de cada componente (`.claude.` es `.claude`).
function normalizePath(p) {
  if (sep !== "\\") return p;
  let s = p.replaceAll("/", "\\");
  const m = /^\\(?:\\[?.]|\?\?)\\/.exec(s);
  if (m) {
    s = s.slice(m[0].length);
    if (!/^[A-Za-z]:(?:\\|$)/.test(s)) throw new Error(`ruta de dispositivo o UNC ambigua: ${p}`);
  }
  if (s.startsWith("\\\\") || /^\\\?\?(?:\\|$)/.test(s)) throw new Error(`ruta UNC o de dispositivo ambigua: ${p}`);
  const parts = s.split("\\").map((c, i) => {
    if (c === "." || c === ".." || (i === 0 && /^[A-Za-z]:$/.test(c))) return c;
    const t = c.replace(/[. ]+$/, "");
    if (t === "" && c !== "") throw new Error(`componente de ruta ambiguo: ${p}`);
    return t;
  });
  return parts.join("\\");
}

// Resuelve enlaces simbólicos, junctions y nombres cortos 8.3: pasa por `realpath` el ancestro existente
// más profundo y concatena la parte que no existe. Un error distinto de ENOENT/ENOTDIR lanza (bloquea).
function realish(abs) {
  const tail = [];
  let cur = abs;
  for (;;) {
    try {
      return normalizePath(resolve(realpathSync.native(cur), ...tail));
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      const parent = dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(basename(cur));
      cur = parent;
    }
  }
}

function isInside(base, file, cwd) {
  const abs = resolve(normalizePath(cwd ?? ROOT), normalizePath(file));
  const path = relative(realish(base), realish(abs));
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

const isInsideRepo = (file, cwd) => isInside(ROOT, file, cwd);
const isInsideProtected = (file, cwd) =>
  isInside(resolve(ROOT, ".claude"), file, cwd) || isInside(resolve(ROOT, ".githooks"), file, cwd);
const isDoc = (file) => [".md", ".txt"].includes(extname(file).toLowerCase());
const isInsidePlans = (file, cwd) => isInside(resolve(ROOT, ".claude", "plans"), file, cwd);

try {
  const input = JSON.parse(readFileSync(0, "utf8"));

  if (input.hook_event_name === "UserPromptSubmit") {
    console.log(REMINDER);
  } else if (input.agent_type !== "implementador") {
    const file = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
    // Fuera del repositorio (memoria, temporales, planes) no se aplica la regla.
    if (input.agent_type === "planificador" && file && isInsidePlans(file, input.cwd)) {
      // Permitido: el planificador guarda sus documentos en .claude/plans/.
    } else if (input.agent_type === "planificador" && file && isInsideRepo(file, input.cwd)) {
      console.error("Bloqueado: el agente `planificador` solo puede escribir dentro de `.claude/plans/`.");
      process.exitCode = 2;
    } else if (
      !input.agent_type &&
      file &&
      isDoc(file) &&
      isInsideRepo(file, input.cwd) &&
      !isInsideProtected(file, input.cwd)
    ) {
      // Permitido: la sesión principal edita documentación trivial fuera de .claude/ y .githooks/.
    } else if (!file || isInsideRepo(file, input.cwd)) {
      console.error(
        "Bloqueado: solo el agente `implementador` modifica el código de este repositorio " +
          "(la sesión principal solo puede editar documentación .md y .txt fuera de `.claude/` y `.githooks/`). " +
          "No busques un rodeo por la shell. Si eres la sesión principal, delega el cambio con la herramienta Agent " +
          "(subagent_type: implementador) y pide después la revisión a `supervisor`. " +
          "Si eres otro subagente, devuelve el cambio propuesto en tu informe.",
      );
      process.exitCode = 2;
    }
  }
} catch (error) {
  // Ante la duda, bloquear.
  console.error(`El hook de agentes falló y bloqueó la acción: ${error.message}`);
  process.exitCode = 2;
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../require-agents.mjs", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function run(input) {
  const r = spawnSync("node", [HOOK], { input: JSON.stringify(input), encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const write = (agent_type, file_path) =>
  run({ hook_event_name: "PreToolUse", agent_type, cwd: ROOT, tool_input: { file_path } });

test("sesión principal puede editar .md fuera de .claude/ y .githooks/", () => {
  assert.equal(write(undefined, join(ROOT, "README.md")).code, 0);
  assert.equal(write(undefined, join(ROOT, "docs", "nota.TXT")).code, 0);
});

test("sesión principal no puede editar código", () => {
  const r = write(undefined, join(ROOT, "api", "src", "Program.cs"));
  assert.equal(r.code, 2);
  assert.match(r.err, /implementador/);
});

test("sesión principal no puede editar .md bajo .claude/", () => {
  assert.equal(write(undefined, join(ROOT, ".claude", "agents", "supervisor.md")).code, 2);
  assert.equal(write(undefined, join(ROOT, ".claude", "plans", "001-x", "intent.md")).code, 2);
});

test("sesión principal no puede editar .md bajo .githooks/", () => {
  assert.equal(write(undefined, join(ROOT, ".githooks", "LEEME.md")).code, 2);
});

test("sesión principal no escapa de las carpetas protegidas con ..", () => {
  assert.equal(write(undefined, ".claude/plans/../agents/x.md").code, 2);
});

test("implementador puede escribir en el repositorio", () => {
  assert.equal(write("implementador", join(ROOT, "api", "src", "Program.cs")).code, 0);
});

test("planificador solo escribe en .claude/plans/", () => {
  assert.equal(write("planificador", join(ROOT, ".claude", "plans", "003-x", "intent.md")).code, 0);
  assert.equal(write("planificador", join(ROOT, "README.md")).code, 2);
});

test("subagente desconocido queda bloqueado, también con .md", () => {
  assert.equal(write("explorador", join(ROOT, "README.md")).code, 2);
  assert.equal(write("otro", join(ROOT, "README.md")).code, 2);
});

test("archivo fuera del repositorio se permite", () => {
  assert.equal(write(undefined, join(tmpdir(), "nota.cs")).code, 0);
});

// Rutas extendidas de Windows (`\\?\`): se clasifican igual que la ruta normal.
const ext = (p) => `\\\\?\\${p}`;
const extSlash = (p) => `//?/${p.replaceAll("\\", "/")}`;

test("ruta extendida \\\\?\\ no evita las carpetas protegidas", () => {
  assert.equal(write(undefined, ext(join(ROOT, ".claude", "agents", "supervisor.md"))).code, 2);
  assert.equal(write(undefined, ext(join(ROOT, ".claude", "agents", "supervisor.md").toUpperCase())).code, 2);
  assert.equal(write(undefined, ext(join(ROOT, ".githooks", "LEEME.md"))).code, 2);
  assert.equal(write("explorador", ext(join(ROOT, ".claude", "agents", "supervisor.md"))).code, 2);
  assert.equal(write(undefined, extSlash(join(ROOT, ".claude", "hooks", "x.mjs"))).code, 2);
});

test("ruta extendida \\\\.\\ también se normaliza", () => {
  assert.equal(write(undefined, join(ROOT, "api", "x.cs").replace(/^/, "\\\\.\\")).code, 2);
});

test("ruta extendida dentro del repositorio: código bloqueado, documentación permitida", () => {
  assert.equal(write(undefined, ext(join(ROOT, "api", "x.cs"))).code, 2);
  assert.equal(write(undefined, ext(join(ROOT, "README.md"))).code, 0);
  assert.equal(write("implementador", ext(join(ROOT, "api", "x.cs"))).code, 0);
});

test("ruta extendida: el planificador solo escribe en .claude/plans/", () => {
  assert.equal(write("planificador", ext(join(ROOT, ".claude", "plans", "x.md"))).code, 0);
  assert.equal(write("planificador", ext(join(ROOT, "README.md"))).code, 2);
  assert.equal(write("planificador", ext(join(ROOT, ".claude", "plans", "..", "agents", "x.md"))).code, 2);
});

test("ruta extendida fuera del repositorio se permite", () => {
  assert.equal(write(undefined, ext(join(tmpdir(), "nota.cs"))).code, 0);
  assert.equal(write(undefined, ext("C:\\Windows\\Temp\\x.txt")).code, 0);
});

// Rutas UNC y administrativas (`\\localhost\d$\...`) apuntan al repo sin poder distinguirse: se bloquean siempre.
test("rutas UNC se bloquean para sesión principal, explorador y planificador", () => {
  const drive = ROOT.slice(0, 1);
  const rest = ROOT.slice(3).replaceAll("\\", "/");
  const bs = rest.replaceAll("/", "\\");
  const variantes = [
    `\\\\localhost\\${drive}$\\${bs}.claude\\agents\\supervisor.md`,
    `\\\\127.0.0.1\\${drive}$\\${bs}.claude\\agents\\supervisor.md`,
    `\\\\?\\UNC\\localhost\\${drive}$\\${bs}.claude\\agents\\supervisor.md`,
    `\\\\?\\unc\\localhost\\${drive}$\\${bs}.githooks\\pre-commit`,
    `//localhost/${drive}$/${rest}api/x.cs`,
    `\\\\localhost\\${drive}$\\${bs}api\\x.cs`,
    "\\\\?\\UNC\\host\\share\\x.md",
    "//host/share/x.md",
  ];
  for (const v of variantes) {
    for (const agent of [undefined, "explorador", "planificador"]) {
      assert.equal(write(agent, v).code, 2, `${agent}: ${v}`);
    }
  }
});

test("puntos y espacios finales en componentes intermedios no evitan la protección", () => {
  assert.equal(write(undefined, join(ROOT, ".claude.", "agents", "supervisor.md")).code, 2);
  assert.equal(write(undefined, join(ROOT, ".claude ", "agents", "supervisor.md")).code, 2);
  assert.equal(write(undefined, join(ROOT.replace(/[\\/]$/, "") + ".", ".claude", "agents", "x.md")).code, 2);
  assert.equal(write(undefined, join(ROOT, "api.", "x.cs")).code, 2);
  assert.equal(write(undefined, join(ROOT, "...", "x.md")).code, 2);
});

test("junction o enlace simbólico hacia .claude no evita la protección", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "somoscotorra-hook-"));
  try {
    try {
      symlinkSync(join(ROOT, ".claude"), join(dir, "enlace"), "junction");
    } catch (error) {
      t.skip(`no se puede crear el junction en esta máquina: ${error.code}`);
      return;
    }
    assert.equal(write(undefined, join(dir, "enlace", "agents", "supervisor.md")).code, 2);
    assert.equal(write("explorador", join(dir, "enlace", "agents", "nuevo.md")).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ruta temporal legítima se permite, también con ~1 en un nombre inexistente", () => {
  assert.equal(write(undefined, join(tmpdir(), "inexistente", "x.cs")).code, 0);
  assert.equal(write(undefined, join(tmpdir(), "CLAUDE~1", "x.md")).code, 0);
  assert.equal(write(undefined, "C:\\Users\\FELIPE~1\\AppData\\Local\\Temp\\x.txt").code, 0);
});

test("ruta de dispositivo ambigua bloquea", () => {
  assert.equal(write(undefined, "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x.md").code, 2);
  assert.equal(write(undefined, "\\\\.\\pipe\\x").code, 2);
  assert.equal(write(undefined, "\\\\?\\").code, 2);
  assert.equal(write(undefined, "\\\\?\\UNC\\solo").code, 2);
  assert.equal(write("planificador", "\\\\?\\GLOBALROOT\\x").code, 2);
});

test("entrada inválida bloquea", () => {
  const r = spawnSync("node", [HOOK], { input: "no es json", encoding: "utf8" });
  assert.equal(r.status, 2);
});

test("UserPromptSubmit imprime el recordatorio", () => {
  const r = run({ hook_event_name: "UserPromptSubmit" });
  assert.equal(r.code, 0);
  assert.match(r.out, /implementador/);
  assert.match(r.out, /documentación/);
});

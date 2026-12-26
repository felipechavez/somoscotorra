import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

// El script toma la raíz de su ubicación: se copia a un repositorio temporal para no tocar la wiki real.
const HOOK = fileURLToPath(new URL("../sync-plan-board.mjs", import.meta.url));
const base = mkdtempSync(join(tmpdir(), "plan-board-"));
after(() => rmSync(base, { recursive: true, force: true }));

function repo({ branch = "feature/prueba", wiki = true } = {}) {
  const root = mkdtempSync(join(base, "repo-"));
  mkdirSync(join(root, ".claude", "hooks"), { recursive: true });
  mkdirSync(join(root, ".claude", "plans"), { recursive: true });
  if (wiki) mkdirSync(join(root, "wiki", "planes"), { recursive: true });
  copyFileSync(HOOK, join(root, ".claude", "hooks", "sync-plan-board.mjs"));
  if (branch) execFileSync("git", ["init", "-q"], { cwd: root });
  if (branch) execFileSync("git", ["symbolic-ref", "HEAD", `refs/heads/${branch}`], { cwd: root });
  return root;
}

function write(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function run(root, input) {
  const r = spawnSync("node", [join(root, ".claude", "hooks", "sync-plan-board.mjs")], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "";
}

const save = (root, file_path) =>
  run(root, { hook_event_name: "PostToolUse", tool_name: "Write", cwd: root, tool_input: { file_path } });

const SLUG = "020-plan-ficticio";
const doc = (root, name, text, slug = SLUG) => write(root, `.claude/plans/${slug}/${name}.md`, text);
const notePath = (root) => join(root, "wiki", "planes", `${SLUG}.md`);
const readNote = (root) => readFileSync(notePath(root), "utf8");
const notes = (root) => readdirSync(join(root, "wiki", "planes"));
const marker = (value) => `<!-- tablero: ${value} -->`;
const ficha = (value) => `# Plan ficticio: ficha ODD\n\n**Estado:** x.\n\n${marker(value)}\n`;

const expected = (estado, modo, rama) =>
  `---\nestado: ${estado}\nmodo: ${modo}\nrama: ${rama}\n---\n# Plan ficticio\n\n` +
  `Documentos del plan: \`.claude/plans/${SLUG}/\` (${modo === "SDD" ? "intent, specs, plan, tasks" : "odd"}).\n\n## Notas\n`;

const manual = (estado, modo, eol = "\n") =>
  [
    "---",
    `estado: ${estado}`,
    `modo: ${modo}`,
    "rama: feature/otra",
    "---",
    "# Título puesto a mano, con ñ",
    "",
    `Documentos del plan: \`.claude/plans/${SLUG}/\` (${modo === "SDD" ? "intent, specs, plan, tasks" : "odd"}).`,
    "",
    "## Notas",
    "",
    "- estado: nota que no se toca.",
    "",
  ].join(eol);

test("crea la nota de un plan ODD", () => {
  const root = repo();
  assert.equal(save(root, doc(root, "odd", ficha("revision"))), "");
  assert.equal(readNote(root), expected("revision", "ODD", "feature/prueba"));
});

test("crea la nota en UTF-8 a partir de un documento con BOM y tildes", () => {
  const root = repo();
  save(root, doc(root, "intent", "\uFEFF# Supresión de señal: intención\n"));
  const note = expected("pendiente", "SDD", "feature/prueba").replace("Plan ficticio", "Supresión de señal");
  assert.deepEqual(readFileSync(notePath(root)), Buffer.from(note, "utf8"));
});

test("crea la nota SDD desde intent.md como pendiente y luego toma el marcador de tasks.md", () => {
  const root = repo();
  save(root, doc(root, "intent", "# Plan ficticio: intención\r\n"));
  assert.equal(readNote(root), expected("pendiente", "SDD", "feature/prueba"));
  save(root, doc(root, "tasks", `# Plan ficticio: tareas\n\n${marker("en-curso")}\n- [ ] **T-01**\n`));
  assert.equal(readNote(root), expected("en-curso", "SDD", "feature/prueba"));
});

test("sin marcador, el estado de la nota nueva sale de las casillas", () => {
  for (const [boxes, estado] of [
    ["", "pendiente"],
    ["- [ ] a\n- [ ] b\n", "pendiente"],
    ["- [x] a\n- [ ] b\n", "en-curso"],
    ["- [x] a\n  - [X] b\n", "hecho"],
  ]) {
    const root = repo();
    save(root, doc(root, "tasks", `# Plan ficticio: tareas\n\n${boxes}`));
    assert.equal(readNote(root), expected(estado, "SDD", "feature/prueba"), boxes);
  }
});

test("la rama queda vacía en main o fuera de un repositorio", () => {
  for (const branch of ["main", null]) {
    const root = repo({ branch });
    save(root, doc(root, "odd", ficha("hecho")));
    assert.equal(readNote(root), expected("hecho", "ODD", ""));
  }
});

test("con marcador cambia solo el estado, con LF y con CRLF", () => {
  for (const eol of ["\n", "\r\n"]) {
    const root = repo();
    write(root, `wiki/planes/${SLUG}.md`, manual("pendiente", "ODD", eol));
    save(root, doc(root, "odd", ficha("hecho").replaceAll("\n", eol)));
    assert.equal(readNote(root), manual("hecho", "ODD", eol));
  }
});

test("si el estado no cambia no escribe", () => {
  const root = repo();
  const file = write(root, `wiki/planes/${SLUG}.md`, manual("hecho", "ODD"));
  const old = new Date("2020-01-01T00:00:00Z");
  utimesSync(file, old, old);
  save(root, doc(root, "odd", ficha("hecho")));
  assert.equal(statSync(file).mtimeMs, old.getTime());
});

test("sin marcador, una nota existente queda idéntica byte a byte", () => {
  const root = repo();
  const bytes = Buffer.concat([Buffer.from(manual("revision", "ODD", "\r\n")), Buffer.from([0xff, 0xfe])]);
  const file = write(root, `wiki/planes/${SLUG}.md`, bytes);
  save(root, doc(root, "odd", "# Plan ficticio: ficha ODD\n\n- [x] a\n"));
  assert.deepEqual(readFileSync(file), bytes);
});

test("un marcador citado dentro de una línea se ignora", () => {
  const root = repo();
  write(root, `wiki/planes/${SLUG}.md`, manual("revision", "ODD"));
  const quoted = `# Plan ficticio: ficha ODD\n\nEl comentario \`${marker("hecho")}\`.\n  ${marker("hecho")}\n`;
  assert.equal(save(root, doc(root, "odd", quoted)), "");
  assert.equal(readNote(root), manual("revision", "ODD"));
});

test("un marcador no válido avisa y no crea ni cambia la nota", () => {
  const root = repo();
  const file = doc(root, "odd", ficha("terminado"));
  assert.match(save(root, file), /marcador no válido/);
  assert.deepEqual(notes(root), []);
  write(root, `wiki/planes/${SLUG}.md`, manual("revision", "ODD"));
  assert.match(save(root, file), /marcador no válido/);
  assert.equal(readNote(root), manual("revision", "ODD"));
});

test("una nota sin frontmatter reconocible avisa y no cambia", () => {
  for (const text of ["# Sin frontmatter\n", "---\nrama: x\n---\n", "---\nestado: hecho\n"]) {
    const root = repo();
    write(root, `wiki/planes/${SLUG}.md`, text);
    assert.match(save(root, doc(root, "odd", ficha("hecho"))), /frontmatter/);
    assert.equal(readNote(root), text);
  }
});

test("un estado o modo en varias líneas avisa y no cambia la nota", () => {
  for (const eol of ["\n", "\r\n"]) {
    for (const [from, to] of [
      ["estado: revision", `estado:${eol}  - revision`],
      ["estado: revision", `estado:${eol}- revision`],
      ["estado: revision", `estado: |${eol}${eol}  revision`],
      ["modo: ODD", `modo:${eol}  - ODD`],
    ]) {
      const root = repo();
      const text = manual("revision", "ODD", eol).replace(from, to);
      write(root, `wiki/planes/${SLUG}.md`, text);
      assert.match(save(root, doc(root, "odd", ficha("hecho"))), /frontmatter/, to);
      assert.equal(readNote(root), text);
    }
  }
});

test("rellena un estado vacío sin lista debajo", () => {
  const root = repo();
  write(root, `wiki/planes/${SLUG}.md`, manual("", "ODD").replace("estado: ", "estado:"));
  assert.equal(save(root, doc(root, "odd", ficha("hecho"))), "");
  assert.equal(readNote(root), manual("hecho", "ODD"));
});

test("al pasar de ODD a SDD cambia modo y la lista generada, y el marcador de odd.md deja de contar", () => {
  for (const eol of ["\n", "\r\n"]) {
    const root = repo();
    write(root, `wiki/planes/${SLUG}.md`, manual("revision", "ODD", eol));
    doc(root, "odd", ficha("hecho"));
    save(root, doc(root, "intent", "# Plan ficticio: intención\n"));
    assert.equal(readNote(root), manual("revision", "SDD", eol));
  }
});

test("al pasar de ODD a SDD respeta una línea de documentos cambiada a mano", () => {
  const root = repo();
  const custom = (modo) =>
    manual("revision", "ODD").replace("(odd).", "(odd y notas).").replace("modo: ODD", `modo: ${modo}`);
  write(root, `wiki/planes/${SLUG}.md`, custom("ODD"));
  save(root, doc(root, "specs", "# Plan ficticio: requisitos\n"));
  assert.equal(readNote(root), custom("SDD"));
});

test("ignora rutas fuera de los planes, con .. o con nombres no válidos", () => {
  const root = repo();
  const valid = doc(root, "odd", ficha("hecho"));
  const ignored = [
    write(root, "docs/odd.md", ficha("hecho")),
    write(root, ".claude/plans/odd.md", ficha("hecho")),
    write(root, `.claude/plans/${SLUG}/sub/odd.md`, ficha("hecho")),
    write(root, `.claude/plans/${SLUG}/notas.md`, ficha("hecho")),
    ...["20-corto", "021-Mayusculas", "022-doble--guion", "023-"].map((slug) => doc(root, "odd", ficha("hecho"), slug)),
    `${root}/docs/../.claude/plans/${SLUG}/odd.md`,
    join(repo(), ".claude", "plans", SLUG, "odd.md"),
    join(root, ".claude", "plans", "024-no-existe", "odd.md"),
  ];
  for (const file of ignored) assert.equal(save(root, file), "", file);
  assert.deepEqual(notes(root), []);
  save(root, valid);
  assert.deepEqual(notes(root), [`${SLUG}.md`]);
});

test("ignora una carpeta de plan que enlaza fuera del repositorio", () => {
  const root = repo();
  const outside = mkdtempSync(join(base, "fuera-"));
  writeFileSync(join(outside, "odd.md"), ficha("hecho"));
  symlinkSync(outside, join(root, ".claude", "plans", SLUG), "junction");
  assert.equal(save(root, join(root, ".claude", "plans", SLUG, "odd.md")), "");
  assert.deepEqual(notes(root), []);
});

test("ignora .claude/plans si es un enlace fuera del repositorio", () => {
  const root = repo();
  const outside = mkdtempSync(join(base, "fuera-"));
  write(outside, `${SLUG}/odd.md`, ficha("hecho"));
  rmSync(join(root, ".claude", "plans"), { recursive: true });
  symlinkSync(outside, join(root, ".claude", "plans"), "junction");
  assert.equal(save(root, join(root, ".claude", "plans", SLUG, "odd.md")), "");
  assert.deepEqual(notes(root), []);
});

test("no escribe a través de una nota que es un enlace", () => {
  const root = repo();
  const outside = mkdtempSync(join(base, "fuera-"));
  symlinkSync(outside, notePath(root), "junction");
  assert.match(save(root, doc(root, "odd", ficha("hecho"))), /es un enlace/);
  assert.deepEqual(readdirSync(outside), []);
});

test("no crea wiki/planes si no existe", () => {
  const root = repo({ wiki: false });
  assert.equal(save(root, doc(root, "odd", ficha("hecho"))), "");
  assert.equal(existsSync(join(root, "wiki")), false);
});

test("no escribe si wiki/planes enlaza fuera del repositorio", () => {
  const root = repo({ wiki: false });
  const outside = mkdtempSync(join(base, "fuera-"));
  mkdirSync(join(root, "wiki"));
  symlinkSync(outside, join(root, "wiki", "planes"), "junction");
  save(root, doc(root, "odd", ficha("hecho")));
  assert.deepEqual(readdirSync(outside), []);
});

test("una entrada no válida o un error de lectura salen con código 0", () => {
  const root = repo();
  assert.match(run(root, "esto no es JSON"), /no se pudo actualizar/);
  assert.equal(run(root, {}), "");
  assert.equal(run(root, { tool_input: { file_path: 7 } }), "");
  mkdirSync(notePath(root));
  assert.match(save(root, doc(root, "odd", ficha("hecho"))), /no se pudo actualizar/);
});

test("admite rutas de Windows con barras invertidas", { skip: process.platform !== "win32" }, () => {
  const root = repo();
  doc(root, "odd", ficha("en-curso"));
  save(root, `${root}\\.claude\\plans\\${SLUG}\\odd.md`);
  assert.equal(readNote(root), expected("en-curso", "ODD", "feature/prueba"));
  rmSync(notePath(root));
  save(root, `.claude\\plans\\${SLUG}\\odd.md`);
  assert.equal(readNote(root), expected("en-curso", "ODD", "feature/prueba"));
});

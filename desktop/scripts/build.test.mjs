import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));

// CLI de Tauri falsa: anota qué variables de firma recibe cada subcomando; `build` deja un exe y `signer` falla para parar ahí.
const FAKE_CLI = `
const fs = require("node:fs");
const [command] = process.argv.slice(2);
const names = Object.keys(process.env).filter((name) => name.toUpperCase().startsWith("TAURI_SIGNING_")).map((name) => name.toUpperCase());
fs.appendFileSync("calls.log", JSON.stringify({ command, names: names.sort() }) + "\\n");
if (command === "signer") process.exit(1);
fs.mkdirSync("src-tauri/target/release", { recursive: true });
fs.writeFileSync("src-tauri/target/release/somoscotorra-desktop.exe", "x");
`;

test("la clave privada llega a `signer sign` y no a `tauri build`", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cotorra-build-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(scripts, join(root, "scripts"), { recursive: true });
  const cli = join(root, "node_modules", "@tauri-apps", "cli");
  mkdirSync(cli, { recursive: true });
  writeFileSync(join(cli, "tauri.js"), FAKE_CLI);
  mkdirSync(join(root, "src-tauri"));
  writeFileSync(join(root, "src-tauri", "tauri.conf.json"), JSON.stringify({ version: "1.2.3" }));

  const key = ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "TAURI_SIGNING_PRIVATE_KEY_PATH"];
  const env = { ...process.env, COTORRA_APP_URL: "https://app.example.com", COTORRA_UPDATER_PUBKEY: "changeme" };
  for (const name of key) env[name] = "changeme";
  spawnSync(process.execPath, [join(root, "scripts", "build.mjs")], { cwd: root, env, stdio: "ignore" });

  const calls = readFileSync(join(root, "calls.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls, [
    { command: "build", names: [] },
    { command: "signer", names: key },
  ]);
});

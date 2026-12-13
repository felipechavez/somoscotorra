#!/usr/bin/env node
// `npm run build`: compila el ejecutable portable y lo firma con las claves del updater tomadas del entorno (nunca del repositorio).
//
// Pasos: `tauri build --no-bundle` (sin instalador), copia de `somoscotorra-desktop.exe` a `target/release/portable/Cotorra_<versión>_x64-portable.exe`,
// `tauri signer sign --app-version <versión>` (genera el `.sig` con la versión dentro del comentario firmado, que exige `requireSignedVersion`)
// y verificación del `.sig` con COTORRA_UPDATER_PUBKEY.
//
// La clave pública del updater se compila dentro del exe (`plugins.updater.pubkey`); como no se versiona (tauri.conf.json la lleva
// vacía), se inyecta aquí con `--config`, que Tauri fusiona con tauri.conf.json. El resto de variables (COTORRA_APP_URL, COTORRA_UPDATER_PUBKEY y
// TAURI_SIGNING_PRIVATE_KEY[_PASSWORD]) las lee `build.rs` o la CLI de firma directamente del entorno.
// La clave privada solo llega a `signer sign`: `tauri build` (y con él los `build.rs` de las dependencias) no la recibe.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRelease } from "./minisign.mjs";
import { portableName } from "./release-manifest.mjs";

const missing = [];
if (!process.env.COTORRA_APP_URL?.trim()) missing.push("COTORRA_APP_URL (URL HTTPS de la web, p. ej. https://app.example.com)");
const pubkey = process.env.COTORRA_UPDATER_PUBKEY?.trim();
if (!pubkey) missing.push("COTORRA_UPDATER_PUBKEY (contenido del archivo .pub de `tauri signer generate`)");
if (!process.env.TAURI_SIGNING_PRIVATE_KEY?.trim() && !process.env.TAURI_SIGNING_PRIVATE_KEY_PATH?.trim()) {
  missing.push("TAURI_SIGNING_PRIVATE_KEY (contenido o ruta de la clave privada; y TAURI_SIGNING_PRIVATE_KEY_PASSWORD si tiene contraseña)");
}
if (missing.length > 0) {
  console.error(`Faltan variables de entorno para compilar la versión de producción:\n- ${missing.join("\n- ")}\nVer desktop/README.md (Publicar una versión).`);
  process.exit(1);
}

const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const config = JSON.stringify({ plugins: { updater: { pubkey } } });
const tauri = (args, env = process.env) => spawnSync(process.execPath, [cli, ...args], { stdio: "inherit", env });
// En Windows los nombres de variable no distinguen mayúsculas, pero la copia del entorno sí: se compara en mayúsculas.
const buildEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("TAURI_SIGNING_PRIVATE_KEY")));
const built = tauri(["build", "--no-bundle", "--config", config, ...process.argv.slice(2)], buildEnv);
if (built.status !== 0) process.exit(built.status ?? 1);

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const release = join(desktop, "src-tauri", "target", "release");
let version;
let exe;
try {
  ({ version } = JSON.parse(readFileSync(join(desktop, "src-tauri", "tauri.conf.json"), "utf8")));
  exe = join(release, "portable", portableName(version));
  mkdirSync(dirname(exe), { recursive: true });
  copyFileSync(join(release, "somoscotorra-desktop.exe"), exe);
} catch (error) {
  console.error(`ERROR: no se pudo preparar el ejecutable portable. ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

// `tauri build --no-bundle` no firma nada: se firma el exe copiado, con la versión dentro del comentario firmado.
const signed = tauri(["signer", "sign", "--app-version", version, exe]);
if (signed.status !== 0) process.exit(signed.status ?? 1);

// Con claves cruzadas (pubkey de una pareja y firma de otra) el build sale bien, pero ninguna instalación podría actualizarse y
// el fallo sería invisible: se comprueba aquí que el .sig generado se verifica con COTORRA_UPDATER_PUBKEY.
try {
  checkRelease({ pubkey, signature: readFileSync(`${exe}.sig`, "utf8"), data: readFileSync(exe), version });
  console.log(`Firma verificada con COTORRA_UPDATER_PUBKEY: ${exe}`);
} catch (error) {
  console.error(`ERROR: el ejecutable generado no se puede publicar. ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

#!/usr/bin/env node
// Genera `latest.json` (formato estático del updater de Tauri v2) a partir de la salida de `npm run build`.
// Sin dependencias: solo Node. Uso, desde desktop/:
//
//   COTORRA_APP_URL=https://app.example.com COTORRA_UPDATER_PUBKEY=<contenido del .pub> node scripts/release-manifest.mjs [--notes "texto"] [--out carpeta] [--bundle carpeta]
//
// Lee el ejecutable portable y su `.sig` de la carpeta `portable`, comprueba que la versión sea la misma en tauri.conf.json,
// Cargo.toml y package.json, y escribe en `--out` (por defecto, esa misma carpeta) `latest.json` con la URL pública
// `<COTORRA_APP_URL>/desktop/Cotorra_<versión>_x64-portable.exe`. Verifica el `.sig` con COTORRA_UPDATER_PUBKEY antes de escribir nada. Después se suben a COTORRA_DESKTOP_DIR del servidor el ejecutable y latest.json
// (este último al final, para que nadie vea un manifiesto que apunta a un archivo que aún no está). La clave privada no
// interviene: la firma ya la hizo `tauri build` y aquí solo se lee el `.sig` (texto público).

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkRelease } from "./minisign.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const PLATFORM = "windows-x86_64";
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Versión de `[package]` en un Cargo.toml (solo esa sección). */
export function cargoVersion(toml) {
  const section = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(toml);
  const match = section && /^version\s*=\s*"([^"]+)"/m.exec(section[1]);
  if (!match) throw new Error("No se encontró la versión en Cargo.toml.");
  return match[1];
}

/** Las tres versiones deben coincidir; si no, el ejecutable y el manifiesto no se corresponderían. */
export function coherentVersion({ tauri, cargo, npm }) {
  if (tauri !== cargo || tauri !== npm) {
    throw new Error(`Las versiones no coinciden: tauri.conf.json=${tauri}, Cargo.toml=${cargo}, package.json=${npm}.`);
  }
  if (!SEMVER.test(tauri)) throw new Error(`La versión «${tauri}» no es semver.`);
  return tauri;
}

/** Origen HTTPS de la web, sin barra final ni ruta. */
export function appOrigin(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new Error("Define COTORRA_APP_URL con la URL HTTPS de la web (por ejemplo https://app.example.com).");
  }
  if (url.protocol !== "https:") throw new Error("COTORRA_APP_URL debe ser HTTPS: el updater no acepta otro transporte en producción.");
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("COTORRA_APP_URL debe ser solo el origen (sin ruta, consulta, fragmento ni credenciales).");
  }
  return url.origin;
}

/** Nombre del ejecutable portable publicado (el mismo que escribe `build.mjs`). */
export function portableName(version) {
  return `Cotorra_${version}_x64-portable.exe`;
}

/** Carpeta por defecto del ejecutable firmado y su `.sig`: `src-tauri/target/release/portable`. */
export function defaultPortableDir() {
  return join(desktopDir, "src-tauri", "target", "release", "portable");
}

/** Manifiesto estático de Tauri v2: version, notes, pub_date y platforms.<destino>.{signature, url}. */
export function buildManifest({ version, notes, signature, exeName, origin, now = new Date() }) {
  const sig = signature.trim();
  if (!sig) throw new Error("El archivo .sig está vacío.");
  return {
    version,
    notes: notes ?? "",
    pub_date: now.toISOString(),
    platforms: {
      [PLATFORM]: { signature: sig, url: `${origin}/desktop/${encodeURIComponent(exeName)}` },
    },
  };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!["--notes", "--out", "--bundle"].includes(key) || value === undefined) {
      throw new Error("Uso: node scripts/release-manifest.mjs [--notes texto] [--out carpeta] [--bundle carpeta]");
    }
    options[key.slice(2)] = value;
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const version = coherentVersion({
    tauri: JSON.parse(readFileSync(join(desktopDir, "src-tauri", "tauri.conf.json"), "utf8")).version,
    cargo: cargoVersion(readFileSync(join(desktopDir, "src-tauri", "Cargo.toml"), "utf8")),
    npm: JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8")).version,
  });
  const origin = appOrigin(process.env.COTORRA_APP_URL);
  const bundle = resolve(options.bundle ?? defaultPortableDir());
  const exeName = portableName(version);
  const exe = join(bundle, exeName);
  const sigFile = `${exe}.sig`;
  for (const file of [exe, sigFile]) {
    if (!existsSync(file)) {
      throw new Error(`Falta ${file}. Compila antes con TAURI_SIGNING_PRIVATE_KEY definida (npm run build) y revisa que la versión coincida.`);
    }
  }
  const signature = readFileSync(sigFile, "utf8");
  // Antes de publicar: el .sig debe verificarse con la clave pública compilada en la app (si no, nadie podría actualizar).
  const pubkey = process.env.COTORRA_UPDATER_PUBKEY?.trim();
  if (!pubkey) throw new Error("Define COTORRA_UPDATER_PUBKEY (la misma con la que compilaste) para verificar la firma antes de publicar.");
  checkRelease({ pubkey, signature, data: readFileSync(exe), version });
  const manifest = buildManifest({ version, notes: options.notes, signature, exeName, origin });
  const out = resolve(options.out ?? bundle);
  mkdirSync(out, { recursive: true });
  const target = join(out, "latest.json");
  writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`latest.json escrito en ${target}`);
  console.log(`Sube a COTORRA_DESKTOP_DIR: ${exeName} y, al final, latest.json.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

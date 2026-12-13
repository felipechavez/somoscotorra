import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appOrigin, buildManifest, cargoVersion, coherentVersion, defaultPortableDir, portableName } from "./release-manifest.mjs";
import { checkRelease } from "./minisign.mjs";

test("lee la versión de [package] y no la de otras secciones", () => {
  const toml = '[package]\nname = "x"\nversion = "1.2.3"\n\n[dependencies]\nfoo = { version = "9.9.9" }\n';
  assert.equal(cargoVersion(toml), "1.2.3");
  assert.throws(() => cargoVersion('[dependencies]\nversion = "1.0.0"\n'));
});

test("exige que las tres versiones coincidan y sean semver", () => {
  assert.equal(coherentVersion({ tauri: "0.2.0", cargo: "0.2.0", npm: "0.2.0" }), "0.2.0");
  assert.throws(() => coherentVersion({ tauri: "0.2.0", cargo: "0.1.0", npm: "0.2.0" }), /no coinciden/);
  assert.throws(() => coherentVersion({ tauri: "2", cargo: "2", npm: "2" }), /semver/);
});

test("el origen debe ser HTTPS y sin ruta", () => {
  assert.equal(appOrigin("https://app.example.com/"), "https://app.example.com");
  assert.equal(appOrigin(" https://app.example.com:8443 "), "https://app.example.com:8443");
  for (const bad of [undefined, "", "app.example.com", "http://app.example.com", "https://app.example.com/app", "https://usuario:changeme@app.example.com"]) {
    assert.throws(() => appOrigin(bad), undefined, String(bad));
  }
});

test("genera el manifiesto estático de Tauri v2", () => {
  const manifest = buildManifest({
    version: "0.2.0",
    notes: "Correcciones",
    signature: "  ZmlybWEtZmljdGljaWE=\n",
    exeName: portableName("0.2.0"),
    origin: "https://app.example.com",
    now: new Date("2026-01-02T03:04:05Z"),
  });
  assert.deepEqual(manifest, {
    version: "0.2.0",
    notes: "Correcciones",
    pub_date: "2026-01-02T03:04:05.000Z",
    platforms: {
      "windows-x86_64": { signature: "ZmlybWEtZmljdGljaWE=", url: "https://app.example.com/desktop/Cotorra_0.2.0_x64-portable.exe" },
    },
  });
  assert.throws(() => buildManifest({ version: "0.2.0", signature: " \n", exeName: "x.exe", origin: "https://a.example.com" }), /vacío/);
});

test("el ejecutable portable se llama Cotorra_<versión>_x64-portable.exe y vive en target/release/portable", () => {
  assert.equal(portableName("0.1.1"), "Cotorra_0.1.1_x64-portable.exe");
  const desktop = resolve(fileURLToPath(import.meta.url), "..", "..");
  assert.equal(defaultPortableDir(), join(desktop, "src-tauri", "target", "release", "portable"));
});

test("la URL publicada apunta al portable bajo /desktop/ y codifica el nombre", () => {
  const manifest = buildManifest({ version: "0.1.1", signature: "c2ln", exeName: portableName("0.1.1"), origin: "https://app.example.com" });
  assert.equal(manifest.platforms["windows-x86_64"].url, "https://app.example.com/desktop/Cotorra_0.1.1_x64-portable.exe");
  assert.deepEqual(Object.keys(manifest.platforms), ["windows-x86_64"]);
});

test("rechaza una firma de otra versión (requireSignedVersion), con la firma real de minisign", async () => {
  // Pareja de claves minisign generada solo para la prueba, con una pareja efímera de Ed25519 prehash.
  const { generateKeyPairSync, createHash, sign, randomBytes } = await import("node:crypto");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyId = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const b64 = (buf) => buf.toString("base64");
  const pubkey = b64(Buffer.from(`untrusted comment: prueba\n${b64(Buffer.concat([Buffer.from("Ed"), keyId, raw]))}\n`));
  const data = Buffer.from("ejecutable ficticio");
  const signFor = (version) => {
    const signature = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
    const trusted = `timestamp:1\tfile:Cotorra.exe\tversion:${version}`;
    const global = sign(null, Buffer.concat([signature, Buffer.from(trusted)]), privateKey);
    const body = `untrusted comment: firma\n${b64(Buffer.concat([Buffer.from("ED"), keyId, signature]))}\ntrusted comment: ${trusted}\n${b64(global)}\n`;
    return b64(Buffer.from(body));
  };
  checkRelease({ pubkey, signature: signFor("0.1.1"), data, version: "0.1.1" });
  assert.throws(() => checkRelease({ pubkey, signature: signFor("0.1.0"), data, version: "0.1.1" }), /versión firmada \(0\.1\.0\)/);
});

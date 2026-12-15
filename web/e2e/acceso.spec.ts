import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { CAPTURAS_DIR, expect, test } from "./support";

// Pantallas de acceso: tamaños de ventana, movimiento reducido, recorrido con teclado y recursos del mismo origen.
const TAMANOS = [
  { width: 360, height: 740 },
  { width: 900, height: 600 },
  { width: 1280, height: 800 },
];
const PAGINAS = [
  { ruta: "/login", titular: "Vuelve a la conversación.", boton: "Entrar" },
  { ruta: "/register", titular: "Únete a la conversación.", boton: "Crear cuenta" },
];

async function abrir(page: Page, ruta: string, titular: string) {
  await page.goto(ruta);
  await expect(page.getByRole("heading", { level: 1, name: titular })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const { ruta, titular, boton } of PAGINAS) {
  for (const tamano of TAMANOS) {
    test(`${ruta} a ${tamano.width}×${tamano.height}`, async ({ page }) => {
      mkdirSync(CAPTURAS_DIR, { recursive: true });
      await page.setViewportSize(tamano);
      await abrir(page, ruta, titular);

      const nombre = `acceso-${ruta.slice(1)}-${tamano.width}x${tamano.height}`;
      await page.screenshot({ path: join(CAPTURAS_DIR, `${nombre}.png`) });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await expect(page.locator(".auth-preview")).toBeVisible({ visible: tamano.width >= 880 });
      // Las tarjetas del panel caben enteras, sin recorte.
      if (tamano.width >= 880) {
        expect(await page.locator(".auth-preview").evaluate((panel) => panel.scrollHeight - panel.clientHeight)).toBe(0);
        await expect(page.locator(".auth-preview .composer-row")).toBeInViewport({ ratio: 1 });
      }
      // El centrado no recorta por arriba: al principio de la página se ve la marca.
      await expect(page.locator(".auth-brand")).toBeInViewport({ ratio: 1 });
      await page.getByRole("button", { name: boton }).scrollIntoViewIfNeeded();
      await expect(page.getByRole("button", { name: boton })).toBeInViewport({ ratio: 1 });
    });
  }

  test(`${ruta}: el teclado alcanza todos los controles con el contorno visible`, async ({ page }) => {
    await abrir(page, ruta, titular);
    const controles = page.locator(".auth-main :is(input, button, a[href])");
    const total = await controles.count();
    expect(total).toBeGreaterThan(0);
    for (let i = 0; i < total; i++) {
      await page.keyboard.press("Tab");
      await expect(controles.nth(i)).toBeFocused();
      await expect(controles.nth(i)).toHaveCSS("outline-style", "solid");
    }
  });
}

test("el panel se anima y se queda quieto con movimiento reducido", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await abrir(page, "/login", "Vuelve a la conversación.");
  const enCurso = () => page.evaluate(() => document.querySelector(".auth-preview")!.getAnimations({ subtree: true }).length);
  expect(await enCurso()).toBeGreaterThan(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(enCurso).toBe(0);
  // Quietos: nadie aparece hablando.
  await expect(page.locator(".auth-state-talking").first()).toHaveCSS("opacity", "0");
  await expect(page.locator(".auth-state-idle").first()).toHaveCSS("opacity", "1");
});

test("Instrument Sans se carga del mismo origen, sin peticiones a terceros ni violaciones de CSP", async ({ page, baseURL }) => {
  const peticiones: string[] = [];
  const violaciones: string[] = [];
  page.on("request", (peticion) => peticiones.push(peticion.url()));
  page.on("console", (mensaje) => {
    if (mensaje.text().includes("Content Security Policy")) violaciones.push(mensaje.text());
  });

  await abrir(page, "/login", "Vuelve a la conversación.");

  expect(await page.evaluate(() => document.fonts.check('16px "Instrument Sans"'))).toBe(true);
  expect(peticiones.some((url) => /instrument-sans-latin-wght-normal.*\.woff2/.test(url))).toBe(true);
  expect(peticiones.filter((url) => new URL(url).origin !== new URL(baseURL!).origin)).toEqual([]);
  expect(violaciones).toEqual([]);
});

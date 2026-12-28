import { cambiarRol, crearCanal, crearCanalDeVoz, crearInvitacion, crearServidor, crearUsuario, expect, sufijo, test } from "./support";

test("un Admin crea, renombra y borra canales", async ({ nuevaSesion, request }) => {
  const propietario = await crearUsuario(request);
  const servidor = await crearServidor(request, propietario, `Canales ${sufijo()}`);
  const invitacion = await crearInvitacion(request, propietario, servidor.id);
  const admin = await nuevaSesion({ inviteCode: invitacion.code, prefijo: "admin" });
  await cambiarRol(request, propietario, servidor.id, admin.id, "Admin");
  const { page } = admin;
  const lateral = page.getByRole("complementary", { name: "Canales" });
  const dialogo = page.getByRole("dialog");

  await page.goto(`/servers/${servidor.id}`);
  const canal = `canal-${sufijo()}`;
  await page.getByRole("button", { name: "Crear canal de texto" }).click();
  await dialogo.getByLabel("Nombre del canal").fill(canal);
  await dialogo.getByRole("button", { name: "Crear", exact: true }).click();
  await expect(lateral.getByRole("link", { name: canal })).toBeVisible();

  const nuevoNombre = `renombrado-${sufijo()}`;
  // Las acciones de la fila solo se muestran al pasar el ratón (o con el foco dentro).
  await lateral.getByRole("listitem").filter({ hasText: canal }).hover();
  await page.getByRole("button", { name: `Renombrar ${canal}` }).click();
  await dialogo.getByLabel("Nuevo nombre").fill(nuevoNombre);
  await dialogo.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(lateral.getByRole("link", { name: nuevoNombre })).toBeVisible();
  await expect(lateral.getByRole("link", { name: canal })).toHaveCount(0);

  // El cambio está en la API, no solo en el estado local.
  await page.reload();
  await expect(lateral.getByRole("link", { name: nuevoNombre })).toBeVisible();

  await lateral.getByRole("listitem").filter({ hasText: nuevoNombre }).hover();
  await page.getByRole("button", { name: `Borrar ${nuevoNombre}` }).click();
  await dialogo.getByRole("button", { name: "Borrar canal", exact: true }).click();
  await expect(lateral.getByRole("link", { name: nuevoNombre })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: servidor.name, level: 1 })).toBeVisible();
  await expect(lateral.getByRole("link", { name: nuevoNombre })).toHaveCount(0);
});

test("un Member no ve los controles de gestión de canales", async ({ nuevaSesion, request }) => {
  const propietario = await crearUsuario(request);
  const servidor = await crearServidor(request, propietario, `Solo lectura ${sufijo()}`);
  const canal = `canal-${sufijo()}`;
  await crearCanal(request, propietario, servidor.id, canal);
  const invitacion = await crearInvitacion(request, propietario, servidor.id);
  const miembro = await nuevaSesion({ inviteCode: invitacion.code, prefijo: "miembro" });
  const { page } = miembro;

  await page.goto(`/servers/${servidor.id}`);
  await expect(page.getByRole("complementary", { name: "Canales" }).getByRole("link", { name: canal })).toBeVisible();
  await expect(page.getByRole("button", { name: "Crear canal de texto" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Crear canal de voz" })).toHaveCount(0);
  // Los botones de fila están ocultos con CSS hasta el hover: includeHidden comprueba que no existen en el DOM.
  await expect(page.getByRole("button", { name: `Renombrar ${canal}`, includeHidden: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: `Borrar ${canal}`, includeHidden: true })).toHaveCount(0);
});

test("los botones de fila no tapan el contador", async ({ nuevaSesion, request }) => {
  const propietario = await nuevaSesion({ prefijo: "propietario" });
  const { page } = propietario;
  const servidor = await crearServidor(request, propietario, `Contador ${sufijo()}`);
  const texto = `texto-${sufijo()}`;
  await crearCanal(request, propietario, servidor.id, texto);
  // Cifrado: el candado ocupa sitio en la cabecera de la sala. No hace falta LiveKit: vacía, el contador muestra 0.
  const voz = (await crearCanalDeVoz(request, propietario, servidor.id, `voz-${sufijo()}`, true)).name;
  await page.goto(`/servers/${servidor.id}`);
  const lateral = page.getByRole("complementary", { name: "Canales" });

  // Distancia entre el final del contenido de la fila (contador o nombre) y el grupo de botones.
  const separacion = (nombre: string) =>
    lateral.getByRole("listitem").filter({ hasText: nombre }).evaluate((fila) => {
      const contenido = [...fila.querySelectorAll(".voice-room-count, a.channel > :not(.visually-hidden)")];
      const acciones = fila.querySelector(".channel-actions")!.getBoundingClientRect();
      return acciones.left - Math.max(...contenido.map((e) => e.getBoundingClientRect().right));
    });

  for (const ancho of [1280, 900, 390]) {
    await page.setViewportSize({ width: ancho, height: 800 });
    for (const nombre of [texto, voz]) {
      const fila = lateral.getByRole("listitem").filter({ hasText: nombre });
      const renombrar = page.getByRole("button", { name: `Renombrar ${nombre}` });

      await fila.hover();
      expect.soft(await separacion(nombre), `${nombre} a ${ancho} px con el ratón`).toBeGreaterThanOrEqual(8);

      await page.mouse.move(ancho - 2, 2);
      await renombrar.focus();
      expect.soft(await separacion(nombre), `${nombre} a ${ancho} px con el foco`).toBeGreaterThanOrEqual(8);

      for (const boton of [renombrar, page.getByRole("button", { name: `Borrar ${nombre}` })]) {
        const caja = (await boton.boundingBox())!;
        expect.soft(Math.min(caja.width, caja.height), `botones de ${nombre} a ${ancho} px`).toBeGreaterThanOrEqual(28);
      }
      await renombrar.blur();
    }
  }
});

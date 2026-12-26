# Un solo avatar propio en la interfaz: ficha ODD

**Estado:** hecho (26-12-2026). Aprobado por `supervisor` en la primera ronda, sin hallazgos bloqueantes; el usuario vio el resultado y aceptó cerrar sin ejecutar las e2e. Commit `b0d9263`, sin integrar todavía en `main`. El merge y el despliegue quedan como pasos posteriores. Rama y worktree `feature/avatar-unico`, creados desde `main` en `da6bdf3`.

<!-- tablero: hecho -->

## Petición

Del 26-12-2026:

- «los dos avatares los encuentro redundantes, como suplirias esto?», con una captura de la esquina inferior izquierda de la app. En ella se ve el avatar propio dos veces: en el rail, sobre el botón de salir y la versión, y al lado, en el pie de la barra lateral del servidor, con presencia, nombre y rol.
- A la pregunta «¿Preparo la ficha y lo implemento con el engranaje y la tarjeta como enlace?»: «sí, prepara la ficha e impleméntalo con el engranaje».

## Resultado

Dentro de un servidor, el rail y el pie de la barra lateral ya no repiten el avatar propio. El rail muestra un engranaje que abre la configuración de usuario. La tarjeta del pie (avatar, presencia, nombre y rol) se queda y también abre la configuración al pulsarla.

## Decisiones

**Del usuario**

- En el rail, un icono de engranaje sustituye al avatar. Enlaza a `/settings`, con nombre accesible y `title` «Configuración de usuario». Sigue en todas las pantallas, sobre el botón Salir y la versión.
- La tarjeta del pie de la barra lateral pasa a ser un enlace a `/settings`.
- Engranaje en vez de icono de persona, sabiendo que dentro de un servidor habrá dos: el de «Ajustes» del servidor, arriba, y este.
- Descartado: quitar la tarjeta y dejar solo el avatar del rail, porque el nombre y el rol dejarían de estar a la vista.
- Cerrar la ficha sin ejecutar las e2e. Al preguntarle si le gustaba el resultado y si quería cerrar sin ellas o esperar: «ya lo vi, cierra la ficha sin las e2e».

**Por defecto**

- **Nombre accesible de la tarjeta:** `aria-label` «{nombre}, {rol}: abrir mi cuenta» y `title` «Abrir mi cuenta».
  - Incluye el nombre y el rol visibles.
  - No contiene «Configuración de usuario» ni «Ajustes». Las e2e buscan esos dos enlaces por subcadena y en modo estricto, así que una coincidencia doble las haría fallar.
  - «Mi cuenta» es la sección que abre `/settings`.
- **Texto oculto «Sesión de {nombre}»:** se mantiene en `.rail-user`. Los lectores de pantalla siguen sabiendo qué cuenta está abierta en todas las pantallas, y dos e2e dependen de él.
- **Aspecto del engranaje:** el mismo botón que Salir (40 px, `--bg-main`, `--muted`), con el texto en `--text` al pasar el ratón. En `/settings`, fondo de acento, como el servidor activo del rail.
- **Aspecto de la tarjeta:** igual que ahora, sin subrayado ni color de enlace. Al pasar el ratón, fondo `--surface-1` y el rol en `--muted`, porque `--dim` sobre ese fondo da 4,34:1 y no llega a AA. El rol de propietario conserva su color (9,61:1). El borde del punto de presencia toma el mismo fondo, para que no quede un aro oscuro.
- **Foco de la tarjeta:** el estilo global, pero con el contorno por dentro (`outline-offset: -2px`). `.sidebar` tiene `overflow: hidden` y recortaría el contorno exterior. Se decidió al implementar.
- **Clases:** `.rail-profile` pasa a `.rail-settings`, porque ya no es un perfil. `.avatar` se conserva: la usan la configuración de la cuenta, los participantes de voz y las pantallas de acceso.
- **Documentación:** se corrige la línea de `desktop/README.md` que dice que «el avatar del rail» abre la configuración. Es la única mención fuera de `web/` y de los planes antiguos, que no se tocan.
- **ODD:** es un solo incremento de presentación, con 3 archivos de código, todos en `web/`. No cambia auth ni permisos, y el nombre y el avatar propios ya se mostraban. La línea de `desktop/README.md` es solo documentación.

## Archivos afectados

Líneas después del cambio.

Código:

- `web/src/pages/AppLayout.tsx:121-123`: `SettingsIcon` en lugar de `Avatar`, y sus importaciones. El span oculto de la línea 124 no cambia.
- `web/src/pages/ServerView.tsx:103-116`: `SidebarProfile` pasa de `div` a `Link`.
- `web/src/styles.css`:
  - `:377-383`: `.rail-settings` comparte las reglas base de `.rail-logout`, con su propio hover y estado activo.
  - `:432-436`: estilos de enlace, hover y foco de `.sidebar-profile`. La variante móvil (`:864`) no cambia.
  - `:442`: borde del punto de presencia en hover.
  - Eliminadas las dos reglas de `.rail-profile`.

Pruebas:

- `web/src/pages/AppLayout.test.tsx:49-66`: el enlace contiene un icono, en `.rail-user` no hay avatar y el engranaje queda activo en `/settings/account` (prueba nueva).
- `web/src/pages/ServerView.test.tsx:88-100`: prueba nueva del enlace de la tarjeta.
- `web/e2e/perfil.spec.ts:122-153`: el avatar se comprueba en la tarjeta. Como la prueba empieza en `/settings/account`, donde no hay barra lateral de servidor, abre el servidor desde el rail, vuelve a la configuración pulsando la tarjeta, quita el avatar y abre otra vez el servidor.

Documentación:

- `desktop/README.md:183`: «el engranaje del rail abre esa página».

Sin cambios, pero dependen de esto:

- `web/src/components/icons.tsx:30`: `SettingsIcon` ya existe.
- `web/e2e/perfil.spec.ts:107`, `web/e2e/pantalla.spec.ts:346` y `web/e2e/ruido.spec.ts:88`: pulsan «Configuración de usuario» con un servidor abierto.
- `web/e2e/perfil.spec.ts:114` y `web/e2e/sesion.spec.ts:8`: buscan el nombre en `.rail-user`.
- `web/e2e/capturas.spec.ts:53` y `web/e2e/flujos.spec.ts:29`: pulsan «Ajustes».

## Fuera de alcance

- Mostrar el avatar propio en las pantallas sin barra lateral de servidor.
- Cambiar el icono o el texto de «Ajustes» del servidor.
- Un menú de usuario al pulsar la tarjeta.
- Cambios en `Avatar.tsx`, en la pila de avatares o en el cajón de miembros, donde el usuario sigue apareciendo como un miembro más.
- Dependencias nuevas y refactorizaciones.
- El despliegue: lo hace el usuario.

## Observaciones

- **Dónde deja de verse el avatar propio.** Inicio redirige al primer servidor si hay alguno (`web/src/pages/HomePage.tsx:9`), así que solo afecta a Inicio sin servidores, que ya saluda por el nombre, y a las páginas de ajustes. «Mi cuenta» muestra el avatar en su editor.
- **Número.** El 015 está en uso en el worktree `feature/recuperacion-por-correo`; por eso esta ficha es la 016.

## Criterios de aceptación

- [x] El rail muestra un engranaje en lugar del avatar, sobre Salir y la versión. Enlaza a `/settings`, con nombre accesible y `title` «Configuración de usuario».
- [x] En `/settings` y sus secciones, el engranaje aparece como activo y tiene `aria-current="page"`.
- [x] `.rail-user` conserva el texto oculto «Sesión de {nombre}», el botón «Salir» y la versión como último elemento.
- [x] La tarjeta del pie conserva avatar, presencia, nombre y rol, y es un enlace a `/settings` llamado «{nombre}, {rol}: abrir mi cuenta».
- [x] Con un servidor abierto hay un solo enlace que coincida por subcadena con «Configuración de usuario» y uno solo con «Ajustes».
- [x] La tarjeta no muestra subrayado ni color de enlace, un nombre largo se recorta con elipsis, y se distinguen el hover y el foco con teclado. También con ancho de móvil (menos de 40rem).
- [x] No quedan referencias a `.rail-profile` en `web/`, y `desktop/README.md` ya no menciona el avatar del rail.
- [x] Los únicos archivos de código modificados son los tres indicados, sin contar las pruebas.
- [x] `npm run lint`, `npm test` y `npm run build` pasan.
- [ ] Las e2e de `perfil.spec.ts` y `sesion.spec.ts` pasan. No se han ejecutado: el usuario aceptó cerrar sin ellas.

## Verificación

**Antes de implementar** (planificador): leyendo el código, las rutas y líneas citadas, los usos de `.avatar` y los contrastes, calculados con los colores de `styles.css`.

**Ejecutado por el implementador y repetido por el supervisor** (26-12-2026)

- `npm run lint`: correcto.
- `npm test`: 63 archivos y 749 pruebas pasadas.
- `npm run build`: correcto, con un aviso de chunk de más de 500 kB.
- `node .githooks/scan-leaks.mjs --all`: código 0.

**Ejecutado solo por el implementador**

- `npm ci`: correcto.
- Sin referencias a `rail-profile` en `web/`.
- Revisión visual en Chromium sin ventana, con Vite y la API simulada, a 1280x720 y 390x800:
  - Con un servidor abierto hay un solo enlace «Configuración de usuario» y uno solo «Ajustes».
  - En `/settings/account`, el engranaje tiene el fondo de acento y `aria-current="page"`.
  - La tarjeta no lleva subrayado, distingue hover y foco, recorta un nombre largo con elipsis y abre `/settings` con Intro.
  - En Inicio sin servidores se ve el engranaje.
  - Los clics de la e2e del avatar funcionan con la API simulada. Eso no equivale a ejecutar la e2e.

**Ejecutado solo por el supervisor**

- CSS compilado sobre HTML estático en Chromium, a 1280 y 390 px. En hover, el rol pasa de `--dim` a `--muted` y el de propietario conserva su color. El engranaje activo conserva el acento en hover. La elipsis y la variante móvil son correctas.
- Lectura de las e2e, sin ejecutarlas: no hay colisiones de nombres accesibles y la del avatar no puede pasar en falso.

**Retoque posterior a la revisión** (`styles.css:442`, por un hallazgo menor del supervisor)

- El implementador midió que el borde del punto de presencia coincide con el fondo en hover y no cambia en reposo. Repitió lint, pruebas (749), build y `scan-leaks` sin fallos.
- El supervisor no volvió a revisar esa línea. La sesión principal leyó el diff final y `git diff --check` no dio avisos.

**No verificado**

- Las pruebas e2e: `perfil`, `sesion`, `flujos`, `pantalla` y `ruido`. El stack local en marcha tenía el límite de peticiones activo y `AUTH_MODE=local`, y no se cambió porque lo usaba otra sesión (plan 015). El usuario aceptó cerrar sin ellas.
- Firefox, Safari, pantallas táctiles y la app de escritorio.

## Pasos del usuario

- [x] Ver el resultado.
- [x] Decidir sobre las e2e: se cierra sin ejecutarlas. Si se quieren pasar más adelante, con `RATE_LIMITING_ENABLED=false` en el stack local: `npm run test:e2e -- perfil.spec.ts sesion.spec.ts flujos.spec.ts` y, con LiveKit, `npm run test:e2e -- pantalla.spec.ts ruido.spec.ts`.
- [x] Hacer el commit: `b0d9263`.
- [ ] Paso posterior: integrar la rama en `main`.
- [ ] Paso posterior: desplegar la web.

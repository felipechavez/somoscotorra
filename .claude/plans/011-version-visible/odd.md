# Versión visible en todas las pantallas: ficha ODD

**Estado:** implementado y aprobado por `supervisor` (25-12-2026). Falta la revisión visual en la app real. Rama `feature/version-visible`, sin worktree.

<!-- tablero: revision -->

## Petición

- 21-12-2026: «la version de la aplicacion deberia estar en el sitio de forma sutil en todas las pantallas, anotalo para verlo mas tarde».
- 25-12-2026: «ok, veamos lo de la version, pero pondera y haz la documentación (SDD u ODD)».
- 25-12-2026, tras ver la propuesta: «si, crea la rama e implementalo».

## Resultado

La versión de Cotorra (`web/package.json`, que sube release-please) se ve de forma discreta en todas las pantallas estables:

- Acceso (entrada, registro, invitación) y páginas de Keycloak: en el pie, `© <año> Cotorra · vX.Y.Z`.
- App con sesión (inicio, chat, voz, transmisiones, configuración): `vX.Y.Z` al final del rail, debajo de «Salir».

## Decisiones

**Del usuario** (aceptó la propuesta con estas tres recomendaciones)

1. Sin versión en la transmisión a pantalla completa ni en los «Cargando…» transitorios.
2. Posición: pie en el acceso y en Keycloak; final del rail en la app.
3. En la app de escritorio basta la versión web. El ejecutable puede ir por detrás, así que el número mostrado es el de la web.

**Por defecto**

- Import nombrado, `import { version } from "../../package.json"`: Vite deja en el paquete solo ese campo. El import por defecto podría publicar la lista de dependencias. No hace falta cambiar la configuración de Vite ni los Dockerfile, que ya copian `web/` entero.
- Texto estático, sin enlace ni estilos en línea (CSP).
- Las pruebas comparan con la versión de `package.json`, sin número fijo, para que no fallen en cada release.
- Seguridad: mostrarla sin sesión apenas añade exposición. El JavaScript de la web ya se descarga sin sesión y `/desktop/latest.json` se sirve sin autenticación con la versión (`infra/Caddyfile:135-149`). No se muestra la versión de Keycloak ni la de otras dependencias.

## Archivos afectados

Entre paréntesis, las líneas después del cambio:

- `web/src/components/AuthLayout.tsx:32` (2, 33): pie del acceso. Lo reutiliza el tema de Keycloak (`web/idp-theme/src/login/Template.tsx:4,29`).
- `web/src/pages/AppLayout.tsx:120-138` (3, 139): bloque `.rail-user`.
- `web/src/styles.css` (380): regla nueva `.rail-version`.
- Pruebas: `web/src/components/AuthLayout.test.tsx` (30-33) y `web/src/pages/AppLayout.test.tsx` (73-80).

## Fuera de alcance

- Versión del ejecutable de escritorio en Configuración > Escritorio (toca `desktop/` y `web/`).
- Hash de commit, fecha de compilación, enlace al `CHANGELOG.md` y versión de la API.
- Pruebas e2e nuevas: es texto estático y las unitarias cubren los dos marcos.

## Criterios de aceptación

- [ ] El pie de `AuthLayout` muestra la versión de `web/package.json`, en acceso y en Keycloak. *La prueba unitaria pasa y el JS del tema contiene la versión; falta verlo en pantalla.*
- [ ] El final del rail muestra la misma versión en las pantallas con sesión. *La prueba unitaria pasa y se vio en una réplica estática; falta verlo en la app real.*
- [ ] No aparece en la transmisión a pantalla completa ni en los «Cargando…». *Según el código, solo la pintan `AuthLayout` y el rail; falta verlo en pantalla.*
- [x] Las pruebas de `AuthLayout` y `AppLayout` la comprueban sin número fijo.
- [x] El paquete compilado no incluye el resto de `package.json` (por ejemplo, la lista de dependencias).
- [x] Lint, pruebas y compilación de `web/` pasan, y el tema de Keycloak compila.

## Verificación

Resultados del 25-12-2026. Supervisor: APROBADO, sin hallazgos confirmados.

**Implementador y supervisor**

- `npm run lint`: código 0 (incluye la comprobación de tipos del tema).
- `npm test`: 63 archivos y 747 pruebas, 0 falladas.
- `npm run build`: código 0, con el aviso de fragmento mayor de 500 kB.
- `web/dist/assets/*.js`: `0.7.0` aparece una vez. No aparecen `devDependencies`, `release-please`, `somoscotorra-web`, `keycloakify`, `@testing-library`, `typescript-eslint`, `vitest` ni `test:e2e`.
- `node .githooks/scan-leaks.mjs --all`: código 0.

**Solo el implementador**

- `docker build -f infra/keycloak.Dockerfile .`: código 0. El JS del tema contiene `0.7.0`, sin el resto de `package.json`.

**Solo el supervisor**

- Réplica estática del rail con el CSS compilado, en Chromium sin interfaz (360x640, 900x600 y 1280x800; con 2 y 20 servidores): la versión se ve y no desborda. No es la app real.
- Contraste de `--dim` sobre `--bg-rail`, calculado: unos 5,2:1.
- Ninguna e2e existente depende del texto cambiado (por búsqueda, sin ejecutarlas).
- Que las pruebas nuevas fallarían sin el cambio lo dedujo del código, sin ejecutarlo.

**Sin comprobar**

- Revisión visual en la app real: pie del acceso, pie de una página de Keycloak y rail.
- Pruebas e2e: no ejecutadas.
- Sospecha menor sin reproducir: en ventanas de 640 px o menos, con muchos servidores y barra de desplazamiento clásica, una versión larga como `v10.10.10` podría recortarse.

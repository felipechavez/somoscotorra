# Ocultar el ojo nativo de Edge en las contraseñas: ficha ODD

**Estado:** hecho (25-12-2026). Aprobado por `supervisor` en la primera ronda, sin defectos; el usuario aceptó la regla global. Commit `6150eb0` y `main` integrada en la rama con el merge `88629b2`. El despliegue queda como paso posterior. Rama y worktree `feature/ocultar-ojo-nativo-edge`.

<!-- tablero: hecho -->

## Petición

Del 25-12-2026:

- «por que sigo viendo los dos "ojos" en la contraseña?», con una captura del inicio de sesión en la que el campo Contraseña muestra dos iconos de ojo.
- Tras explicarle la causa y proponerle el arreglo: «sí, añade la regla en el worktree».

## Resultado

En Edge y en la app de escritorio (WebView2), los campos de contraseña dejan de mostrar el ojo del navegador (`::-ms-reveal`). Donde la app tiene su propio botón, queda solo ese.

## Decisiones

**Del usuario**

- Añadir en el CSS global de `web/` la regla `input[type="password"]::-ms-reveal { display: none; }`, en este worktree.
- Dejarla para todos los campos de contraseña, también los que no tienen botón propio. A la pregunta «¿Dejo la regla para todos los campos de contraseña y doy la ficha por cerrada?»: «sí, déjala para todos y cierra la ficha».

**Por defecto**

- Va en la sección «3. Formularios» de `styles.css`, junto al botón propio, con un comentario de una línea que explique el motivo.
- Va como regla independiente: un navegador que no conozca `::-ms-reveal` descarta la regla entera, así que no se agrupa con otros selectores.
- Sin prueba automática nueva: jsdom no pinta ese control y las e2e usan Chromium, que no lo tiene. Se comprueba en Edge.
- Se trata como ODD: es solo presentación en un archivo de `web/`, sin tocar la lógica de autenticación.

## Archivos afectados

- `web/src/styles.css:179-180` (tras el merge con `main`): comentario y regla, entre `button.password-toggle:hover` y el bloque `.password-strength`.

Contexto, sin cambios:

- `web/src/components/PasswordInput.tsx:22-36`: botón propio.
- `web/src/main.tsx:7`: carga `styles.css` en la app.

## Fuera de alcance

- Añadir el botón propio a los campos que no lo tienen.
- Cambios en `PasswordInput.tsx`, en el tema de Keycloak o en `desktop/`.
- Añadir Edge a las pruebas e2e.
- El despliegue: lo hace el usuario.

## Observaciones

**Tema de Keycloak.** Queda cubierto sin tocar nada en `web/idp-theme/`:

- Carga el mismo CSS global (`web/idp-theme/src/main.tsx:4`), y `theme.css` no define nada sobre `::-ms-reveal`.
- Sus pantallas usan los componentes de la app. Tienen ojo propio la contraseña de inicio de sesión (`pages/Login.tsx:42`), la de registro (`pages/Register.tsx:30`) y la nueva (`pages/LoginUpdatePassword.tsx:24`). Las repeticiones no lo tienen (`Register.tsx:31`, `LoginUpdatePassword.tsx:25`).
- El tema se compila dentro de la imagen de Keycloak (`infra/keycloak.Dockerfile:3-13`). Producción está en modo `oidc`, así que su inicio de sesión no cambiará hasta reconstruir y desplegar esa imagen, además de la web.

**Campos sin botón propio.** Con la regla, en Edge ya no se puede ver lo escrito en ellos, igual que ahora en los navegadores sin ojo nativo:

- Repetir la contraseña en el registro (`web/src/pages/AuthPages.tsx:180`).
- Contraseña al cambiar el correo, contraseña actual y repetición (`web/src/account/AccountSection.tsx:168,231,233`).
- Borrado de la cuenta (`web/src/account/DangerZoneSection.tsx:94`).
- Contraseña del canal cifrado (`web/src/voice/PasswordDialog.tsx:43`).
- Las dos repeticiones del tema de Keycloak citadas arriba.

**Merge con `main`.** La rama partía de `a910d65`, anterior a `main`. El merge dio un conflicto en `styles.css`, porque `main` había cambiado la línea contigua, `.password-strength`. Se resolvió conservando el comentario y la regla nueva, seguidos del bloque de `main`. En ese archivo, la rama solo añade esas dos líneas respecto a `main`.

**Número.** Los planes 010 a 013 están en `feature/version-visible`; por eso esta ficha es la 014.

## Criterios de aceptación

- [x] `web/src/styles.css` contiene la regla, independiente y en la sección 3, y es el único archivo de código modificado.
- [x] El CSS que genera `npm run build` conserva `::-ms-reveal`.
- [x] En Edge, al escribir una contraseña en el inicio de sesión se ve un solo ojo, el propio, y sigue mostrando y ocultando el texto.
- [x] `npm run lint` y `npm test` pasan sin modificar pruebas.

## Verificación

**Antes de implementar** (planificador): en Edge 159 sin ventana y con una página mínima, la regla quita el ojo nativo.

**Ejecutado por implementador y supervisor** (25-12-2026, antes del merge)

- `npm run lint`: código 0.
- `npm test`: 54 archivos y 515 pruebas pasadas.
- `npm run build`: correcto; el CSS de `dist` contiene `input[type=password]::-ms-reveal{display:none}`.
- `node .githooks/scan-leaks.mjs --all`: código 0.

**Ejecutado solo por el supervisor** (antes del merge)

- App compilada en Edge 159 sin ventana, con la API simulada en modo `local`: sin la regla se ven dos ojos y con ella uno. El botón propio muestra y oculta el texto, y el foco sigue en el campo.
- Tema de Keycloak compilado con `vite build idp-theme`, sin generar el JAR: su CSS contiene la regla.
- La lista de campos sin botón propio es correcta y completa.

**Ejecutado por el implementador tras resolver el conflicto** (sin nueva revisión de `supervisor`)

- `npm ci`: 260 paquetes.
- `npm run lint`: código 0.
- `npm test`: 63 archivos y 745 pruebas pasadas.
- `npm run build`: correcto; el CSS contiene `::-ms-reveal`.
- `node .githooks/scan-leaks.mjs --all`: código 0.

**No verificado**

- La app de escritorio (WebView2).
- El tema dentro de un Keycloak real, incluido el JAR.
- Las páginas por defecto de Keycloakify (`DefaultPage`).
- Las pruebas e2e: no se ejecutaron.
- La app en Edge después del merge: la comprobación del supervisor es anterior y no se repitió.

## Pasos del usuario

- [x] Decidir sobre los campos sin botón propio: la regla se queda para todos.
- [x] Hacer el commit: `6150eb0`.
- [x] Actualizar la rama con `main`: merge `88629b2`, sin conflictos pendientes.
- [ ] Paso posterior: desplegar la web y la imagen de Keycloak. Hasta entonces, producción sigue mostrando los dos ojos en Edge.

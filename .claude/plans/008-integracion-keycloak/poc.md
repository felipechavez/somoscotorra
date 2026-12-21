# Integración de Keycloak: informe de la prueba de concepto

Documentos relacionados: [specs.md](specs.md) (RF-01) · [plan.md](plan.md) · [tasks.md](tasks.md)

Fecha: 2026-12-14. Solo en local, con usuarios y contraseñas ficticios y secretos generados al vuelo fuera del repositorio. No se ha tocado producción. Este informe está pendiente de la revisión del `supervisor` y del visto bueno del usuario (T-04).

## Resumen

| Id | Tema | Resultado |
|---|---|---|
| P1 | Versiones compatibles y páginas propias | Pasa |
| P2 | `/idp` por Vite y gateway, `iss` público y canal interno | Pasa |
| P3 | CSP mínima del tema | Pasa (exige `'unsafe-inline'`, no `'unsafe-eval'`) |
| P4 | Hashes de Identity v3 importados | **Pasa** (no bloquea la migración) |
| P5 | `regexPattern` y mensaje propio | Pasa |
| P6 | `displayName` en registro e id_token | Pasa |
| P7 | `prompt=create`, `kc_action`, `max_age=0` | Pasa |
| P8 | Cookies y app de escritorio | Cookies: pasa. **Escritorio: no verificado** |
| P9 | Admin API con cuenta de servicio | **Falla en una operación** (abrir o cerrar el registro); el resto pasa |
| P10 | RAM, arranque y healthcheck | Pasa en el equipo de desarrollo; VPS no verificado |
| P11 | Variables en el realm y reimportación | Pasa |
| P12 | Logs sin correos | **Falla con el nivel por defecto**; pasa silenciando dos categorías, ajuste que no está en el repositorio |

## Versiones

| Componente | Versión |
|---|---|
| Keycloak | 26.8.2 (Quarkus 3.40.1.1), `quay.io/keycloak/keycloak@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43` |
| Keycloakify | 11.16.5 (fijada exacta en `web/package.json`) |
| Vite / Node del tema | 8.4.1 / imagen `node:22-alpine` ya fijada en el repositorio |
| Java y Maven | OpenJDK 21.0.13.1 (`openjdk21-jdk-21.0.13.1_p2-r0`) y Apache Maven 3.10.1 (`maven-3.10.1-r0`), solo en la etapa `theme`. Los paquetes de Alpine **no están fijados**: otra construcción puede traer otras versiones |
| OpenID Connect de .NET | `Microsoft.AspNetCore.Authentication.OpenIdConnect` 10.0.16, solo en la app desechable |
| PostgreSQL | 17.6 (la del compose) |
| Docker / Compose | 29.9.2 / 5.6.1 |

## Entorno

Proyecto compose propio `cotorra-poc`, con puertos en `127.0.0.1` distintos de los habituales (Vite 15173, gateway 18080, API 18081, Keycloak 18090, PostgreSQL 15432) y un constructor `buildx` propio. Ficheros desechables en `<scratchpad>/poc`, un directorio temporal de la sesión fuera del repositorio (se pueden perder al limpiar el equipo).

```
C="docker compose -p cotorra-poc --env-file <scratchpad>/poc/.env -f infra/docker-compose.yml -f <scratchpad>/poc/override.yml --profile idp"
$C build keycloak api gateway oidcapp
$C up -d postgres redis minio keycloak-db-init keycloak api gateway oidcapp
```

- `override.yml` añade, **solo por entorno**, las rutas `/idp/realms/cotorra/{**}` y `/idp/resources/{**}` y el cluster `keycloak` del gateway, sin cambiar su código. Persistirlas es T-07.
- `vite.cjs` levanta el Vite de `web/` con el proxy de `/idp` y una CSP sustituible. Persistir el proxy es T-08.
- `oidcapp` es una app mínima con el manejador OIDC oficial, detrás del gateway en `/api/auth/oidc/*`.
- Scripts: `seed.mjs` (hashes), `admin.sh` + `admin.mjs` (Admin API por `http://keycloak:8080`), `flows.cjs`, `p4.cjs`, `one.cjs`, `csp.cjs` y `ram.cjs` (Chromium sin ventana de Playwright).

## Resultados

### P1. Versiones y páginas: pasa

`$C build keycloak` termina con `keycloak theme built` y `kc.sh build` sin errores (96 s en frío). `register.ftl`, `login.ftl`, `login-update-password.ftl` y `error.ftl` se pintan dentro de `AuthLayout`, con Bricolage Grotesque, JetBrains Mono e Instrument Sans servidas desde `/idp/resources/…` y el isotipo de `/images/` (ancho natural 128).

Son las **páginas por defecto de Keycloakify** dentro del marco de la app (con `doUseDefaultCss=false`), no las páginas propias definitivas: los campos se ven sin los estilos ni los componentes de `web/src/`. Eso es T-09.

### P2. Mismo origen y canal interno: pasa

`GET …/idp/realms/cotorra/.well-known/openid-configuration`:

| Por | `issuer` | `token_endpoint` y `jwks_uri` |
|---|---|---|
| Vite → gateway | `http://localhost:15173/idp/realms/cotorra` | públicos |
| `keycloak:8080` (interno) | el mismo, público | `http://keycloak:8080/idp/…` |

La app desechable completó el intercambio del código y validó el id_token usando solo el canal interno (`KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true`). Por el gateway dan 404 `/idp/admin/…`, `/idp/realms/master/…`, `/idp/health/ready` y `/idp/metrics`.

### P3. CSP: pasa

CSP probada (la de partida de RNF-02) sin violaciones en registro, login y cambio de contraseña:

```
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'
```

- Con `script-src 'self'`: violación `script-src-elem inline` y **la página queda en blanco** (el `kcContext` va en un script en línea que cambia en cada petición).
- Con `style-src 'self'`: una sola violación, del `<style>` fijo `div[data-kc-msg] { display: inline-block; }`; la página funciona. Se podría sustituir por un hash, sin probar.
- Ningún recurso externo ni necesidad de `'unsafe-eval'`.
- Keycloak envía su propia CSP (`frame-src 'self'; frame-ancestors 'self'; object-src 'none';`): Caddy debe quitarla, como prevé el plan.

### P4. Hashes de Identity v3: pasa

`seed.mjs` registra usuarios por `POST /api/auth/register` de la API real y lee `PasswordHash` de la base de la PoC (formato v3: PRF, iteraciones, sal de 16 bytes, clave de 32). Las variantes que .NET 10 ya no escribe se generan con el mismo formato y se validan antes contra `POST /api/auth/login` (200). `admin.sh import` los crea con `credentialData` `pbkdf2-sha512` o `pbkdf2-sha256` (201), y `p4.cjs` entra por el navegador.

| Caso | Contraseña errónea | Correcta | Credencial tras entrar | Segundo login |
|---|---|---|---|---|
| SHA-512 real, ASCII | rechazada | entra | `argon2` | entra |
| SHA-512 real, con ñ, € y emoji | rechazada | entra | `argon2` | entra |
| SHA-512 real, 128 caracteres | rechazada | entra | `argon2` | entra |
| SHA-256, 100 000 iteraciones | rechazada | entra | `argon2` | entra |
| SHA-256, 10 000 iteraciones | rechazada | entra | `argon2` | entra |
| Anterior a la política actual (solo minúsculas) | rechazada | entra | `argon2` | entra |

- Keycloak vuelve a hashear con Argon2 tras el primer login.
- El `createdDate` de la credencial **no cambia** con ese rehash, así que sirve de referencia para `--report-local-gaps` (RF-16). Que sí cambie cuando se cambia la contraseña **quedó verificado en T-31** (Keycloak 26.8.2, `reset-password` por la Admin API: `createdDate` posterior); ver las notas del incremento 4 de [tasks.md](tasks.md) para el resto de comprobaciones contra Keycloak real.
- Una contraseña que no cumple la política actual sigue entrando: la migración no obliga a cambiarla.

**Comprobado por el `supervisor`** (no en las ejecuciones de este informe): `PUT /users/{id}` con `credentials` sustituye la credencial tanto antes como después del rehash a Argon2, lo que sirve para `--sync` (RF-16).

Fuerza bruta: tras 5 fallos, la contraseña correcta se rechaza. No se esperó a comprobar el desbloqueo a los 15 min.

### P5. Política: pasa

`admin.sh vectors` (contraseña fijada por `reset-password`), frente a `passwordPolicy.ts` (con el máximo de 128) y al registro de la API:

| Vector | Unidades UTF-16 | Web | Identity | Keycloak |
|---|---|---|---|---|
| ASCII válida | 10 | sí | sí | sí |
| «ñ» como único símbolo | 10 | sí | sí | sí |
| «Ñ» como única mayúscula | 10 | no | no | no |
| Dígito no ASCII como único número | 10 | no | no | no |
| 9 caracteres | 9 | no | no | no |
| 128 caracteres | 128 | sí | sí | sí |
| 129 caracteres | 129 | no | no | no |
| Espacio como símbolo | 10 | sí | sí | sí |
| Sin mayúscula, minúscula, número o símbolo (4 casos) | 10 | no | no | no |
| Con emoji (9 puntos de código) | 10 | sí | sí | sí |

Los 13 vectores coinciden. El mensaje propio de `regexPattern` se pinta en el registro. Keycloakify evalúa los mensajes al construir el JAR, así que `i18n.ts` **repite el texto** de `PASSWORD_POLICY_ERROR` como literal: conviene una prueba que los compare (T-09). Además, Keycloakify deshabilita el botón en el cliente si la contraseña es demasiado corta.

### P6. `displayName`: pasa

El registro muestra el campo `displayName` («Nombre visible») y el id_token trae `display_name`. `cotorra_user_id` llega como claim en los usuarios que lo tienen. En la página por defecto, el nombre aparece **después** de las contraseñas.

### P7. Parámetros del flujo: pasa

- `prompt=create` abre `register.ftl`.
- Con sesión SSO viva y sin `max_age`, entra sin pedir nada.
- `max_age=0` pide la contraseña («Vuelva a autenticar para continuar»), mantiene el `sid` y da `auth_time` posterior al inicio del flujo.
- `kc_action=UPDATE_PASSWORD` vuelve con `kc_action_status=success`, o `cancelled` al cancelar.

### P8. Cookies y escritorio: cookies pasa, escritorio no verificado

- Correlación y nonce: `Lax`, `Path=/api/auth/oidc`, y sobreviven a la ida y vuelta.
- La cookie de refresh `Strict` (`Path=/api/auth`) emitida en el callback llega en la navegación siguiente y en el `fetch` posterior.
- **Escritorio: no verificado.** El portable publicado lleva la URL fijada al compilar, así que no puede apuntar a un entorno local; compilar uno abriría una ventana en el equipo del usuario. Por lectura del código (`desktop/src-tauri/src/origin.rs`, `AppOrigin::contains`), `/idp` en el mismo origen queda dentro de la ventana, pero no se ha ejecutado.
- **Las páginas de `/idp` tendrían el puente nativo.** La capacidad IPC cubre `{origen}/*` (`desktop/src-tauri/build.rs:76`, `origin.rs:121-123`), así que alcanza a `/idp`: `get_settings`, `set_settings`, `notify`, `set_tray_state`, `quit_app`, `get_pending_update`, `install_update` y la escucha de eventos. Un XSS en el tema o en Keycloak podría invocarlos, y la CSP de `/idp` admite `'unsafe-inline'` (P3). Es parte de la decisión D-01 y no se ha probado en el escritorio. Limitar la capacidad exigiría publicar una versión nueva del escritorio.

### P9. Admin API: falla en una operación

Con la cuenta de servicio `cotorra-admin` y solo `manage-users`, `view-users` y `query-users`, por `http://keycloak:8080/idp`:

| Operación | Resultado |
|---|---|
| Crear con credencial importada y atributos | 201 |
| Buscar por `cotorra_user_id` y por correo; listar (sin la cuenta de servicio) | 200 |
| Cambiar correo (`PUT` solo con `email`) | 204; el `username` lo sigue y los atributos se conservan |
| Correo duplicado | 409 |
| Listar sesiones y cerrar por `sid` | 200 y 204 (`sid` inexistente: 404) |
| Cerrar todas, deshabilitar, borrar | 204 (borrar otra vez: 404) |
| **`SetRegistrationAllowed`** (`PUT` del realm) | **403** |

- **Keycloak 26.8 exige el scope `kc-admin-api`**: sin él, la Admin API responde 401 aunque la cuenta tenga los roles. El realm se lo asigna a `cotorra-admin`.
- Cambiar el registro requiere `manage-realm` según la documentación de Keycloak (no probado aquí). Es una decisión (ver abajo).

### P10. Recursos y arranque: pasa en local

`node ram.cjs`, con `mem_limit: 1g` y `-Xmx768m`:

| Medida | Valor |
|---|---|
| Primer arranque (esquema e importación) | unos 29 s hasta `Bootstrap completed` |
| Reinicio: responde / `healthy` | 9,8 s / 11,8 s |
| Pico muestreado al arrancar | 594 MiB (muestreo con `docker stats`; puede haber picos mayores) |
| Reposo (60 s) | 595 MiB |
| Tras 20 inicios de sesión | 641 MiB; sin OOM ni reinicios |
| Imagen | 761 MB |
| Construcción en frío | 96 s en el equipo de desarrollo |

La imagen no tiene `curl` ni `wget`; el healthcheck con `/dev/tcp` de bash contra el puerto 9000 queda `healthy`. El tiempo de construcción en el VPS (RNF-05) **no está verificado**.

### P11. Importación del realm: pasa

`WEB_ORIGIN`, `OIDC_CLIENT_SECRET` e `IDP_ADMIN_CLIENT_SECRET` se sustituyen (el `redirectUri` queda con el origen real y los dos secretos autentican). Con el JSON cambiado y la imagen reconstruida: `Realm 'cotorra' already exists. Import skipped`, sin cambios. Los cambios posteriores del realm necesitan otro mecanismo (consola o Admin API).

`keycloak-db-init` termina con código 0 en ejecuciones repetidas sobre el mismo volumen.

### P12. Logs: falla por defecto

Con el nivel por defecto, las líneas con correo son `WARN` de **dos** categorías, siempre al incumplir la política con una contraseña en claro por la Admin API. No hay listeners de eventos (`eventsListeners: []`), y los logins correctos y fallidos, el bloqueo y el registro duplicado no escribieron ninguna.

| Categoría | Operación | Mensaje |
|---|---|---|
| `org.keycloak.services.resources.admin.UsersResource` (plural) | `POST /users` con `credentials` | `Password policy not met for user <correo>` |
| `org.keycloak.services.resources.admin.UserResource` | `PUT reset-password` | `Could not update password for user <correo>` |
| `org.keycloak.services.resources.admin.UserResource` | `PUT /users/{id}` con `credentials` | `Password policy not met for user <correo>` |

La primera versión de este informe solo recogía `UserResource`; el `supervisor` detectó `UsersResource`. La comprobación se repitió (contenedor recreado en cada ronda, con esas tres operaciones, un alta válida y un alta duplicada):

| `KC_LOG_LEVEL` | Líneas con `@` |
|---|---|
| por defecto (`info`) | 3 |
| solo `UserResource:error` | 1 (la de `UsersResource`) |
| `UserResource:error` y `UsersResource:error` | **0** |

Ajuste necesario:

```
KC_LOG_LEVEL=info,org.keycloak.services.resources.admin.UserResource:error,org.keycloak.services.resources.admin.UsersResource:error
```

- **No está en el repositorio: queda para el incremento 1** (compose local) y para el de producción (T-39).
- Oculta todos los `WARN` de esas dos clases, no solo los que llevan correo.
- La comprobación cubre las operaciones listadas, no todos los endpoints de la Admin API. Al actualizar Keycloak hay que repetirla.

## Otros hallazgos que cambian el diseño

1. **El tema necesita carpeta y `vite.config.ts` propios.** Keycloakify 11 solo lee un `vite.config.*` en la raíz del proyecto (`-p`), así que `web/vite.idp.config.ts` (plan y RF-04) no sirve: quedó `web/idp-theme/vite.config.ts`, con el código en `web/idp-theme/src/`.
2. **`redirect_uri` debe salir de la configuración.** El gateway no reenvía el `Host` y la API no procesa `X-Forwarded-Host`: la app desechable construía `http://oidcapp:8080/…` y Keycloak lo rechazó. Hay que fijar `ProtocolMessage.RedirectUri` en T-16.
3. **.NET 10 usa PAR por defecto** con Keycloak: la URL de autorización solo lleva `client_id` y `request_uri`, y no cumple el criterio de RF-07 (`code_challenge_method=S256` en la URL). Con PAR omitido, la URL sí lo lleva. Ambos funcionan.
4. **El manejador OIDC exige otro `SignInScheme`** aunque nunca inicie sesión. En la API el esquema por defecto es JwtBearer; que baste no está verificado.
5. **Consola de cuenta:** la ruta `/idp/realms/cotorra/{**}` la deja pasar. Deshabilitar solo `account-console` no basta (200); con `account` y `account-console` deshabilitados da 404. Así está en el realm.
6. **El bloqueo por fuerza bruta delata cuentas:** una cuenta bloqueada responde «La cuenta está temporalmente desactivada…», también con contraseña errónea, y un correo inexistente responde siempre «Usuario o contraseña incorrectos».

## Lo que queda en el repositorio

- `infra/keycloak.Dockerfile` y su `.dockerignore`, `infra/keycloak/init-db.sh` y `realm-cotorra.json` (borrador).
- `infra/docker-compose.yml`: `keycloak-db-init` y `keycloak` en el **perfil `idp`**, para que un `up` normal no cambie (RF-02 pide que arranquen sin perfil: se quita en el incremento 1). Sus variables van como `${VAR}`, así que Compose avisa de que no están definidas mientras falten en `infra/.env`.
- `infra/.env.example`: cuatro variables vacías.
- `web/idp-theme/` (esqueleto), `keycloakify` y el script `build:idp-theme` en `web/package.json`.
- `.gitattributes`: `infra/keycloak/*.sh` con LF (con CRLF el script falla en el contenedor).

No están hechos el proxy de Vite, las rutas del gateway, las páginas propias, las pruebas del tema ni la CI (incremento 1).

## Decisiones del usuario

1. **Puerta:** ¿se sigue con el incremento 1? P4 pasa, así que no hay que elegir alternativa de D-13.
2. **D-01 (`/idp` en el mismo origen):** confirmarlo, sabiendo que exige `'unsafe-inline'` en `script-src`, que en el escritorio las páginas de `/idp` tendrían los comandos del puente nativo (P8) y que el escritorio no está verificado.
3. **Escritorio (P8):** cuándo y cómo comprobarlo (compilar un portable de prueba contra el entorno local, o comprobarlo a mano antes del corte).
4. **Registro durante la transición (RF-16):** dar `manage-realm` a `cotorra-admin` (más privilegio en un secreto que tiene la API), o cerrar el registro a mano desde la consola.
5. **Mensaje de cuenta bloqueada:** igualarlo al de credenciales erróneas desde el tema (recomendado) o dejar el de Keycloak.
6. **PAR:** mantenerlo y ajustar el criterio de RF-07 (recomendado) o desactivarlo.

## Limpieza

La repetición de P12 usó otra vez el proyecto `cotorra-poc` y se limpió igual (incluida la imagen temporal `cotorra-poc-theme`).

Se eliminaron los contenedores, volúmenes, red e imágenes del proyecto `cotorra-poc`, el constructor `cotorra-poc-builder` y las imágenes descargadas para la prueba (`keycloak:26.8.2`, `moby/buildkit` y `node:22-alpine`); el Vite temporal está detenido. Los contenedores, volúmenes, redes e imágenes que ya existían siguen como estaban. Queda en el equipo `keycloakify` en `web/node_modules`.

## Ampliación por MFA (T-54)

Fecha: 2026-12-15. Keycloak 26.8.2 (la imagen de «Versiones»), en contenedores temporales locales y con usuarios ficticios.

**Resultado: sale bien. No cambia el diseño del plan; sí la forma del flujo del navegador.**

| Id | Resultado |
|---|---|
| P13 | `RECOVERY_CODES`, `WEB_AUTHN`, `PASSKEYS` y `STEP_UP_AUTHENTICATION` figuran como `DEFAULT` y activas en `/admin/serverinfo` (ninguna en vista previa). Páginas: `login-config-totp`, `login-otp`, `login-recovery-authn-code-config`, `login-recovery-authn-code-input`, `webauthn-register`, `webauthn-authenticate`, `webauthn-error` y `select-authenticator` |
| P14 | `acr` = `"2"` en el id_token tras el alta, al entrar, con la sesión SSO y tras `max_age=0`. No hace falta `amr` (no llega) |
| P15 | El QR carga con `img-src 'self' data:` y el resto de la CSP de P3, sin violaciones |
| P16 | Alta y uso de passkey como segundo factor en Chromium con el autenticador virtual, RP ID `localhost` |

También comprobado: un código de recuperación solo sirve una vez; tras 5 fallos del segundo factor se rechaza el código correcto; pedir `acr_values=1` o ninguno no evita el segundo factor; una cuenta creada por la Admin API sin segundo factor tiene que dar de alta TOTP; las acciones deshabilitadas no abren nada con `kc_action`.

Lo que hubo que ajustar en el realm (está en `realm-cotorra.json`):

- El alta obligatoria es un subflujo propio condicionado con `conditional-credential`. Con `conditional-sub-flow-executed`, Keycloak volvía a pedir la contraseña en bucle tras el código.
- El flujo del navegador no tiene un nivel «solo contraseña»: la contraseña y el segundo factor van en el mismo subflujo. Con dos niveles, un cliente sin `minimum.acr.value` (como `security-admin-console`) cambiaba la contraseña de una cuenta con TOTP usando solo la contraseña.
- La contraseña directa se deniega en todo el realm (`directGrantFlow`): con `admin-cli`, una cuenta sin segundo factor obtenía token.
- El registro lleva su propio subflujo de nivel 2: sin él, una cuenta nueva entraba sin segundo factor, y compartir el del navegador producía el mismo bucle.
- El cliente `cotorra-api` lleva `default.acr.values` y `minimum.acr.value` a 2.
- Los códigos de recuperación se piden tras el alta de TOTP con la opción `add-recovery-codes` de `CONFIGURE_TOTP`.


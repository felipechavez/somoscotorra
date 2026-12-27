# Recuperación de contraseña por correo: informe de la prueba de concepto

Documentos relacionados: [specs.md](specs.md) (RF-01) · [plan.md](plan.md) · [tasks.md](tasks.md)

Fecha: 2026-12-26 (T-01). Solo en local, con usuarios ficticios y secretos generados en ejecución fuera del repositorio. No se ha tocado producción ni se ha enviado correo a Internet. Pendiente de la revisión del `supervisor` y del visto bueno del usuario (T-02).

## Lo que hay que mirar antes de seguir

**Q1, Q2 y Q3 pasan con el diseño previsto**, así que la puerta no exige cambiar de enfoque. Pero hay cinco hallazgos que sí cambian el plan:

1. **Un solo `POST` permite enviar correos sin límite a la misma persona.** Repetir el `GET` de la página de recuperación en la misma sesión del navegador reenvía el correo: 40 correos en 1,1 s, sin credenciales. El límite previsto (D-09, solo `POST`) no lo frena (Q10).
2. **Con los logs actuales, Keycloak puede escribir la dirección** si el servidor SMTP la repite al rechazarla, como hacen muchos proveedores (Q6).
3. **Caddy escribe el valor de `key`** en su log de errores, en la URL y en `Referer`, y ese valor contiene el correo (Q6).
4. **El secreto de Compose tomado del entorno rompe el despliegue sin `SMTP_PASSWORD`**, en contra de RF-11 (Q8).
5. **`kc.sh bootstrap-admin` sin `--optimized` dentro del contenedor en marcha lo deja roto** al reiniciarlo (Q9).

Los cinco tienen salida probada o propuesta en «Ajustes propuestos al plan».

## Resumen

| Id | Pregunta | Resultado |
|---|---|---|
| Q1 | Segundo factor tras el enlace y antes de la contraseña | **Pasa** (TOTP, código de recuperación y passkey virtual) |
| Q2 | Denegar sin segundo factor, con mensaje propio | **Pasa** |
| Q3 | Nueva entrada tras cambiar | **Pasa** con `force-login=true`. Las sesiones anteriores siguen vivas |
| Q4 | Fuerza bruta en la recuperación | Cuenta: 5 fallos bloquean la cuenta 15 min |
| Q5 | Caducidad, un uso, analizador, otro navegador, cambio de correo | Pasa, con dos desvíos: un enlace anterior sin usar sigue valiendo y, con el enlace ya abierto, cambiar el correo no lo anula |
| Q6 | Logs en los fallos | **Falla** con la configuración actual (Keycloak y Caddy); hay ajuste probado |
| Q7 | Diferencia entre cuenta existente e inexistente | Misma respuesta; 7 ms de diferencia con SMTP sano y **10 s** con SMTP colgado |
| Q8 | Contraseña SMTP en el almacén | **Pasa**, con `--vault=file` al construir y `configs.content` |
| Q9 | Permiso de administrador en producción | **Pasa** con un contenedor aparte; sin parar Keycloak |
| Q10 | Tema de correo y rutas `POST` | Tema **pasa**; rutas anotadas; reenvío por `GET` |

## Versiones y entorno

| Componente | Versión |
|---|---|
| Keycloak | 26.8.2, `quay.io/keycloak/keycloak@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43` (la de `infra/keycloak.Dockerfile`) |
| Mailpit | `axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721` |
| Caddy | `livekit/caddyl4`, el digest de `infra/caddy.Dockerfile` (`caddy version`: v2.11.3) |
| PostgreSQL | 17.6-alpine, el digest del compose |
| Gateway | Construido desde `api/gateway.Dockerfile` de esta rama |
| Playwright / Chromium | 1.65.2 / 159, sin ventana |
| Docker Compose | v5.8.1 |

- Proyecto de compose `cotorra-poc015`, con puertos solo en `127.0.0.1`: Caddy 28000, Keycloak 28090, Mailpit 28025. Cadena: Caddy (HTTP, sin TLS) → gateway (`RateLimiting__Enabled=false`) → Keycloak.
- Realm importado desde `infra/keycloak/realm-cotorra.json`, con el mismo `KC_LOG_LEVEL` del compose salvo donde se indica.
- Tema construido con `infra/keycloak.Dockerfile` sobre una copia de `web/` a la que se añadió un `src/email/` desechable.
- La pantalla de entrada del tema aún no pinta «¿La olvidaste?» (T-10): se usó `url.loginResetCredentialsUrl` del `kcContext`.
- El flujo y el realm se configuraron con la Admin API REST desde un script desechable, **no con `kcadm.sh`** (este solo se usó en Q9).
- Los guiones eran desechables y estaban fuera del repositorio. En su revisión, el `supervisor` comprobó que arrancan desde cero.

## Flujo probado: identificadores y configuración

`cotorra reset credentials`: `providerId` `basic-flow`, `topLevel: true`. Subflujos también `basic-flow`.

| Orden | `providerId` o subflujo | Requisito | Configuración |
|---|---|---|---|
| 1 | `reset-credentials-choose-user` | `REQUIRED` | |
| 2 | `reset-credential-email` | `REQUIRED` | `force-login: "true"` (opciones `true`, `false`, `only-federated`; por defecto `only-federated`) |
| 3 | subflujo `cotorra reset second factor` | `CONDITIONAL` | |
| 3.1 | `conditional-user-configured` | `REQUIRED` | |
| 3.2 | `auth-otp-form` | `ALTERNATIVE` | |
| 3.3 | `webauthn-authenticator` | `ALTERNATIVE` | |
| 3.4 | `auth-recovery-authn-code-form` | `ALTERNATIVE` | |
| 4 | subflujo `cotorra reset no second factor` | `CONDITIONAL` | |
| 4.1 | `conditional-credential` | `REQUIRED` | Tipos de credencial `otp##webauthn##recovery-authn-codes` y `included` en `false` |
| 4.2 | `deny-access-authenticator` | `REQUIRED` | `denyErrorMessage`: el texto literal de RF-04 |
| 5 | `reset-password` | `REQUIRED` | |

No incluye `reset-otp`. `reset-password` no pide la contraseña dentro del flujo: añade la acción obligatoria `UPDATE_PASSWORD`, que se ejecuta después.

Campos del realm: `resetCredentialsFlow`, `resetPasswordAllowed: true`, `emailTheme: "cotorra"`, `actionTokenGeneratedByUserLifespan: 900`, `smtpServer` (`host`, `port`, `from`, `fromDisplayName`, `auth`, `user`, `password`, `ssl`, `starttls`). El atributo de realm `actionTokenGeneratedByUserLifespan.reset-credentials` también funciona y manda sobre el general (general 300 y atributo 120: `exp - iat` = 120); limita la duración a la recuperación sin tocar otros enlaces.

## Resultados

### Q1. Segundo factor antes de la contraseña: pasa

Pasos (`q123.mjs totp|codigo`, `q123b.mjs passkey|saltos`, `solocodigos.mjs`): alta real por el navegador (contraseña, TOTP y 12 códigos), pedir el enlace, abrirlo.

| Caso | Observado |
|---|---|
| Abrir el enlace | «Confirma que eres tú», con el formulario de TOTP; no hay campo de contraseña nueva |
| TOTP erróneo | «El código de autenticación no es válido»; credencial `password` sin cambios |
| Enviar `password-new` al formulario del TOTP | 200, sin cambios |
| `GET` directo a `required-action?execution=UPDATE_PASSWORD` antes del TOTP | «La página ha expirado»; sin campo de contraseña |
| TOTP correcto | Página de contraseña nueva; al guardar, la antigua deja de entrar y la nueva llega al segundo factor |
| Código de recuperación erróneo | «Código de autenticación de recuperación no válida»; sin cambios |
| Código de recuperación correcto («Probar de otra forma») | Contraseña cambiada; en la base quedan 11 códigos de 12 |
| Cuenta solo con códigos | Pide directamente el código |
| Cuenta solo con passkey (autenticador virtual por CDP) | «Usa tu passkey»; tras usarla, contraseña nueva y cambio correcto |

Credenciales antes y después: mismos identificadores y `createdDate` en `otp`, `webauthn` y `recovery-authn-codes`; solo cambia el `createdDate` de `password` (mismo identificador). Confirma la señal de RF-06 también para este camino.

**Consecuencia:** D-02 es viable sin extensiones.

### Q2. Denegación sin segundo factor: pasa

`q123.mjs sin2f`: cuenta creada por la Admin API solo con contraseña. Al pedirlo sale la respuesta normal y llega el correo. Al abrir el enlace: **401** con «Esta cuenta aún no tiene un segundo factor y no se puede recuperar por correo. Pide ayuda a un administrador.», sin formularios ni botones. Contraseña sin cambios, 0 sesiones, sin acciones obligatorias añadidas.

**Consecuencia:** se cumple D-03. La página es la de error del tema («Algo ha fallado»), sin enlace de vuelta.

### Q3. Nueva entrada: pasa con `force-login=true`

`q123.mjs totp|otro`, `q123b.mjs forcelogin|sso`. La recuperación se empezó siempre desde una petición OIDC real de `cotorra-api` con PKCE.

| `force-login` | Tras guardar la contraseña, mismo navegador | Sesión SSO |
|---|---|---|
| `true` | Página «Cuenta actualizada. Tu cuenta se ha actualizado.», sin `code` y **sin ningún enlace** | No se crea (0 sesiones; `prompt=none` da `login_required`) |
| `false` | Redirige a `/api/auth/oidc/callback` con `code`; `acr` **"1"** | Se crea |
| `only-federated` (por defecto) | Igual que `false` | Se crea |

- Con `true` y el enlace en **otro navegador** (sin cookies) el resultado es el mismo: se completa, sin `code` ni sesión.
- La entrada posterior con la contraseña nueva y TOTP da `acr` "2" y un `auth_time` nuevo.
- **Las sesiones SSO anteriores siguen vivas**, en otro navegador y en el mismo. En el mismo, `prompt=none` sigue devolviendo `code` con `acr` "2" y el `auth_time` **antiguo**. No aparece la casilla `logout-sessions`.
- Con sesión viva, abrir la recuperación no muestra el formulario: el `GET` envía ya el correo a la cuenta de la sesión.

**Consecuencia:** el script debe fijar `force-login=true` y `--check` comprobarlo. La comprobación de `auth_time` y el cierre de sesiones de RF-06 son necesarios, como prevé el plan.

### Q4. Fuerza bruta: los fallos cuentan

`q45.mjs q4`: tras 5 códigos TOTP erróneos en la recuperación, `attack-detection` marca `disabled: true`. A partir de ahí, el código correcto se rechaza como erróneo, con ese enlace y con uno nuevo, y la entrada normal responde «Usuario o contraseña incorrectos». Pedir el enlace sigue respondiendo igual.

**Consecuencia:** el segundo factor no se puede forzar a base de intentos. Quien controle el buzón puede bloquear la cuenta 15 min (ajustes del realm). No se esperó al desbloqueo ni se probó si completar una recuperación limpia el contador.

### Q5. Caducidad y uso del enlace

`q45.mjs q5|caducidad`, `q5b.mjs`.

| Caso | Observado |
|---|---|
| Duración | En el enlace real, `exp - iat` = **900 s**; el correo dice «15 minutos» |
| Enlace caducado (probado con 60 s), sin abrir | 400, «Acción expirada.», sin enlace para pedir otro |
| Abierto antes de caducar y usado después | Acepta el TOTP y muestra la contraseña nueva, pero al guardar: 400, «Acción caducada», **sin cambios** |
| Ya usado (mismo u otro navegador) | 400, «Acción caducada. Continúe con el inicio de sesión ahora.» (sin enlace que pulsar visible) |
| Dos pestañas con el mismo enlace | La primera cambia; la segunda recibe 400 y no cambia |
| `HEAD` y dos `GET` previos de un analizador | El enlace sigue sirviendo |
| Otro navegador | Funciona |
| Cambio de correo después del envío | 400, «Email no válido», sin formularios |
| **Enlace anterior, después de cambiar la contraseña con uno más nuevo** | **Sigue valiendo**: pide TOTP y permite cambiarla otra vez |
| Enlace enviado antes de un cambio de contraseña o un cierre de sesiones por administrador | Sigue pidiendo el TOTP (no se anula) |
| **Cambio de correo con el enlace ya abierto** (revisión del `supervisor`) | **Acepta el TOTP y cambia la contraseña** (desvío; sigue exigiendo el segundo factor) |
| Cuenta deshabilitada después del envío (revisión del `supervisor`) | 400, «La cuenta está desactivada» |

**Consecuencia:** RF-03 se cumple para el enlace usado y para el cambio de correo anterior a la apertura. Los demás enlaces pendientes, y el que ya estaba abierto al cambiar el correo, valen hasta caducar (con el segundo factor): riesgo acotado que conviene documentar.

### Q6. Logs: falla con la configuración actual

`q6.mjs`, `q6b.mjs`. Búsqueda de direcciones, del cuerpo del `key` y de `key=ey` en los logs de Keycloak, gateway y Caddy desde cada fallo.

| Fallo | Keycloak | Gateway | Caddy |
|---|---|---|---|
| SMTP parado o colgado | 2 `ERROR`, sin datos | nada | nada |
| Destinatario o remitente rechazado (texto genérico) | 2 `ERROR`, sin datos | nada | nada |
| **Destinatario rechazado con la dirección en la respuesta** (`550 5.1.1 <…>`) | **2 `ERROR` con la dirección** | nada | nada |
| Enlace con la firma alterada | nada | nada | nada |
| Gateway parado | nada | nada | **2 líneas con `key`** en `request.uri` y `request.headers.Referer` |
| Keycloak parado | nada | `warn` sin URL ni query | nada |
| Keycloak colgado y el cliente corta a los 3 s | nada | nada | nada |

Categorías exactas:

| Origen | Categoría | Nivel y mensaje |
|---|---|---|
| Keycloak | `org.keycloak.services` | `ERROR` `KC-SERVICES0029: Failed to send email` |
| Keycloak | `org.keycloak.services` | `ERROR` `KC-SERVICES0026: Failed to send password reset email` |
| Gateway | `Yarp.ReverseProxy.Forwarder.HttpForwarder[48]` | `warn`, sin query |
| Caddy | `http.log.error` | `error`, con la petición completa |

La dirección va dentro de la excepción (`exception.causedBy`), no en el mensaje. Ajustes probados, contra el rechazo con dirección:

| Ajuste en `keycloak` | Resultado |
|---|---|
| `KC_LOG_LEVEL` actual | 2 líneas con la dirección |
| Añadir `org.keycloak.services:off` | 0 líneas: se pierde también el aviso de que el envío falla, y todo lo de esa categoría y sus hijas |
| `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception` | Los 2 `ERROR` con su código y **sin la dirección**; `KC_LOG_LEVEL` no cambia |

El segundo ajuste quita las trazas de **todas** las excepciones, solo afecta a la salida JSON (la que usa el compose) y es una propiedad de Quarkus, no una opción de Keycloak: hay que repetir la prueba al actualizar.

Caddy, con este bloque global (validado y probado: `key=REDACTED` en la URL y en `Referer`, 0 apariciones del valor):

```
log default {
	format filter {
		request>uri query {
			replace key REDACTED
		}
		request>headers>Referer regexp key=[^&]+ key=REDACTED
		wrap json
	}
}
```

En su revisión, el `supervisor` comprobó además que el gateway no escribe `key` en ningún escenario probado, tampoco con Keycloak caído.

El `key` es un JWT firmado y sin cifrar con el claim `eml`: quien lea el log obtiene el correo, además del enlace. Caddy ya oculta `Cookie` por sí mismo. El enlace con la firma alterada no dejó ninguna línea en Keycloak, y el log completo del contenedor que había pasado antes por Q1 a Q5 (incluidos enlaces usados y caducados) no tenía ninguna dirección.

### Q7. Tiempo y respuesta: misma respuesta, tiempos distintos

`q7all.mjs`, `q7b.mjs`: tiempo del `POST` por el camino Caddy → gateway → Keycloak, en milisegundos, con los casos intercalados en orden aleatorio.

| SMTP | N | Existe: mediana (mín–máx) | No existe | Deshabilitada |
|---|---|---|---|---|
| Sano (Mailpit en la red local) | 30 | 34,2 (27,2–159,6) | 27,0 (20,9–39,4) | 23,5 (18,9–67,8) |
| Puerto cerrado | 30 | 27,5 (22,5–67,1) | 23,4 (19,8–37,8) | 20,3 (17,6–45,0) |
| Contenedor detenido | 20 | 26,9 (22,3–**10 053,7**) | 22,2 (19,2–61,4) | 21,0 (17,7–35,8) |
| Colgado (contenedor en pausa) | 20 | **10 033,6** (10 025,2–10 177,3) | 21,7 (17,5–99,2) | 19,3 (15,9–91,1) |

En los 12 grupos, la misma respuesta: 200, la página de entrada y «En breve deberías recibir un mensaje con más instrucciones». **También cuando el envío falla**: no hay página de error. Solo se envía correo a la cuenta que existe y está habilitada (30 correos en 90 peticiones).

**Consecuencia:** RNF-01 se cumple en código, página y texto. El tiempo delata cuentas, poco con el SMTP sano (aquí en la misma máquina; con un proveedor externo será mayor, **no medido**) y claramente si se cuelga (10 s). Un relé local lo evitaría. Quien pide el enlace no se entera de que falló.

### Q8. Contraseña SMTP en el almacén: pasa

- `KC_VAULT=file` solo en ejecución, con la imagen actual: Keycloak **no arranca** (código 2, `kc.vault` es opción de construcción). Hay que construir con `--vault=file`.
- Construida así, arranca sin `KC_VAULT_DIR` (sin almacén configurado).
- Archivo `cotorra_smtp-password` en `KC_VAULT_DIR`; en el realm, `password: "${vault.smtp-password}"`.
- Con Mailpit exigiendo autenticación, el correo **llega**. Control negativo (revisión del `supervisor`): con otra contraseña, el SMTP falla con 535.
- En `realm_smtp_config` y en la Admin API queda la referencia. La contraseña aparece 0 veces en `pg_dump`, en los logs de Keycloak y en `docker inspect` del contenedor.

Cómo crea Compose el archivo:

| Forma | Sin la variable | Variable vacía | Con valor |
|---|---|---|---|
| `secrets.<n>.environment` | `config` pasa, pero **`up` falla** | No se crea el archivo y Keycloak **no arranca** (falta el directorio); arranca si la imagen ya trae el directorio | Funciona (0444, root) |
| `configs.<n>.content: ${SMTP_PASSWORD:-}` | Arranca | Arranca | Funciona (0400, uid 1000) |

**Cambiar la contraseña no recrea Keycloak** (revisión del `supervisor`, Compose v5.8.1): con `configs.content`, `config --hash keycloak` da el mismo valor con dos contraseñas distintas y `up -d` conserva el ID del contenedor y el archivo anterior. Con `--force-recreate` sí cambia.

Con `configs.content` vacío, en la ruta aparece un directorio vacío en lugar del archivo; Keycloak arranca igual. `docker compose config` muestra el valor, como los demás secretos que hoy van por entorno.

**Consecuencia:** D-11 se mantiene. Probado con SMTP autenticado **sin TLS**.

### Q9. Administrador temporal: pasa, en un contenedor aparte

Dentro del contenedor en marcha (`docker exec`):

| Intento | Resultado |
|---|---|
| `bootstrap-admin service`, con o sin `--optimized` | Falla: `Driver does not support the provided URL` (no toma `kc.db`) |
| `--optimized` con `KC_DB=postgres` o `--db=postgres` | Sale con código 2: opciones de construcción distintas de las guardadas |
| Sin `--optimized`, `--db=postgres --vault=file` | Crea la cuenta, pero **reconstruye la imagen dentro del contenedor**: al reiniciarlo, `/idp/…` da **404** |

Lo que funciona, con Keycloak en marcha y sin conflicto de puertos (`q9.sh`):

```
docker compose run --rm --no-deps -T -e <VAR_DEL_SECRETO> \
  -e KC_DB=postgres -e KC_HEALTH_ENABLED=true -e KC_HTTP_RELATIVE_PATH=/idp -e KC_VAULT=file \
  keycloak bootstrap-admin service --optimized \
  --client-id=cotorra-recovery-tmp --client-secret:env=<VAR_DEL_SECRETO> --no-prompt
```

- Las cuatro variables `KC_*` deben coincidir con la construcción de la imagen (`infra/keycloak.Dockerfile`). En la PoC, `-e <VAR>` se pasó declarando la variable en un archivo de override.
- Después, en el contenedor en marcha: `KC_CLI_CLIENT_SECRET=… kcadm.sh config credentials --server http://localhost:8080/idp --realm master --client cotorra-recovery-tmp --config /tmp/…` (archivo con permisos 600); leer y actualizar el realm `cotorra` (también con `update -f -`) funcionó.
- Borrado: `kcadm.sh delete clients/<id> -r master` con la propia cuenta. Después, 401 y `invalid_client` al volver a entrar.
- El secreto va solo por entorno: ni en argumentos ni en la salida.
- El contenedor de un solo uso es una segunda JVM: en el VPS hay que contar con esa memoria (**no medido**).

### Q10. Tema de correo y rutas

**Tema: pasa.** Con `src/email/` (`theme.properties` con `parent=base`, `html/password-reset.ftl`, `text/password-reset.ftl`, `messages/messages_es.properties`), Keycloakify mete `theme/cotorra/email/` en el mismo JAR. Con `emailTheme: cotorra` llega `multipart/alternative`, con el asunto propio, remitente «Cotorra» y la duración formateada («15 minutos»).

**Rutas** (bajo `/idp/realms/cotorra/`; los `POST` llevan la query `session_code`, `execution`, `client_id`, `tab_id`, `client_data`):

| Paso | Método y ruta | Parámetros del cuerpo |
|---|---|---|
| Abrir la recuperación | `GET login-actions/reset-credentials` (`client_id`, `tab_id`, `client_data`) | |
| Pedir el enlace | `POST login-actions/reset-credentials` | `username` |
| Abrir el enlace | `GET login-actions/action-token` (`key`, `execution`, `client_id`, `tab_id`, `client_data`) | |
| TOTP | `POST login-actions/reset-credentials` | `otp` |
| Otro método | `POST login-actions/reset-credentials` | `tryAnotherWay`; luego `authenticationExecution` |
| Código de recuperación | `POST login-actions/reset-credentials` | `recoveryCodeInput` |
| Passkey | `POST login-actions/reset-credentials` | `clientDataJSON`, `authenticatorData`, `signature`, `credentialId`, `userHandle`, `error` |
| Contraseña nueva | `POST login-actions/required-action` (`execution=UPDATE_PASSWORD`) | `password-new`, `password-confirm` |

Una recuperación con TOTP son 2 `POST` a `reset-credentials`; con «Probar de otra forma» y código, 4. La contraseña va a `required-action`.

Variantes del `POST` de envío: con `/` final y con `reset%2Dcredentials` **llegan y envían**; en mayúsculas 404; con `;x=1` o `//` 400; a `login-actions/authenticate` no envía.

**Reenvío por `GET`** (`reenvio.mjs`), tras un único `POST`, con las mismas cookies:

| `GET` repetido 5 veces | Correos |
|---|---|
| `url.loginResetCredentialsUrl` de la entrada | 5 |
| `reset-credentials` con `client_id`, `tab_id`, `client_data` (sin `session_code` ni `execution`) | 5 |
| `reset-credentials` con `execution`, sin o con `session_code` | 0 («página expirada») |
| `login-actions/authenticate` | 0 |
| El enlace de la página que sigue al envío | 0 |
| 40 seguidos a la primera | **40 en 1,1 s** |

Todos van a la persona cuyo correo se escribió, y cada uno lleva un enlace válido. El único freno sería el límite global (600 por minuto e IP).

**Ajuste 1 simulado** (revisión del `supervisor`): gateway real, todos los métodos, 10 cada 900 s, configurado por variables de entorno.

- 1 `POST` y 40 `GET`: 9 correos y 32 respuestas 429.
- Comparten cupo, y también reenvían, la ruta con `/` final, `reset%2Dcredentials` y `login%2Dactions`.
- No envían: mayúsculas (404), `;x=1` y `//` (400), `HEAD`, `forgot-credentials`, `auth` ni `restart`.
- Un recorrido completo gasta 3 peticiones con TOTP, 4 con un código erróneo y 5 con código de recuperación.
- Con `resetPasswordAllowed=false` no sale ningún correo, ni por `GET` ni por `POST`.

## Ajustes propuestos al plan

No se han editado `intent.md`, `specs.md` ni `plan.md`.

1. **RNF-02, D-09 y T-08:** el límite de la recuperación debe contar **todos los métodos** de `login-actions/reset-credentials`, también con `/` final y codificada. Cambia el criterio «Los `GET` … no se ven afectados» y la prueba «los `GET` no cuentan». Con 10 cada 15 min, un recorrido completo gasta 3 peticiones con TOTP, 4 con un código erróneo y 5 con código de recuperación (simulación del `supervisor`, Q10). Sigue sin haber límite por cuenta. Conviene revisar también si la ruta global basta para el reenvío desde varias IP.
2. **RNF-03 y T-06:** añadir a `keycloak`, en los dos compose, `QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS=exception` (recomendado) o `org.keycloak.services:off`. Decide el usuario: se pierden las trazas o el aviso de fallo.
3. **T-06, `infra/Caddyfile`:** Q6 lo exige. Bloque `log default` de Q6, con `Referer` incluido.
4. **D-11, RF-11, T-06, T-13 y plan.md (incremento 5, paso 3):** usar `configs.content` con `${SMTP_PASSWORD:-}`, no `secrets.environment`, y añadir `KC_VAULT_DIR` a `keycloak` en los dos compose. `infra/keycloak.Dockerfile` necesita `--vault=file`. Al cambiar la contraseña hay que ejecutar `docker compose up -d --force-recreate keycloak`: `up -d` no la aplica, y tampoco un despliegue (`infra/deploy.sh:146` usa `up -d --build`), así que tras rotarla los correos fallarían mientras la persona ve el mensaje de éxito. Debe constar en T-06, en la guía (T-13) y en el paso 3 del incremento 5. Comprobar la versión de Compose del VPS.
5. **T-07, T-13 y plan.md (incremento 5, paso 4):** el permiso temporal se obtiene con `docker compose run` y las variables de construcción; advertir en la guía que **nunca** se ejecute `kc.sh bootstrap-admin` dentro del contenedor en marcha.
6. **T-07:** `force-login=true` obligatorio y comprobado por `--check`; valorar `actionTokenGeneratedByUserLifespan.reset-credentials` en lugar del valor general.
7. **RF-03 y T-10:** las páginas de enlace caducado, usado y denegado no ofrecen ningún enlace («ofrece pedir otro» no se cumple solo); hay que añadirlo en `Error.tsx` o donde corresponda, además de `Info.tsx`.
8. **T-10:** el mensaje de «fallo de envío» de `i18n.ts` no llegaría a mostrarse: Keycloak responde éxito aunque falle.
9. **Riesgos de plan.md:** añadir que los enlaces anteriores sin usar siguen valiendo hasta caducar; que, con el enlace ya abierto, cambiar el correo de la cuenta no lo anula (se acepta el TOTP y cambia la contraseña; riesgo acotado por los 15 minutos y el segundo factor, como pide `specs.md:39`); que desde el buzón se puede bloquear la cuenta 15 min; y que el tiempo delata cuentas si el SMTP se cuelga (opción: relé local).

## Sin comprobar

- Passkey con dispositivo real, y passkey rechazada o cancelada.
- SMTP con TLS o STARTTLS, y cualquier proveedor real.
- La espera de 15 minutos reales (se comprobó el valor del enlace y la caducidad con 60 s).
- Qué hace Keycloak si el realm referencia el almacén y falta el archivo.
- El flujo creado con `kcadm.sh`, el límite definitivo del gateway (T-08; solo se simuló), el cierre de sesiones de la API, el escritorio, Firefox y Safari.
- El VPS: versión de Compose, memoria del contenedor de un solo uso y salida SMTP.

## Lo que queda en el repositorio y limpieza

Solo `poc.md` y `tasks.md` de esta carpeta. Se eliminaron los contenedores, la red y el volumen de `cotorra-poc015` y los `.env` desechables. Quedan en el equipo las imágenes locales `cotorra-poc015-keycloak` (`novault`, `vault`, `vaultdir`) y `cotorra-poc015-gateway`, y las descargadas `axllent/mailpit:v1.35.1` y `node:22-alpine`. Los contenedores `somoscotorra-*` no se tocaron y siguen en marcha.

`node .githooks/scan-leaks.mjs --all`: sin hallazgos (2026-12-26).

## Notas posteriores (27-12-2026)

Los resultados de arriba no se han cambiado. Lo que se supo después, en el incremento 2:

- La activación usará la Admin API REST, como en esta prueba, desde un comando de la API ([intent.md](intent.md), D-27). El punto «El flujo creado con `kcadm.sh`» de «Sin comprobar» deja de hacer falta. El comando de Q9 para la cuenta temporal sigue valiendo.
- Un enlace de 900 s sigue sirviendo con el plazo de entrada en 600 s (comprobado a los 615, 640, 862 y 870 s).
- Actualizar un paso del flujo sin `priority` la deja en 0, y en PostgreSQL el orden de los pasos deja de estar garantizado. Con H2 no se nota.
- El límite definitivo del gateway está comprobado (T-08).

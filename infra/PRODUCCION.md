# Despliegue en producción (un VPS)

Stack de `infra/docker-compose.prod.yml`: Caddy (TLS automático y proxy), gateway (puerta de entrada de la API), API,
PostgreSQL, Redis, MinIO y LiveKit, y, desde el plan 008, Keycloak (inicio de sesión) en un perfil que está apagado hasta
el corte (sección «Keycloak»). Cadena de peticiones de la API: Caddy → gateway → API. Es independiente del compose de desarrollo.

## Requisitos

- Un VPS Linux con Docker y el plugin de Compose, e IP pública fija.
- Cuatro registros DNS **A** hacia esa IP (los nombres son tuyos; los de abajo son ejemplos):

| Variable | Ejemplo | Uso |
|---|---|---|
| `APP_DOMAIN` | `chat.example.com` | Cliente web y API (mismo origen) |
| `LIVEKIT_DOMAIN` | `lk.example.com` | Señalización de LiveKit (`wss`) |
| `TURN_DOMAIN` | `turn.example.com` | TURN/TLS para redes restrictivas |
| `S3_DOMAIN` | `files.example.com` | URL prefirmadas de los adjuntos (MinIO) |

Los DNS deben resolver antes del primer arranque: Caddy pide los certificados a Let's Encrypt (HTTP-01 por el 80). La recuperación de
contraseña por correo, opcional, necesita además un proveedor SMTP y sus registros SPF, DKIM y DMARC (ver su sección).

## Firewall

Abre solo estos puertos del VPS:

| Puerto | Protocolo | Servicio |
|---|---|---|
| 80 | TCP | Caddy (retos ACME y redirección a HTTPS) |
| 443 | TCP | Caddy: web, API, LiveKit y TURN/TLS (por SNI) |
| 7881 | TCP | LiveKit RTC (alternativa por TCP) |
| 7882 | UDP | LiveKit RTC (medios) |
| 3478 | UDP | TURN/UDP |

La consola de administración de Keycloak (`127.0.0.1:8090`, solo con el perfil `idp`) escucha solo en loopback y **no se abre en el
firewall**: se alcanza por túnel SSH (sección «Keycloak»).

El RTC usa **un solo puerto UDP** (7882) en lugar de un rango: así Docker no publica miles de puertos. Gateway,
API, PostgreSQL, Redis y MinIO no se publican; el rango de relevo de TURN (30000-40000) tampoco hace falta, porque el
par del relevo es el propio LiveKit.

## Configuración

```
cp infra/env.prod.example infra/.env
```

Rellena los dominios y los secretos (`openssl rand -hex 32` para cada uno). `LIVEKIT_API_KEY` debe ser alfanumérica
y `LIVEKIT_API_SECRET` y `JWT_SIGNING_KEY` necesitan 32 caracteres o más. `infra/.env` no se versiona. Cookie segura
y límite de peticiones van fijos a `true` en el compose.

Keycloak (opcional, perfil `idp`): las variables `KEYCLOAK_*`, `OIDC_CLIENT_SECRET`, `IDP_ADMIN_CLIENT_SECRET`, `AUTH_MODE` y
`COMPOSE_PROFILES` de `infra/env.prod.example` se dejan vacías o comentadas hasta el corte; ver «Keycloak» y «Transición a Keycloak y vuelta
atrás». Un `infra/.env` anterior a Keycloak sigue valiendo tal cual.

Opcionales: los límites de los sonidos por servidor, `SOUNDS_MAX_PER_SERVER` (24), `RATE_LIMITING_SOUND_PLAY_PERMIT_LIMIT`
y `RATE_LIMITING_SOUND_PLAY_WINDOW_SECONDS` (5 pulsaciones por persona cada 10 s) y `SOUNDS_CHANNEL_PLAY_PERMIT_LIMIT` y
`SOUNDS_CHANNEL_PLAY_WINDOW_SECONDS` (10 por canal de voz cada 10 s). Sin definirlas o vacías valen esos valores; uno que no sea
un entero positivo impide que la API arranque. Ver [docs/referencia.md](../docs/referencia.md) («Sonidos (API)»).

Opcional: `COTORRA_DESKTOP_DIR` (ruta absoluta en el host) es el directorio de las releases de la app de escritorio; ver
«Cliente de escritorio: releases del auto-update». Por defecto, `infra/desktop-releases/` (ignorado por git; Docker lo crea vacío
si no existe).

La subred de Docker es `172.29.240.0/24`, con dos IP fijas: Caddy en `172.29.240.2` (la única en la que confía el
gateway para `X-Forwarded-For`) y el gateway en `172.29.240.3` (la única en la que confía la API). Si choca con otra red
del servidor, cámbiala en el compose: hay que tocar la subred, `ipv4_address` de Caddy y del gateway y los dos
`ForwardedHeaders__KnownProxies__0` (el del gateway apunta a Caddy y el de la API, al gateway) y, si usas Keycloak,
`KC_PROXY_TRUSTED_ADDRESSES` (la IP del gateway).

IP real del cliente (la usa el límite de peticiones por IP): en el 443, layer4 de Caddy decide por SNI. El tráfico
del dominio TURN va a LiveKit sin más. El resto se reenvía por loopback al Caddy HTTP (puerto interno 5443)
anteponiendo PROXY protocol v2 con la IP del cliente, que el Caddy HTTP solo acepta desde `127.0.0.1`. El Caddy HTTP
la escribe en `X-Forwarded-For`; el gateway, que confía solo en esa IP de Caddy (`172.29.240.2`), la aplica antes de su
limitador y la reenvía a la API como único valor de `X-Forwarded-For`; la API, que confía solo en el gateway
(`172.29.240.3`), la aplica antes del suyo. Sin PROXY protocol, o si se rompe cualquier eslabón de la cadena (otra IP
de Caddy o del gateway, un `KnownProxies__0` equivocado), todos los clientes parecerían la IP de un proxy y
**compartirían un único contador** (el de `/api/auth` y el global): los usuarios se bloquearían unos a otros. Tras tocar
la red o los `KnownProxies`, comprueba la IP real (ver «Comprobaciones»). El puerto 80 se publica directamente y ya ve
la IP real.

## Despliegue y actualización

```
docker compose -f infra/docker-compose.prod.yml up -d --build      # primer arranque
git pull && docker compose -f infra/docker-compose.prod.yml up -d --build   # actualizar
docker compose -f infra/docker-compose.prod.yml ps
docker compose -f infra/docker-compose.prod.yml logs -f caddy
```

La API aplica las migraciones al arrancar. No uses `down -v` en producción: borra los datos.

**Antes de desplegar la versión con la recuperación de contraseña**, lee «Antes de desplegar» y «Desplegar» en «Recuperación de contraseña
por correo»: exige Compose 2.23.1 o posterior, activa el cierre de sesiones y hay que entrar una vez justo después.

Con el despliegue automático activado (abajo) el clon queda en un tag (*detached HEAD*), así que `git pull` ya no sirve:
para actualizar a mano, `git fetch --tags && git checkout X.Y.Z` y el mismo `up -d --build`.

## Despliegue automático al publicar una release

**Antes de publicar la release que trae la recuperación de contraseña**, comprueba Compose (2.23.1 o posterior) en el VPS y, tras el
despliegue, entra una vez: activa el cierre de sesiones (sección «Recuperación de contraseña por correo»).

Opcional. Al publicar una release (no en cada push a `main`), el job `deploy` de `.github/workflows/release.yml` entra por
SSH al VPS y ejecuta `infra/deploy.sh`, que:

1. Recibe la versión, el portable y `latest.json`, y los valida antes de tocar nada.
2. Descarga el tag y se niega a seguir si el clon tiene cambios en archivos versionados o commits que el tag no contiene
   (una versión posterior, o `main` por delante de la release).
3. Hace una copia de seguridad con `infra/backup.sh`; si falla, no despliega.
4. Hace `checkout` de exactamente ese tag y ejecuta `up -d --build --wait` (hasta 10 minutos para que todo esté sano; el
   tiempo de compilación va aparte). Desde el `checkout` termina aunque se corte la sesión SSH o se cancele el job.
5. Solo si todo está sano, copia el portable y **al final** `latest.json` a `COTORRA_DESKTOP_DIR`.

La salida de compose no llega a los logs de GitHub (visibles para cualquiera si el repositorio es público): queda en el VPS,
en `.git/cotorra-deploy-X.Y.Z.log` dentro del clon. En Actions se ven los pasos del script y la salida de la copia previa
(rutas del servidor y tamaño de la copia).

No toca `infra/.env`, las copias ni los volúmenes. Con Keycloak sin activar (sin `COMPOSE_PROFILES=idp` en `infra/.env`), publicar una release
con el plan 008 **no crea Keycloak ni cambia el modo de la API** (`local`): solo se recrean la API y el gateway, con variables nuevas que `local` no
usa. La copia previa la hace el `backup.sh` del clon antes del `checkout` (la versión anterior) y no incluye Keycloak. Una vez activado el perfil,
`deploy.sh` también construye y levanta Keycloak, y las copias incluyen su base. No reinicia los contenedores cuyo único cambio sea un archivo montado
(`infra/livekit.prod.yaml`, `infra/prometheus.yml`), igual que el `up` manual: reinícialos tú
(`docker compose -f infra/docker-compose.prod.yml restart livekit`). El perfil `observabilidad` no se actualiza.

### Qué riesgo asumes

- **Pertenecer al grupo `docker` equivale a ser root** en el servidor: quien controle ese usuario puede montar `/` en un
  contenedor. No es un usuario con pocos privilegios.
- La clave SSH del despliegue no da una shell: `restrict` y `command=` solo permiten ejecutar el script. Quien la robe puede,
  aun así, desplegar un tag que ya exista (no anterior al desplegado) y **reemplazar el portable y `latest.json`**. El updater
  rechaza lo que no vaya firmado, pero quien descargue el `.exe` a mano desde `/desktop/` no comprueba ninguna firma.
- El despliegue ejecuta lo que diga el tag (`docker-compose.prod.yml`, Dockerfiles). **Quien pueda publicar en la rama
  `release`, mover tags o cambiar el workflow puede ejecutar código como root en el VPS**: protege la rama `release` y los tags
  (Settings > Rules) y la cuenta de GitHub con 2FA.

### Preparación (una sola vez)

El stack tiene que estar ya en marcha (la copia previa lo necesita). En los ejemplos, el usuario es `cotorra-deploy` y el
clon está en `/srv/somoscotorra`; pon las rutas reales. Los comandos son para Debian/Ubuntu.

El clon no puede tener cambios en archivos versionados (`git status`): si cambiaste algo en el servidor, como la subred del
compose, súbelo al repositorio o el despliegue se negará. Tampoco puede tener commits que la release no vaya a contener: si
lo actualizas con `git pull` sobre `main`, no traigas commits posteriores al paso de `main` a `release` que vas a publicar
(ver «El clon tiene commits que la versión no contiene»).

**1. Usuario.** Sin contraseña, con shell (el comando forzado se ejecuta con ella) y en el grupo `docker`:

```
sudo adduser --disabled-password --gecos "" cotorra-deploy
sudo usermod -aG docker cotorra-deploy
```

**2. Permisos.** El usuario debe ser dueño del clon (incluidos `infra/.env` y el directorio de releases) y del directorio de
copias. El clon no puede estar dentro de `/root` ni de un directorio personal que no pueda leer; si lo está, muévelo (el
nombre del proyecto de Compose es fijo, así que los volúmenes se conservan) y ejecuta un `up -d` desde la ruta nueva.

```
sudo mkdir -p /srv/somoscotorra/infra/desktop-releases /var/backups/somoscotorra
sudo chown -R cotorra-deploy: /srv/somoscotorra /var/backups/somoscotorra
```

Si usas `COTORRA_DESKTOP_DIR` o `BACKUP_DIR` propios, aplica lo mismo a esas rutas. Pasa también el cron de copias a
`sudo crontab -u cotorra-deploy -e` (y quítalo del usuario anterior). Ese usuario no puede crear archivos en `/var/log`:
crea antes el log con `sudo touch /var/log/somoscotorra-backup.log && sudo chown cotorra-deploy: /var/log/somoscotorra-backup.log`.
Desde ahora, los comandos manuales de git, compose y copias de esta guía se ejecutan como ese usuario
(`sudo -u cotorra-deploy -H bash`); con otro, git se queja de *dubious ownership*.

El usuario tiene que poder hacer `git fetch` sin preguntar nada:

```
sudo -u cotorra-deploy -H git -C /srv/somoscotorra fetch --tags
```

Si el repositorio es privado, ese `fetch` por HTTPS falla (el script no puede preguntar la contraseña): dale una *deploy
key* de GitHub **de solo lectura** propia (distinta de la del paso 4) y pasa `origin` a SSH.

```
sudo -u cotorra-deploy -H ssh-keygen -t ed25519 -N "" -C cotorra-fetch -f /home/cotorra-deploy/.ssh/id_ed25519
sudo cat /home/cotorra-deploy/.ssh/id_ed25519.pub   # GitHub: repositorio > Settings > Deploy keys, sin «Allow write access»
sudo -u cotorra-deploy -H git -C /srv/somoscotorra remote set-url origin git@github.com:PROPIETARIO/somoscotorra.git
sudo -u cotorra-deploy -H git -C /srv/somoscotorra fetch --tags
```

El primer `fetch` pide confirmar la clave de `github.com`: compárala con las huellas que publica GitHub antes de aceptar.

**3. Script.** Se instala fuera del clon y propiedad de root (desde un clon que ya tenga `infra/deploy.sh`):

```
sudo install -D -m 755 -o root -g root /srv/somoscotorra/infra/deploy.sh /usr/local/lib/cotorra/deploy.sh
```

El checkout no actualiza esa copia. Cuando `infra/deploy.sh` cambie, el log del despliegue lo avisa: revisa el cambio y
repite el `install`.

**4. Clave SSH del despliegue.** En tu equipo, fuera del repositorio y sin contraseña (el job no puede teclearla):

```
ssh-keygen -t ed25519 -N "" -C github-actions-deploy -f RUTA_FUERA_DEL_REPO/cotorra-deploy
```

En el VPS, añade **una sola línea** a `/home/cotorra-deploy/.ssh/authorized_keys` con el contenido del `.pub` tras las
restricciones:

```
restrict,command="/bin/bash /usr/local/lib/cotorra/deploy.sh /srv/somoscotorra" ssh-ed25519 CLAVE_PUBLICA_DEL_PUB github-actions-deploy
```

```
sudo install -d -m 700 -o cotorra-deploy -g cotorra-deploy /home/cotorra-deploy/.ssh
sudo nano /home/cotorra-deploy/.ssh/authorized_keys
sudo chown cotorra-deploy: /home/cotorra-deploy/.ssh/authorized_keys
sudo chmod 600 /home/cotorra-deploy/.ssh/authorized_keys
```

Prueba desde tu equipo: `ssh -i RUTA_FUERA_DEL_REPO/cotorra-deploy cotorra-deploy@IP_DEL_VPS hola` debe responder
«versión no válida» (y nunca abrir una shell). Si tu `sshd_config` usa `AllowUsers` o `AllowGroups`, añade el usuario. El
puerto SSH tiene que ser alcanzable desde los runners de GitHub, que no tienen IP fija.

**5. `known_hosts`.** Toma la clave del servidor **desde el propio servidor** (consola o sesión en la que ya confías), no con
`ssh-keyscan` a ciegas: `cat /etc/ssh/ssh_host_ed25519_key.pub`. La línea del secret es el host tal como lo pondrás en
`DEPLOY_SSH_HOST`, seguido del tipo y la clave:

```
vps.example.com ssh-ed25519 CLAVE_DEL_SERVIDOR
[vps.example.com]:2222 ssh-ed25519 CLAVE_DEL_SERVIDOR     # si el puerto no es 22
```

**6. GitHub.** En el entorno `release` (Settings > Environments, limitado a la rama `release`), crea estos secrets:

| Secret | Contenido |
|---|---|
| `DEPLOY_SSH_KEY` | La clave privada completa (con las líneas `BEGIN` y `END`) |
| `DEPLOY_SSH_KNOWN_HOSTS` | La línea del paso 5 |
| `DEPLOY_SSH_HOST` | Nombre o IP del VPS, igual que en `known_hosts` |
| `DEPLOY_SSH_USER` | `cotorra-deploy` |
| `DEPLOY_SSH_PORT` | `22` o el que uses |

Después borra la clave privada de tu equipo (o guárdala en un gestor de secretos). Por último, en Settings > Secrets and
variables > Actions > Variables, crea la variable **de repositorio** (no de entorno) `COTORRA_DEPLOY_ENABLED` con valor
`true`. Sin ella, el job se salta y la release sale en verde; para desactivar el despliegue, bórrala.

El workflow se ejecuta desde la rama `release`: tiene que incluir este job (llévalo desde `main` como en cualquier release).

### Si falla

El job queda en rojo y el mensaje dice en qué paso. Corrige la causa y usa **Re-run failed jobs** (disponible 30 días).
Activar la variable no despliega releases anteriores: un job saltado no se repite.

| Falla | Estado del servidor |
|---|---|
| Validación, cambios locales, commits no contenidos, `git fetch` o copia | Sin cambios |
| `up` (build o servicios no sanos) | El clon queda en el tag nuevo y los contenedores pueden estar a medias. El escritorio no se ha publicado |

Los logs no salen a GitHub: míralos en el VPS, el de compose en `.git/cotorra-deploy-X.Y.Z.log` y los de los servicios con
`docker compose -f infra/docker-compose.prod.yml logs --since 15m api`. Las compilaciones sucesivas ocupan disco: libéralo
de vez en cuando con `docker image prune` y `docker builder prune`.

Si se cortó la sesión SSH o se canceló el job, el despliegue puede haber seguido: en ese log, cada intento que llegó al
`checkout` empieza con `INICIO` y termina con `RESULTADO: correcto` (portable y `latest.json` publicados) o `RESULTADO:
fallido` (un error o una interrupción, como un apagado ordenado; `latest.json` no se ha actualizado). Si al último
`INICIO` no le sigue un `RESULTADO`, sigue en marcha o se interrumpió sin poder anotarlo (corte de corriente, `kill -9`).

### El clon tiene commits que la versión no contiene

El script solo avanza: lo que hay en el clon tiene que estar dentro del tag. Falla así si repites el job de una versión
anterior a la desplegada (para eso, «Volver atrás») o si el clon está en `main` por delante de la release, por ejemplo tras
un `git pull` con commits posteriores al paso de `main` a `release`, o posterior a traer `release` de vuelta. Mira qué
sobra, como `cotorra-deploy`:

```
git fetch --tags
git log --oneline X.Y.Z..HEAD
```

- **Sobra código que quieres conservar:** no toques el servidor. Publica otra versión que lo incluya (`main` a `release`,
  como siempre) y su despliegue pasará. Con `release-please-config.json` solo generan release `feat`, `fix`, `perf` y los
  cambios incompatibles (`!` o `BREAKING CHANGE`); el resto, incluido `revert`, no la genera por sí solo.
- **Lo que sobra es prescindible** (por ejemplo, solo el merge que trae `release` a `main`, o documentación): comprueba que
  no lleve migraciones (`git diff --stat X.Y.Z...HEAD -- api`, con tres puntos: lo que `HEAD` añade respecto al tag),
  ejecuta `./infra/backup.sh` y **anota la copia de su línea `Copia creada:`**: es la que hay que restaurar si después
  quieres volver atrás. Luego haz `git checkout X.Y.Z` y usa **Re-run failed jobs** (el job avisará de que el clon ya
  estaba en la versión; su copia no sustituye a la anotada). Si lleva migraciones ya aplicadas, usa la opción anterior.

### Volver atrás

El script no baja de versión (se niega si el tag no contiene lo que hay en el clon, también al repetir un job antiguo): se
hace a mano en el VPS, como `cotorra-deploy`.

```
git checkout X.Y.Z                                                  # la versión anterior
docker compose -f infra/docker-compose.prod.yml up -d --build --wait
```

Con la recuperación de contraseña por correo activada, apágala antes de volver a una versión sin ella (sección «Recuperación de
contraseña por correo»).

Las migraciones **no se deshacen**. Si la versión fallida cambió el esquema, restaura además la copia hecha antes del
**primer intento** de desplegar esa versión: `./infra/restore.sh <copia>` (ver «Copias de seguridad y restauración»). Cada
ejecución, también cada «Re-run failed jobs», hace una copia nueva, y las posteriores al primer intento pueden incluir ya la
migración a medias: **no uses sin más la más reciente**. En Actions, abre el primer intento del job y busca la línea
`Copia creada:` (un reintento lo avisa en su log). Si antes hiciste el `checkout` a mano («El clon tiene commits que la
versión no contiene»), la buena es la copia que anotaste entonces. La retención (`BACKUP_RETENTION_DAYS`) acaba
borrándola. Se pierde lo escrito después de esa copia. El escritorio no baja de versión: publica una versión mayor con la
corrección. La forma más limpia de volver atrás suele ser esa: un `fix` y una release nueva (un commit `revert:` solo no
la genera).

## Comprobaciones

- `https://APP_DOMAIN/health` responde `{"status":"healthy"}`.
- `https://APP_DOMAIN/api/livekit/webhook` responde 404 desde fuera (LiveKit lo llama directamente a `http://api:8080`
  por la red interna, sin pasar por el gateway; el gateway y Caddy también lo responden 404).
- `/healthz` no es alcanzable desde fuera: Caddy solo reenvía `/api/*`, `/hubs/*` y `/health`, así que
  `https://APP_DOMAIN/healthz` cae en la alternativa SPA y devuelve el `index.html` del cliente, no el estado del
  gateway. `/healthz` es el healthcheck interno del gateway y solo lo consulta Docker. `https://APP_DOMAIN/health` sí
  llega a la API (a través del gateway).
- IP real por la cadena: `docker compose -f infra/docker-compose.prod.yml ps` con `gateway` y `api` sanos y, desde dos
  redes distintas, repetir peticiones a `https://APP_DOMAIN/api/auth/login` (con credenciales falsas) hasta el 429: el
  bloqueo de una red no debe afectar a la otra.
- Voz: entra a un canal de voz desde dos redes distintas.
- TURN/TLS: `openssl s_client -connect TURN_DOMAIN:443 -servername TURN_DOMAIN` completa el handshake con un
  certificado válido. En una llamada desde una red que bloquee UDP, `chrome://webrtc-internals` debe mostrar
  candidatos `relay` (las credenciales TURN las genera LiveKit al conectar).
- Adjuntos: sube un archivo desde el cliente (comprueba `S3_DOMAIN` y el CORS).
- Keycloak (solo con el perfil `idp`): `https://APP_DOMAIN/idp/realms/cotorra/.well-known/openid-configuration` responde 200 con el `issuer` público;
  `/idp/admin/`, `/idp/realms/master` y `/idp/realms/cotorra/account` dan 404; una página de `/idp` lleva **una sola** cabecera `Content-Security-Policy`
  (la de `/idp`) y una ruta de la app, la de la app; `sudo ss -ltn | grep 8090` solo muestra `127.0.0.1:8090`. Sin el perfil, `/idp` y `/idp/` dan 404 y `/idp/realms/cotorra/...` y `/idp/resources/...` dan 502; ninguna expone nada y todo lo demás no cambia.

## Logs

Todos los servicios usan el driver `json-file` de Docker con rotación (10 MB x 5 archivos por contenedor, ancla
`x-logging` del compose): los logs no llenan el disco. La API y el gateway escriben en consola en **JSON**, una línea por evento
(`Timestamp` en UTC, `LogLevel`, `Category`, `Message` y `State` con los argumentos), configurado por variables de
entorno del compose (`Logging__Console__FormatterName=json`). El log de peticiones de Hosting sigue desactivado
porque la URL del hub lleva el JWT; los logs de la API identifican a los usuarios por ID y no incluyen correos,
contraseñas, tokens ni contenido de mensajes. El gateway aplica la misma regla a Hosting y a YARP (Warning fijo: YARP
registra a nivel Information la URL de destino con la query, que en el hub lleva el JWT); sus errores de reenvío
(destino caído, tiempo agotado) siguen apareciendo como Warning, sin la query. No registra cabeceras ni cuerpos.

```
docker compose -f infra/docker-compose.prod.yml logs -f gateway
docker compose -f infra/docker-compose.prod.yml logs --no-log-prefix gateway | jq -c .
docker compose -f infra/docker-compose.prod.yml logs -f api
docker compose -f infra/docker-compose.prod.yml logs --since 1h api | grep '"LogLevel":"Error"'
docker compose -f infra/docker-compose.prod.yml logs --no-log-prefix api | jq -c 'select(.LogLevel == "Warning" or .LogLevel == "Error")'
```

Al arrancar, el runtime puede escribir alguna línea que no es JSON (p. ej. aviso de `libgssapi_krb5` de Npgsql): ignórala.

## Métricas (perfil `observabilidad`)

La API y el gateway sirven `/metrics` (formato Prometheus) **solo por el puerto interno 9464** (`Metrics__Enabled`, `Metrics__Port`
y `ASPNETCORE_HTTP_PORTS=8080;9464` en el compose). Ese puerto no se publica y Caddy solo apunta al 8080; además la
API responde 404 a `/metrics` por el 8080 y Caddy lo responde 404 en `APP_DOMAIN`. LiveKit expone el suyo en el
puerto interno 6789 (`prometheus.port`), tampoco publicado. Sin `Metrics__Enabled` la API no expone métricas
(es el valor por defecto fuera de este compose). La API
se niega a arrancar si `Metrics__Port` coincide con un puerto público (`Metrics__PublicPorts`, por defecto `8080`).

Prometheus tiene un job por servicio (`api:9464`, `gateway:9464` y `livekit:6789`, en `infra/prometheus.yml`).
Prometheus (retención 15 días o 5 GB) y Grafana no arrancan por defecto. Para activarlos, define
`GRAFANA_ADMIN_PASSWORD` en `infra/.env` (compose no permite exigir una variable solo si el perfil está activo:
si la dejas vacía, el contenedor de Grafana se niega a arrancar) y ejecuta:

```
docker compose -f infra/docker-compose.prod.yml --profile observabilidad up -d
docker compose -f infra/docker-compose.prod.yml --profile observabilidad down      # pararlos (sin -v)
```

Con el perfil activo, los comandos `up`/`down`/`ps`/`logs` del compose deben llevar también `--profile observabilidad`
para incluir a Prometheus y Grafana. Un `up` sin el perfil no los toca; un `down` sin él no los baja.

Prometheus no publica puertos. Grafana solo escucha en `127.0.0.1:3000` del VPS: entra con un túnel SSH y abre
`http://localhost:3000` (usuario `admin`, contraseña `GRAFANA_ADMIN_PASSWORD`). El datasource de Prometheus ya está
provisionado (`infra/grafana/provisioning/`); no hay dashboards incluidos.

`GRAFANA_ADMIN_PASSWORD` solo se aplica al **crear** el volumen `grafana-data` (primer arranque): cambiarla después en
`infra/.env` no cambia la contraseña real. Para cambiarla, ejecuta en el contenedor (la contraseña por stdin, para que
no aparezca en `ps` ni en el historial) y actualiza también `infra/.env` para que no quede desfasada:

```
printf '%s' 'NUEVA_CONTRASEÑA' | docker compose -f infra/docker-compose.prod.yml --profile observabilidad exec -T grafana grafana cli admin reset-admin-password --password-from-stdin
```

```
ssh -L 3000:127.0.0.1:3000 usuario@IP_DEL_VPS
```

Para consultar el estado de los targets sin Grafana:
`docker compose -f infra/docker-compose.prod.yml --profile observabilidad exec prometheus wget -qO- http://127.0.0.1:9090/api/v1/targets`.

Métricas disponibles (el nombre en Prometheus lleva `_` en lugar de `.`; las que dependen de un evento, como el límite de peticiones o SignalR, aparecen tras el primero):

| Origen | Ejemplos |
|---|---|
| API, peticiones HTTP | `http_server_request_duration_seconds` (por método, código y plantilla de ruta), `http_server_active_requests` |
| API, Kestrel y SignalR | `kestrel_active_connections`, `kestrel_connection_duration_seconds`, `signalr_server_active_connections`, `signalr_server_connection_duration_seconds` |
| API, límite de peticiones | `aspnetcore_rate_limiting_requests_total` (resultado y política), `aspnetcore_rate_limiting_active_request_leases` |
| API, runtime de .NET | `dotnet_gc_*`, `dotnet_process_memory_working_set_bytes`, `dotnet_thread_pool_*`, `dotnet_exceptions_total` |
| API, HTTP saliente | `http_client_*` (hacia LiveKit y MinIO; la etiqueta de IP es la del servicio interno, nunca la de un cliente) |
| Gateway | `http_server_request_duration_seconds` (con `http_route` = plantilla de la ruta de YARP, p. ej. `/api/{**catch-all}`), `aspnetcore_rate_limiting_requests_total` (límite global), `kestrel_*`, `http_client_*` (hacia la API) y `dotnet_*` |
| LiveKit | `livekit_*` (salas, participantes, paquetes, bytes, etc.) |

Las etiquetas no llevan IDs de usuario ni IP de clientes, y la ruta es la plantilla (`/api/servers/{serverId}`), no la URL.

## Gateway

El gateway (`api/src/SomosCotorra.Gateway`, YARP) es la puerta de entrada de la API: reenvía `/api/*`, `/hubs/*` (SignalR,
incluidos WebSockets) y `/health`, y responde 404 a todo lo demás (incluido `/api/livekit/webhook`). No recibe ningún
secreto y no toca la autenticación: el JWT y las cookies llegan intactos a la API.

- **Límite global por IP:** 600 peticiones por ventana de 60 s y por IP de cliente (`RateLimiting__GlobalPermitLimit` y
  `RateLimiting__GlobalWindowSeconds`; ajustables en el servicio `gateway` del compose). El exceso recibe 429 con el
  mismo ProblemDetails que la API. Se activa con `RateLimiting__Enabled`, fijo a `true` en producción (en local sigue
  `RATE_LIMITING_ENABLED`, que también desactiva el de la API). `/healthz` queda fuera del límite. Los límites de la API
  (`auth` por IP y los de por usuario) no cambian.
- **Errores del destino:** si la API no responde, 502 («Servicio no disponible»); si agota el tiempo, 504. Durante
  `restore.sh` (la API está parada) el gateway sigue sano (su healthcheck es `/healthz`) y responde 502 a `/api`, `/hubs`
  y `/health`; al volver la API, vuelve todo.
- **Métricas:** `gateway:9464/metrics` (job `gateway`), solo por el puerto interno.
- **Escalado:** hay una sola instancia de la API y una del gateway. Varias instancias de la API (afinidad de sesión de
  SignalR, contadores de límite compartidos) quedan fuera de alcance: los contadores del gateway son por instancia.
- **Cloudflare u otro CDN delante:** el CDN no sirve para los medios: LiveKit y TURN necesitan llegar directamente al
  VPS, así que deja `LIVEKIT_DOMAIN` y `TURN_DOMAIN` en **DNS only** (sin proxy). Si además se proxifica `APP_DOMAIN`,
  el gateway vería la IP del CDN en lugar de la del cliente (la cadena de IP de confianza de esta guía no lo cubre) y
  habría que adaptarla; esa configuración no está probada.

## Keycloak

Keycloak (el inicio de sesión de la app, plan 008) corre en el mismo VPS, en el **mismo origen** que la web: `https://APP_DOMAIN/idp`.
Cadena: Caddy → gateway → Keycloak (el gateway solo reenvía `/idp/realms/cotorra/*` y `/idp/resources/*`; el resto de `/idp` da 404).
Usa el PostgreSQL existente con su propia base y rol (`keycloak`), y la imagen `infra/keycloak.Dockerfile` (Keycloak con el tema de
Cotorra, construida en el VPS).

**Está apagado hasta el corte.** Sus servicios (`keycloak-db-init` y `keycloak`) están en el perfil de compose `idp`. Con el
`infra/.env` actual de producción (sin las variables de Keycloak ni `COMPOSE_PROFILES`), `up` no crea ni toca nada de Keycloak, la API
sigue en modo `local` (`AUTH_MODE` por defecto) y `deploy.sh` funciona igual que antes. Lo único que cambia al publicar esta versión es
que los contenedores de la API y el gateway se recrean con variables nuevas que, en modo `local`, la API no lee. Keycloak solo arranca
cuando añades `COMPOSE_PROFILES=idp` a `infra/.env` (paso 2 de «Transición a Keycloak y vuelta atrás»); a partir de entonces
`deploy.sh` también lo levanta y lo construye en cada release.

### Variables (`infra/env.prod.example`)

| Variable | Para qué |
|---|---|
| `COMPOSE_PROFILES=idp` | Activa Keycloak. Déjala comentada hasta el corte |
| `KEYCLOAK_DB_PASSWORD` | Contraseña del rol `keycloak` de PostgreSQL |
| `KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD` | Administrador **temporal** de la consola (solo se usa en el primer arranque) |
| `OIDC_CLIENT_SECRET` | Secreto del cliente `cotorra-api` (la API) |
| `IDP_ADMIN_CLIENT_SECRET` | Secreto de la cuenta de servicio `cotorra-admin` (la API, por la Admin API) |
| `AUTH_MODE` | `local` (por defecto), `dual` u `oidc` |

Genera los cuatro secretos con `openssl rand -hex 32`. Ninguno puede quedar vacío con el perfil activo (`keycloak-db-init` falla y
Keycloak no arranca). Los secretos de los clientes se **fijan al importar el realm** (la primera vez): cambiarlos después en `infra/.env` sin
cambiarlos también en el realm (consola) rompe el inicio de sesión. El resto sale de `APP_DOMAIN` y está fijo en el compose: `KC_HOSTNAME`,
el origen del realm, el RP ID de las passkeys, `Oidc__DeleteOrphans=true` (decisión 20) y `KC_PROXY_TRUSTED_ADDRESSES=172.29.240.3` (solo se
confía en las cabeceras `X-Forwarded-*` del gateway; es la IP fija del gateway).

### Primer arranque y realm

El realm `cotorra` se importa **solo la primera vez** (`infra/keycloak/realm-cotorra.json`, con `registrationAllowed: false`: las cuentas las crea
la API con una invitación). Cambiar el JSON después no cambia el realm ya importado.

El primer arranque construye la imagen de Keycloak (Node y Maven para el tema, más la propia imagen), que es lo más lento del `up`. `deploy.sh`
espera hasta 600 s a que todo esté sano y la construcción no cuenta si ya está hecha. Como la activación de Keycloak se hace **a mano** (no por
`deploy.sh`), construye antes la imagen para no depender de ese plazo:

```
docker compose -f infra/docker-compose.prod.yml --profile idp build keycloak
```

Medidas (no son del VPS): en un equipo de desarrollo, construcción en frío de la imagen de Keycloak 96 s; con las capas en caché,
`up -d --build --wait` con Keycloak completo, 43 s; Keycloak sano a los ~10 s de un reinicio y a los ~30 s del primer arranque (esquema e
importación). **La construcción en frío en el VPS no se ha medido**: anota el tiempo al hacerla.

Comprobaciones tras activar el perfil:

```
docker compose -f infra/docker-compose.prod.yml ps                    # keycloak (healthy); keycloak-db-init, Exited (0)
curl -s https://APP_DOMAIN/idp/realms/cotorra/.well-known/openid-configuration | head -c 150     # "issuer":"https://APP_DOMAIN/idp/realms/cotorra"
curl -s -o /dev/null -w '%{http_code}\n' https://APP_DOMAIN/idp/admin/                           # 404
curl -s -o /dev/null -w '%{http_code}\n' https://APP_DOMAIN/idp/realms/master                    # 404
sudo ss -ltn | grep 8090                                                                         # solo 127.0.0.1:8090
```

### Administración: solo por túnel SSH

La consola de administración **no se publica**. Keycloak escucha en `127.0.0.1:8090` del VPS (solo loopback) y Caddy responde 404 a
`/idp/admin`, `/idp/realms/master`, la consola de cuenta y el registro de clientes. Para administrar, desde tu equipo:

```
ssh -L 8090:127.0.0.1:8090 <usuario>@<vps>
```

y abre `http://127.0.0.1:8090/idp/admin/` mientras el túnel esté abierto. Ciérralo al terminar. Si el puerto 8090 de tu equipo está ocupado,
usa otro, **pero** `KC_HOSTNAME_ADMIN` del compose es `http://127.0.0.1:8090/idp`: con otro puerto local la consola redirige mal.

**Una sola vez, tras el primer arranque** (si no, la consola se queda en «Timeout when waiting for 3rd party check iframe message»: el realm `master`
usa la dirección pública, que Caddy y el gateway bloquean a propósito). En el VPS:

```
docker compose -f infra/docker-compose.prod.yml exec keycloak bash -c '
  /opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080/idp --realm master \
    --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" --config /tmp/kcadm.config >/dev/null &&
  /opt/keycloak/bin/kcadm.sh update realms/master -s attributes.frontendUrl=http://127.0.0.1:8090/idp --config /tmp/kcadm.config
  rm -f /tmp/kcadm.config'
```

El ajuste se guarda en la base de Keycloak (lo recoge la copia de seguridad). Comprobado en el ensayo con la consola real.

**MFA del administrador y sustitución del administrador inicial (D-40).** El administrador de `KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD` es temporal y no
tiene segundo factor. Antes del corte, por el túnel y en el realm `master`:

1. *Authentication > Required actions*: marca «Configure OTP» como **Set as default action** (todo usuario nuevo de `master` tendrá que activarlo).
2. *Users > Add user*: tu administrador (nombre de usuario propio, no `admin`), con «Required user actions: Configure OTP».
3. En ese usuario, *Credentials > Set password* (no temporal) y *Role mapping > Assign role*: el rol de realm `admin`.
4. Cierra sesión, entra con el usuario nuevo, activa la app de autenticación y **guarda los códigos de recuperación**.
5. Solo entonces, borra el usuario temporal `admin` (*Users > admin > Delete*). No se recrea mientras exista otro administrador.

Los nombres de menú son los de Keycloak 26 en inglés y pueden variar; esta secuencia (MFA del administrador) **no se ha ejecutado** en el ensayo,
solo el resto de la consola. Si pierdes ese administrador sin otro respaldo, la recuperación es una operación de servidor (parar Keycloak y
recrear el bootstrap): no la dejes para después, guarda sus códigos.

### Cerrar el registro de un realm ya importado

Un realm ya importado con el registro abierto (por ejemplo, de un ensayo) **sigue abierto**: Keycloak no vuelve a leer el JSON. Compruébalo y ciérralo
por el túnel: realm `cotorra` > *Realm settings* > pestaña *Login* > apaga «User registration». Comprobado en el ensayo con la consola real (el
interruptor pasó de activo a inactivo y `registrationAllowed` quedó en `false`). Alternativa: borrar la base `keycloak` y reimportar el realm,
solo si aún no hay usuarios en Keycloak. La cuenta de servicio de la API **no** puede cambiarlo (da 403 a propósito).

### Consumo, logs y actualizaciones

- `mem_limit: 1g` y heap máximo de 768 MB. En el ensayo, con 8 usuarios y más de 20 inicios de sesión: 560 MiB tras reiniciar y hasta ~760 MiB en
  uso (de 1 GiB), sin reinicios ni OOM. Todo el stack del ensayo (con LiveKit y MinIO en reposo) quedó en torno a 1 GiB de RAM (el VPS de referencia
  tiene 8 GB).
- Logs en JSON con la rotación común (`x-logging`). Sin listeners de eventos. Con el nivel por defecto, Keycloak escribe correos en los `WARN`
  de `UserResource` y `UsersResource`; `KC_LOG_LEVEL` los silencia (el compose lo fija). En el ensayo ningún log de ningún servicio
  contenía un correo. **Repite la comprobación al actualizar Keycloak**: `docker compose -f infra/docker-compose.prod.yml logs keycloak | grep -c '@'`.
- Actualizar Keycloak: cambia la versión y el digest en `infra/keycloak.Dockerfile`, y la del tema (`keycloakify`) si procede; exige pasar antes el
  job `idp-theme`, `KeycloakRealTests` y las e2e en `oidc`. Haz una copia antes (incluye la base de Keycloak).
- **RP ID de las passkeys = `APP_DOMAIN`.** Cambiar el dominio invalida todas las passkeys ya dadas de alta: los usuarios tendrían que entrar con la
  app de autenticación o un código de recuperación y volver a registrarlas. No cambies el dominio sin un plan para eso.
- **Alternativa con subdominio** (`idp.example.com`): aislaría Keycloak del origen de la app (un XSS en `/idp` correría en el origen de la app; ver
  la CSP más abajo). Exige DNS y un bloque nuevo en el Caddyfile, `KC_HOSTNAME`/`Oidc__Authority` con el dominio nuevo y **publicar antes una versión del
  escritorio** que acepte ese origen (el escritorio solo deja navegar dentro de su origen); por eso se eligió `/idp`. No está implementada.

## Transición a Keycloak y vuelta atrás

El corte lo haces tú. Todo desde la raíz del clon en el VPS; abrevia con
`DC="docker compose -f infra/docker-compose.prod.yml"`. Para ejecutar `idp-migrate` e `idp-admin` por SSH sin terminal usa `run --rm -T`.
Todos los comandos de aquí se ensayaron en un stack aislado con la topología de producción (Caddy con TLS interno, gateway, API, Keycloak y
usuarios ficticios), salvo lo que se indica como no verificado.

**Códigos de salida de `idp-migrate` e `idp-admin`:**

| Código | Significado |
|---|---|
| 0 | Todo en orden |
| 1 | Se ejecutó, pero queda trabajo manual: huecos, conflictos, usuarios que «requieren alternativa», usuario sin vínculo en `mfa-reset`, o no se pudieron cerrar sus sesiones de Keycloak |
| 2 | Fallo: Keycloak o la base de datos no responden, o falta configuración (`IdpAdmin__*`) |
| 64 | Uso incorrecto o petición rechazada (sin `--yes`, `--sync` en modo `oidc`, contraseña que no cumple la política en `local-password-reset`) |

La salida solo lleva totales e IDs (nunca correos ni contraseñas).

### 0. Antes de empezar

- [ ] **Hora sincronizada (NTP).** El TOTP depende de ella: `timedatectl` debe decir `System clock synchronized: yes` (si no, `sudo timedatectl set-ntp true`).
- [ ] **Prueba manual del escritorio hecha y anotada** (`desktop/README.md`, «Prueba manual de Keycloak», y T-55 en el plan). Si la entrada sale de la ventana de la app, **no se hace
  el corte**.
- [ ] **Túnel SSH y consola funcionando** (sección «Keycloak») y la MFA del administrador de `master` configurada y su administrador temporal borrado.
- [ ] **Registro del realm cerrado** (sección «Keycloak»).
- [ ] **Copia de seguridad reciente, y fuera del VPS** (`./infra/backup.sh`, sección de copias).
- [ ] **Ventana de mantenimiento** acordada (el corte, sin contar la espera de la fase `dual`, lleva unos minutos) y **aviso a los usuarios** con antelación. Texto sugerido:
  «El día X cerraremos todas las sesiones. Tendrás que volver a entrar con tu contraseña de siempre y activar una app de autenticación
  (Google Authenticator, Aegis, etc.) como segundo paso. Guarda los códigos de recuperación que te dará Keycloak: si pierdes el móvil y los
  códigos, un administrador tendrá que restablecerte el segundo factor tras verificar tu identidad.»
- [ ] Límite de intentos: el inicio de sesión comparte la cuota de `/api/auth` (20 por 60 s por IP). Varias personas tras la misma IP (una oficina, un
  NAT) que entren a la vez pueden recibir un 429: pídeles que escalonen. En el ensayo, 20 entradas seguidas desde una sola IP dieron 3 429.

### 1. Desplegar la versión con Keycloak, aún en `local`

Publica la release como siempre (o a mano: `git fetch --tags && git checkout X.Y.Z` y `$DC up -d --build --wait`). **No cambia nada visible**:
sin el perfil `idp`, Keycloak no existe y la API sigue en `local`. Lo único que cambia es el esquema: al arrancar, la API aplica la migración aditiva `OidcSessions` (tres columnas que admiten nulos y la tabla `IdpUserDeletions`); la versión anterior las ignora, pero las migraciones no se deshacen solas. Comprueba `curl -s https://APP_DOMAIN/api/auth/options`: `{"mode":"local"}`.

### 2. Activar Keycloak (sigue en `local`)

1. Añade a `infra/.env` los cuatro secretos y `COMPOSE_PROFILES=idp` (nunca los pegues en ningún sitio más).
2. `$DC --profile idp build keycloak` y `$DC up -d --wait --wait-timeout 600`. Debe terminar con `keycloak` sano; `keycloak-db-init` sale con 0.
3. Haz las comprobaciones de la sección «Keycloak» (`/idp` responde, `/idp/admin/` da 404) y, **una sola vez**, el ajuste del realm `master` y la MFA del administrador.

En este punto los usuarios no notan nada. Desde ahora las copias incluyen la base de Keycloak.

### 3. Fase `dual` (24 horas como máximo)

En `dual` se entra por la vía de siempre y también por Keycloak, **sin segundo factor por la vía local**: no la alargues. Si no terminas a tiempo,
vuelve a `local` (paso 6) y repite otro día.

```
sed -i '/^AUTH_MODE=/d' infra/.env && printf '\nAUTH_MODE=dual\n' >> infra/.env     # una sola línea AUTH_MODE
$DC up -d --wait api
$DC run --rm -T api idp-migrate --dry-run     # no escribe nada: totales y, si los hay, IDs en «requieren alternativa»/conflictos
$DC run --rm -T api idp-migrate               # crea los usuarios en Keycloak con su contraseña importada (idempotente)
$DC run --rm -T api idp-migrate --verify      # debe dar «Huecos: 0» y salir con 0
```

Si `--dry-run` o `--verify` salen con 1, resuelve cada ID antes de seguir (los «requieren alternativa» no se pueden importar y no entrarán por
Keycloak). Comprueba el inicio de sesión por Keycloak con una cuenta de prueba **y con la tuya** abriendo
`https://APP_DOMAIN/api/auth/oidc/start?returnTo=%2F` (en `dual` la web no tiene el botón): contraseña de siempre, alta obligatoria de la app
de autenticación y códigos de recuperación. Ensayo: los siete usuarios ficticios migraron (`Creados: 7`) y entraron con su contraseña original.

### 4. Corte (ventana de mantenimiento)

Anota la hora de cada paso. Si falla algo antes del paso 5, no avances: vuelve a `local` (paso 6).

```
./infra/backup.sh                                              # 1. copia (incluye keycloak.dump); anota la línea «Copia creada»
$DC run --rm -T api idp-migrate --sync                         # 2. lo local manda: sobrescribe contraseña, correo y nombre en Keycloak
date -u +%Y-%m-%dT%H:%M:%SZ                                    #    anota esta hora (sirve para la reversión)
$DC run --rm -T api idp-migrate --verify                       #    «Huecos: 0» y salida 0, o NO sigas
sed -i '/^AUTH_MODE=/d' infra/.env && printf '\nAUTH_MODE=oidc\n' >> infra/.env   # 3. modo oidc (todavía no se aplica: la API sigue en dual)
$DC run --rm -T api idp-admin revoke-all-sessions --yes        # 4. cierra todas las sesiones (sin --yes no cambia nada y sale con 64)
$DC up -d --wait api                                           # 5. API en modo oidc; el reinicio cierra las conexiones de SignalR
```

Sobre el orden: `revoke-all-sessions` va **antes** de reiniciar la API en modo nuevo, para que nadie entre sin segundo factor entre medias, y
es idempotente. Con el realm cerrado de fábrica no hay paso de registro.

Comprueba:

```
curl -s https://APP_DOMAIN/api/auth/options                    # {"mode":"oidc"}
$DC exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT count(*) FROM \"RefreshTokens\" WHERE \"RevokedAt\" IS NULL AND \"UsedAt\" IS NULL AND \"ExpiresAt\" > now()"'
```

La segunda debe dar **0** justo tras el reinicio (ninguna familia de refresh activa anterior al corte). Si da más de 0 (alguien entró en los segundos entre `revoke-all-sessions` y el reinicio), repite `$DC run --rm -T api idp-admin revoke-all-sessions --yes` y vuelve a comprobar. Ensayo: antes del corte, dos usuarios con
JWT y cookie de refresh y uno con el navegador abierto con SignalR conectado; tras el corte, `/api/me` 401, `/api/auth/refresh` 401, negociación
del hub 401, el WebSocket cerrado y el navegador en `/login`. Después, entra tú con tu cuenta (contraseña, alta de TOTP y códigos) y avisa a los
demás.

### 5. Vigilancia (primeras 24 h)

- Errores de entrada (`mfa_required`, 401 en `/api/auth/oidc/callback`) y reconciliación: `$DC logs --since 1h api | grep -i -E 'reconcil|oidc'`. Los logs solo llevan IDs.
- **Antes de que pasen 24 h del corte:** `$DC run --rm -T api idp-migrate --verify` debe seguir en 0 huecos. Con `Oidc__DeleteOrphans=true` (decisión 20), la
  reconciliación **borra de Keycloak** a quien no tenga vínculo con un perfil local pasada la gracia de 24 h (salvaguardas: listado vacío o más
  del 10 % ausente no actúa; sin ningún vínculo local no borra nada). Un hueco sin resolver antes de ese plazo es un usuario menos.
- **Automatizar `--verify` con cron** (opcional; tras el corte, y como control barato después). Como `root`, crea antes el log (el usuario del
  despliegue no puede crear archivos en `/var/log`) y añade la línea al cron de ese usuario:

  ```
  touch /var/log/somoscotorra-idp-verify.log && chown cotorra-deploy: /var/log/somoscotorra-idp-verify.log
  crontab -u cotorra-deploy -e
  ```

  ```
  30 */6 * * * cd /srv/somoscotorra && docker compose -f infra/docker-compose.prod.yml run --rm -T api idp-migrate --verify >> /var/log/somoscotorra-idp-verify.log 2>&1; echo "$(date -u +\%FT\%TZ) salida: $?" >> /var/log/somoscotorra-idp-verify.log
  ```

  Cada 6 horas (00:30, 06:30, 12:30 y 18:30 UTC); los `\%` hacen falta porque cron trata `%` como fin de línea. `-T` es obligatorio (cron no tiene
  terminal). Revísalo con `tail -n 25 /var/log/somoscotorra-idp-verify.log` y `grep -E 'salida: [^0]' /var/log/somoscotorra-idp-verify.log`: sin
  resultados, todo bien; `salida: 1`, huecos que resolver (sus IDs están justo encima); `salida: 2`, Keycloak o la base no respondieron. El log solo
  lleva IDs. Cron no avisa por sí solo: añade, si quieres, un `|| curl ...` hacia un servicio de monitorización de cron, como en las copias. Pasada
  la ventana de reversión basta una vez al día (`30 6 * * *`). Sin probar todavía en el VPS: confirma la primera ejecución con el `tail`.
- Riesgo aceptado (decisión 20): quien tenga una invitación puede crear una cuenta con un correo que no es suyo. La invitación se gasta al crear la
  cuenta; el correo no se verifica.
- Las cuentas nuevas se crean en la app (`/register` o `/invite/<código>`) y entran por Keycloak (alta de TOTP en la primera entrada).

### Un usuario pierde el dispositivo (`mfa-reset`)

La recuperación por correo («Recuperación de contraseña por correo») restablece la contraseña, no el segundo factor. Un administrador restablece el segundo factor **después de verificar la identidad fuera de
banda** (una llamada o un canal que ya conocías de esa persona; nunca solo por el chat de la app). Con su correo, busca su ID y restablécelo:

```
$DC exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT \"Id\" FROM \"AspNetUsers\" WHERE \"NormalizedEmail\" = upper('"'"'persona@example.com'"'"')"'
$DC run --rm -T api idp-admin mfa-reset <ID>
```

Borra su app de autenticación, passkeys y códigos, revoca sus sesiones y cierra sus sesiones de Keycloak; sale con 0 (en el ensayo: «TOTP 1, passkeys 0, códigos 1; 9 refresh
revocados», y su siguiente entrada volvió a pedir el alta de TOTP). Con 1, o no tiene vínculo con Keycloak, o no se pudieron cerrar sus sesiones de
Keycloak (ciérralas desde la consola antes de que vuelva a entrar). Recuérdale que guarde los códigos nuevos. El MFA es obligatorio para todos: no hay una cuenta sin segundo factor.

### 6. Vuelta atrás (solo dentro de los 7 días del corte)

**Supone volver a entrar sin segundo factor.** Es una decisión tuya y expresa, no un paso rutinario. No hace falta restaurar copias.

```
$DC run --rm -T api idp-migrate --report-local-gaps --since <la hora anotada tras --sync>   # antes: qué cuentas no podrán entrar en local
sed -i '/^AUTH_MODE=/d' infra/.env && printf '\nAUTH_MODE=local\n' >> infra/.env
$DC up -d --wait api
curl -s https://APP_DOMAIN/api/auth/options                                                 # {"mode":"local"}
```

Pasa `--since` con la hora anotada tras el último `--sync`: sin ella, la referencia es la creación del usuario de Keycloak y el `--sync` del corte hace
que **todas** las cuentas aparezcan como «contraseña cambiada» (ensayo: 8 de 8 sin `--since`, 1 de 8 con él). Salida 1 con IDs = cuentas que la base local no puede
atender: las **registradas después del corte** (`sin-hash-local`) y las que **cambiaron su contraseña en Keycloak** (`contrasena-cambiada-en-keycloak`).
**La regla es no volver atrás** (decisión 21): ante un problema tras el corte, corrígelo en `oidc`. Revierte solo en una emergencia. Esas cuentas no podrán
entrar en `local` con el login antiguo (ensayo: la cuenta creada tras el corte dio 401) hasta que les fijes una contraseña local con
`idp-admin local-password-reset` (ver más abajo): valora si compensa antes de revertir.
Ensayo: tras revertir, los siete usuarios migrados entraron con su contraseña original. Pasados los 7 días, la reversión deja de ser una opción
soportada (el plan 008, incremento 7, retira el modo `local`).

#### Restablecer la contraseña local de una cuenta (`local-password-reset`)

Solo para quien **no pueda entrar tras una vuelta atrás** (registrado después del corte o con la contraseña cambiada en Keycloak). Solo tiene efecto en los modos
`local` y `dual` (en `oidc` no hay login local y el hash queda sin uso); no toca Keycloak y no necesita `IdpAdmin__*`. Ojo: en esos modos la
cuenta entra solo con contraseña, sin el MFA de Keycloak. Verifica su identidad fuera de banda (como en `mfa-reset`) y localiza su ID con la consulta de
`AspNetUsers` de la sección anterior. La contraseña **nunca** va por argumento ni por variable de entorno: se lee de la entrada estándar (una línea
con la entrada redirigida; con terminal, sin eco y pidiéndola dos veces). Para que no quede en el historial de la terminal:

```
IFS= read -rs -p 'Contraseña nueva: ' PW; echo
printf '%s\n' "$PW" | $DC run --rm -T api idp-admin local-password-reset <ID>
unset PW
```

(`printf` es una orden interna de bash: la contraseña no aparece en la lista de procesos. `IFS=` evita que `read` recorte los espacios del principio y del final.) La contraseña debe cumplir la política de siempre (10 a 128
caracteres, con mayúscula, minúscula, número y símbolo); si no, sale con 64 y no cambia nada. Al aplicarla se quita el bloqueo por intentos y se cierran
todas las sesiones de esa cuenta (las conexiones abiertas caen con el reinicio de la API o en la siguiente reconciliación de stamps). Códigos de salida: 0 bien,
1 usuario inexistente o borrado, 2 fallo (p. ej. la base no responde), 64 uso incorrecto o contraseña rechazada. Si la cuenta fue dada de baja en Keycloak
(`IdpDisabledAt`), el comando **no** la rehabilita y lo avisa: es una baja decidida. Comunica la contraseña a la persona **por otro medio** y pídele que la cambie al
entrar, desde Ajustes > Cuenta. La salida solo lleva el ID interno y mensajes fijos. Ni este comando ni `idp-migrate` muestran los errores de la base de datos (llevarían el servidor, la base o correos): si sale con 2, revisa `$DC logs postgres`.

### Si la transición sale mal en otro punto

| Situación | Qué hacer |
|---|---|
| `--verify` con huecos o conflictos | No hagas el corte. Resuelve los IDs (la salida los lista) y repite; `idp-migrate` es idempotente |
| Un usuario no puede entrar por Keycloak tras el corte | Revisa su ID con `--verify`; si falta el vínculo, vuelve a ejecutar `idp-migrate` (en `oidc` no se puede usar `--sync`) |
| Keycloak no arranca | `$DC logs keycloak`. Con `AUTH_MODE=local` la app sigue funcionando sin él |
| Hay que restaurar | `restore.sh` restaura también la base de Keycloak si la copia la trae (sección de copias) |

## Recuperación de contraseña por correo

«¿La olvidaste?» en la pantalla de entrada de Keycloak (plan 015, solo en `oidc`). Keycloak envía un enlace de un solo uso que dura
15 minutos, pide el segundo factor (app de autenticación, passkey o código de recuperación) y después la contraseña nueva. Sin segundo
factor, se deniega. **Desplegar la versión no la activa**: hace falta un proveedor de correo y ejecutar un comando. No la actives
mientras siga abierta la ventana de vuelta atrás a `local`: quien restablezca su contraseña no podría entrar con ella en `local`.

Los comandos de esta sección se ensayaron en una pila de producción local (Compose 5.8.1 y Mailpit como servidor de correo), salvo lo que se
indica: nada se ha ejecutado en el VPS ni con un proveedor real.

Como en la transición, los comandos se ejecutan desde la raíz del clon con `DC="docker compose -f infra/docker-compose.prod.yml"` y
exigen Keycloak activo (`COMPOSE_PROFILES=idp` en `infra/.env`).

### Antes de desplegar: versión de Compose del VPS

**Antes de desplegar cualquier versión que incluya esta función** (también antes de publicar la release, si el despliegue automático está
activado): el compose usa `configs.content`, que existe desde Compose 2.23.1; una versión anterior hace fallar el despliegue **entero**.
Esa versión cubre también `network_mode: service:` y `run --build`, que usa la activación.

```
docker compose version     # anótala; configs.content necesita 2.23.1 o posterior
printf 'services:\n  x:\n    image: scratch\n    configs: [c]\nconfigs:\n  c:\n    content: prueba\n' | docker compose -p cotorra-comprobacion -f - config >/dev/null && echo 'admite configs.content'
```

La segunda orden no crea nada, y es la que decide. Si da un error (una versión sin soporte responde `Additional property content is not
allowed`) o no imprime la última frase, actualiza el plugin de Compose antes de desplegar.

### Desplegar: el cierre de sesiones

La versión trae además el cierre de sesiones de la app cuando la contraseña se cambia en Keycloak fuera de «Cambiar contraseña» (por
correo o desde la consola). No depende del correo y puede desplegarse antes que el resto.

Aun sin activar la recuperación, al desplegar se nota: Keycloak se recrea (la entrada se interrumpe un momento; las sesiones abiertas
siguen), sus páginas de información y de error enlazan a Cotorra, deja de registrar las trazas de las excepciones y el gateway ya limita la
ruta de recuperación.

Tras desplegarlo:

1. **Entra una vez justo después.** La API rechaza las entradas sin `auth_time`: si Keycloak no lo enviara, no entraría nadie, y conviene
   saberlo enseguida (vuelta a la versión anterior en «Volver atrás»).
2. La detección empieza en la primera pasada completa de la reconciliación, **5 minutos después de cada arranque** (más si Keycloak
   falla). Esa primera pasada solo anota la fecha de cada contraseña: no cierra nada.

Qué detecta y qué no:

- Un cambio cierra las sesiones en la siguiente entrada de esa persona o, como máximo, en la siguiente pasada (5 minutos).
- **Un restablecimiento hecho antes de desplegar no se detecta nunca.** Si hubo alguno sospechoso,
  `$DC run --rm -T api idp-admin revoke-all-sessions --yes`, que cierra las sesiones de **todos**.
- Restaurar una copia de Keycloak devuelve la contraseña anterior **sin cerrar sesiones**.
- `idp-migrate --sync` cambia la fecha de las contraseñas: tras una vuelta a `local`, la primera comparación al regresar a `oidc`
  cerraría esas sesiones.
- Si sospechas que alguien tiene también el segundo factor de una persona, además de restablecer la contraseña restablece el factor
  (`idp-admin mfa-reset`, ver «Un usuario pierde el dispositivo», arriba).
- Sin garantía: una entrada empezada con la contraseña antigua y terminada después del cambio se admite, y un refresh que rota justo
  durante la revocación sobrevive. Quien tenga la contraseña antigua, el segundo factor y una sesión abierta puede conservarla si
  manipula la URL de vuelta en los 2 segundos siguientes a un restablecimiento ajeno.

### Proveedor de correo y DNS

Usa un servicio de correo transaccional (o el SMTP de buzones ya contratados) con SMTP autenticado y TLS. No envíes directamente desde
el VPS: los correos suelen acabar en no deseado. En el proveedor:

- **Verifica el dominio del remitente** con los registros **SPF, DKIM y DMARC** que indique. El DNS puede tardar: empieza pronto.
- **Desactiva el seguimiento de clics y aperturas.** Con él, el enlace pasaría por los servidores del proveedor.
- **Fija un tope diario de envío.** El límite de la app es por IP, no por cuenta.

En `infra/.env` (ver `infra/env.prod.example`):

| Variable | Valor |
|---|---|
| `SMTP_HOST` | Servidor SMTP |
| `SMTP_PORT` | `587` con `starttls` o `465` con `ssl`, según el proveedor |
| `SMTP_SECURITY` | `starttls` o `ssl` (`none` se rechaza en producción) |
| `SMTP_FROM` | Dirección del remitente, del dominio verificado (el nombre visible es «Cotorra») |
| `SMTP_USER` | Usuario SMTP |
| `SMTP_PASSWORD` | Contraseña SMTP. Keycloak la lee de un archivo: no queda en el realm, en las copias ni en `docker inspect` |

Comprueba que el VPS sale por ese puerto (pon tu servidor y tu puerto; solo se ensayó contra un puerto local):

```
timeout 10 bash -c '</dev/tcp/SMTP_SERVIDOR/587' && echo abierto
```

### Activar

1. `./infra/backup.sh`.
2. Con las `SMTP_*` rellenas, recrea Keycloak: `$DC up -d --force-recreate --wait keycloak`. Mientras reinicia no se puede entrar; las
   sesiones abiertas siguen.
3. Mira la memoria libre (`free -h`, no ensayado, y `docker stats --no-stream`): el bloque arranca una segunda JVM y, al borrar la cuenta temporal,
   `kcadm.sh` dentro de Keycloak. En local, Keycloak llegó a 668 MiB de su límite de 1 GiB (por muestreo y sin usuarios); **en el VPS
   no se ha medido**.
4. Crea un administrador temporal, comprueba, activa, comprueba otra vez y **borra el administrador**. Los `< /dev/null` no sobran: sin
   ellos, `run` y `exec` se quedarían con las líneas siguientes del bloque y la cuenta podría no borrarse:

```
DC="docker compose -f infra/docker-compose.prod.yml"
export RECOVERY_ADMIN_SECRET="$(openssl rand -hex 32)"
$DC run --rm --no-deps -T -e RECOVERY_ADMIN_SECRET \
  -e KC_DB=postgres -e KC_HEALTH_ENABLED=true -e KC_HTTP_RELATIVE_PATH=/idp -e KC_VAULT=file \
  keycloak bootstrap-admin service --optimized --client-id=cotorra-recovery-tmp \
  --client-secret:env=RECOVERY_ADMIN_SECRET --no-prompt < /dev/null
export RECOVERY_SMTP_PASSWORD_READY="$($DC exec -T keycloak bash -c 'f="$KC_VAULT_DIR/cotorra_smtp-password"; [ -f "$f" ] && [ -s "$f" ] && echo true' < /dev/null)"
$DC run --rm --build --no-deps -T keycloak-recovery --check < /dev/null
$DC run --rm --no-deps -T keycloak-recovery --apply < /dev/null
$DC run --rm --no-deps -T keycloak-recovery --check < /dev/null
# Borra la cuenta temporal. Tiene que decir «Cuenta temporal borrada.» y el último --check, «estado 401».
$DC exec -T -e RECOVERY_ADMIN_SECRET keycloak bash -c 'set -e; K=/opt/keycloak/bin/kcadm.sh; C="--config /tmp/recovery-kcadm.config"; trap "rm -f /tmp/recovery-kcadm.config" EXIT; KC_CLI_CLIENT_SECRET="$RECOVERY_ADMIN_SECRET" $K config credentials --server http://localhost:8080/idp --realm master --client cotorra-recovery-tmp $C; ID=$($K get clients -r master -q clientId=cotorra-recovery-tmp --fields id --format csv --noquotes $C); $K delete clients/$ID -r master $C; echo "Cuenta temporal borrada."' < /dev/null
$DC run --rm --no-deps -T keycloak-recovery --check < /dev/null
unset RECOVERY_ADMIN_SECRET RECOVERY_SMTP_PASSWORD_READY
```

- El primer `--check` sale con 1 y lista lo que falta: es lo esperado. El segundo debe decir «Todo coincide.».
- **Nunca ejecutes `bootstrap-admin` dentro del contenedor en marcha** (`exec`): reconstruye Keycloak por dentro y `/idp` da 404 al
  reiniciarlo. Por eso se usa `run`, que crea un contenedor aparte.
- **La cuenta temporal se borra siempre, también si el bloque se interrumpe**: tiene rol de administrador en `master`.
- El borrado está confirmado solo con las **dos** cosas: «Cuenta temporal borrada.» y «estado 401» en el último `--check`. El 401 solo no
  basta: también sale sin borrar nada si la cuenta era de un intento anterior.

**Si el bloque se interrumpe** y la terminal sigue abierta, ejecuta desde «# Borra la cuenta temporal» hasta el final (usa el secreto, así
que antes del `unset`). Si la has cerrado, el secreto se ha perdido: borra la cuenta por la consola.

**Si ya había una cuenta `cotorra-recovery-tmp`** de un intento anterior, `bootstrap-admin` no la cambia y **sale con 0**: solo escribe
`KC-SERVICES0109: Failed to add client 'cotorra-recovery-tmp' ... client with client ID exists`. Después, todos los pasos dan «estado 401»,
el borrado falla sin decir «Cuenta temporal borrada.» y la cuenta sigue ahí. Bórrala por la consola (realm `master` > *Clients* >
`cotorra-recovery-tmp` > *Action* > *Delete*) y repite el bloque desde el principio.

### El comando (`keycloak-recovery`)

`keycloak-recovery` es un contenedor de un solo uso (perfil `recovery`: ni `up` ni el despliegue lo arrancan) que configura el realm.
`--build` en la primera ejecución, porque `run` no reconstruye una imagen que ya existe (tras actualizar la versión, seguiría con la
anterior). `--no-deps`, porque sin él `run` puede recrear, y así reiniciar, Keycloak.

| Acción | Qué hace |
|---|---|
| `--check` | No escribe. Dice qué falta o no coincide (sin direcciones ni valores) |
| `--apply` | Configura SMTP, tema del correo, duración del enlace, flujo y plazo de entrada, y **activa al final**. Repetible |
| `--off` | Solo apaga «¿La olvidaste?», sin desplegar ni reiniciar |

Códigos de salida: **0** bien; **1** `--check` con diferencias; **2** configuración no válida o fallo de Keycloak; **64** uso incorrecto.

**Exporta siempre `RECOVERY_SMTP_PASSWORD_READY` antes de `keycloak-recovery`** (la línea del bloque de arriba: dice si el Keycloak en
marcha tiene la contraseña). Sin ella y con `SMTP_USER`, el comando falla sin tocar el realm; sin ella y con `SMTP_PASSWORD` pero sin
`SMTP_USER`, **no avisa y configura el correo sin autenticación**.

Tras `--apply`, **la entrada completa tiene que caber en 10 minutos** (contraseña y segundo factor, incluida el alta del primero), y
`--off` no lo cambia. Si `--check` se queja de `accessCodeLifespanUserAction`, bájalo en la consola (realm `cotorra` > *Realm settings* >
*Sessions* > «Login action timeout») a 10 minutos o menos.

### Comprobaciones tras activar

1. Con tu cuenta: `/login` > «Entrar» > «¿La olvidaste?», recibe el correo, completa el cambio y entra con la contraseña nueva.
2. En las cabeceras del correo recibido, SPF, DKIM y DMARC en `pass`, y el enlace apuntando a tu dominio.
3. Ni direcciones ni enlaces en los logs (las tres órdenes deben dar 0):

   ```
   $DC logs keycloak gateway api | grep -c '@'
   $DC logs caddy gateway keycloak api | grep -c 'key=ey'
   $DC logs keycloak | grep -c -E 'KC-SERVICES00(26|29)'     # fallos de envío
   ```

4. Avisa a los usuarios: la recuperación **exige el segundo factor** (que guarden sus códigos) y la entrada tiene que completarse en
   10 minutos.

### Cambiar la contraseña SMTP

Cambia `SMTP_PASSWORD` en `infra/.env` y ejecuta `$DC up -d --force-recreate --wait keycloak`. **Ni `up -d` ni un despliegue la aplican**,
y los envíos fallarían mientras quien los pide ve el aviso de siempre. **Envía después un correo de prueba** (pide la recuperación de tu
cuenta). Cambiar `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_FROM` o `SMTP_USER` exige además repetir la activación (`--apply`):
Keycloak los lee del realm.

### Apagar

Con el comando hace falta otra vez el administrador temporal. Vale todo lo dicho en «Activar» sobre crearlo y borrarlo:

```
DC="docker compose -f infra/docker-compose.prod.yml"
export RECOVERY_ADMIN_SECRET="$(openssl rand -hex 32)"
$DC run --rm --no-deps -T -e RECOVERY_ADMIN_SECRET \
  -e KC_DB=postgres -e KC_HEALTH_ENABLED=true -e KC_HTTP_RELATIVE_PATH=/idp -e KC_VAULT=file \
  keycloak bootstrap-admin service --optimized --client-id=cotorra-recovery-tmp \
  --client-secret:env=RECOVERY_ADMIN_SECRET --no-prompt < /dev/null
export RECOVERY_SMTP_PASSWORD_READY="$($DC exec -T keycloak bash -c 'f="$KC_VAULT_DIR/cotorra_smtp-password"; [ -f "$f" ] && [ -s "$f" ] && echo true' < /dev/null)"
$DC run --rm --build --no-deps -T keycloak-recovery --off < /dev/null
# Borra la cuenta temporal. Tiene que decir «Cuenta temporal borrada.» y el --check, «estado 401».
$DC exec -T -e RECOVERY_ADMIN_SECRET keycloak bash -c 'set -e; K=/opt/keycloak/bin/kcadm.sh; C="--config /tmp/recovery-kcadm.config"; trap "rm -f /tmp/recovery-kcadm.config" EXIT; KC_CLI_CLIENT_SECRET="$RECOVERY_ADMIN_SECRET" $K config credentials --server http://localhost:8080/idp --realm master --client cotorra-recovery-tmp $C; ID=$($K get clients -r master -q clientId=cotorra-recovery-tmp --fields id --format csv --noquotes $C); $K delete clients/$ID -r master $C; echo "Cuenta temporal borrada."' < /dev/null
$DC run --rm --no-deps -T keycloak-recovery --check < /dev/null
unset RECOVERY_ADMIN_SECRET RECOVERY_SMTP_PASSWORD_READY
```

**En una urgencia** es más rápido por la consola, con tu administrador (túnel SSH, sección «Keycloak»): realm `cotorra` > *Realm
settings* > pestaña *Login* > apaga «Forgot password». El enlace desaparece y la URL directa deja de enviar correos.

Efecto en la vuelta atrás:

- **Antes de volver a una imagen de la API sin este comando, apágala** (con `--off` o por la consola).
- Antes de volver a una imagen de Keycloak anterior, apágala: esa imagen no trae el almacén de la contraseña ni el tema del correo.
- Restaurar una copia anterior del realm pierde la configuración: repite «Activar».

### Ayuda a quien no tiene segundo factor

No puede recuperar la contraseña por correo. **Verifica su identidad fuera de banda** (como en `mfa-reset`) y, en la consola (túnel
SSH): realm `cotorra` > *Users* > su cuenta > *Credentials* > *Reset password*, con «Temporary» activado. Dásela por otro medio: al entrar
con ella da de alta el segundo factor, elige su contraseña definitiva y guarda los códigos de recuperación. A quien ha perdido el segundo
factor, `idp-admin mfa-reset` («Un usuario pierde el dispositivo», arriba).

### Límites, riesgos y fallos de envío

- El gateway admite 10 peticiones a la página de recuperación **cada 15 minutos por IP**: caben 2 o 3 recuperaciones. Después responde un
  429 en JSON, sin el diseño de la app, hasta que pase la ventana. Varias personas tras la misma IP comparten el cupo.
- No hay límite por cuenta: salen unos 9 correos cada 15 minutos por IP hacia una misma persona. El freno es el tope diario del proveedor.
- Riesgos asumidos: un enlace anterior sin usar sigue valiendo hasta caducar; cambiar el correo no anula un enlace ya abierto; quien
  controle el buzón puede bloquear la cuenta 15 minutos con cinco códigos erróneos; y con el SMTP colgado la respuesta tarda unos 10
  segundos más si la cuenta existe. En todos los casos, cambiar la contraseña sigue exigiendo el segundo factor.
- **Un envío fallido no se ve en la pantalla.** Búscalo en el log, que no lleva direcciones ni trazas de excepción (a propósito):

  ```
  $DC logs --since 24h keycloak | grep -E 'KC-SERVICES00(26|29)'
  ```

  Revisa entonces el servidor, el puerto, las credenciales (¿se recreó Keycloak tras cambiarlas?) y el panel del proveedor.
- **Al actualizar Keycloak, repite la prueba de fuga en los logs**: en local, un SMTP que rechace al destinatario repitiendo su dirección,
  y un enlace abierto con el gateway parado; ningún log debe contener la dirección ni `key=ey`. Los dos ajustes que lo evitan
  (`QUARKUS_LOG_CONSOLE_JSON_EXCLUDED_KEYS` en el compose y el filtro `log` del Caddyfile) dependen de la versión.
- Los correos que un administrador envíe desde la consola de Keycloak (p. ej. «Send email» de acciones) dicen «12 horas minutos»: es un
  error de la traducción de Keycloak, igual con todos los temas.

## Copias de seguridad y restauración

Dos scripts de Bash para el VPS (no hay un servicio con cron dentro de Docker): `infra/backup.sh` y
`infra/restore.sh`, con la lógica común en `infra/backup-common.sh`. Activa el bit de ejecución una vez por clon:

```
chmod +x infra/backup.sh infra/restore.sh
```

**Qué se copia.** PostgreSQL (`pg_dump` en formato custom, contiene usuarios, servidores, mensajes y metadatos de
adjuntos), **la base de Keycloak** (`keycloak.dump`, otro `pg_dump`, solo si existe la base `keycloak`, es decir, desde que se activa el perfil
`idp`; contiene sus usuarios, credenciales con hash, segundos factores y la configuración del realm) y los objetos del bucket de MinIO `somoscotorra-attachments` (`mc mirror`, con la imagen `pgsty/mc`, un fork de terceros como el servidor MinIO del compose (`pgsty/minio`), porque MinIO dejó de publicar imágenes oficiales; fijada por
versión y digest, ejecutada en la red de Docker del proyecto). **No se copian Redis ni LiveKit**: su estado es
efímero (presencia, conexiones, estado de voz y salas activas) y se reconstruye solo; las claves de LiveKit y los
secretos viven en `infra/.env`, que **sí debes guardar aparte** (gestor de contraseñas o similar): sin él la copia
no sirve de nada. El tipo de contenido de los adjuntos se guarda en la base, no en el objeto, así que el espejo no
pierde nada necesario.

**Dónde quedan.** En `BACKUP_DIR` (por defecto `/var/backups/somoscotorra`, fuera del repositorio; también se puede fijar en
`infra/.env`, ver `infra/env.prod.example`). Cada copia es un directorio con la fecha UTC como nombre
(`AAAAMMDDTHHMMSSZ`) con `postgres.dump`, `keycloak.dump` (si hay Keycloak) y `minio/<bucket>/...`. Los archivos y directorios de la copia son 600/700 (el script fuerza los permisos tras el espejo de MinIO, que crea 644/755). La copia se
construye en un directorio temporal y se renombra al terminar, así que nunca queda una copia a medias con nombre de
fecha. `BACKUP_RETENTION_DAYS` (por defecto 14) borra al final las copias más antiguas: solo toca los directorios de
`BACKUP_DIR` cuyo nombre sea una fecha, nada más (y los restos `.tmp-*` de copias interrumpidas con más de un día). Copia y restauración comparten un bloqueo (`flock`): no se ejecutan a la vez, así que un cron no copia a mitad de una restauración. El script termina con código distinto de 0 si algo falla.

Los secretos no van en la línea de comandos: PostgreSQL se usa por el socket local del contenedor y las credenciales de
MinIO se pasan a `mc` por variable de entorno. Para las copias, `MINIO_ROOT_USER` y `MINIO_ROOT_PASSWORD` solo pueden
tener letras, números y `. _ ~ -` (lo que da `openssl rand -hex 32`).

**Programarlas.** `crontab -e` del usuario que ejecuta Docker (diario a las 03:15; guarda la salida para revisarla):

```
15 3 * * * cd /ruta/a/somoscotorra && ./infra/backup.sh >> /var/log/somoscotorra-backup.log 2>&1
```

Cron no avisa por sí solo de los fallos: revisa el log o usa un servicio de monitorización de cron (p. ej. un
`|| curl ...` hacia el que prefieras). Para una copia manual, ejecuta `./infra/backup.sh`.

**Sácalas del VPS.** Una copia en el mismo disco no protege de perder el servidor. Sincroniza `BACKUP_DIR` con un
almacenamiento externo (copia off-site) con la herramienta que prefieras, p. ej. `rclone` o `restic`, justo después
del backup. No está implementada aquí. Cifra las copias si el destino no es de confianza: contienen todos los
mensajes y adjuntos.

**Restaurar** (sustituye los datos actuales de PostgreSQL y del bucket, y borra los objetos que no estén en la copia):

```
ls /var/backups/somoscotorra
./infra/restore.sh 20261207T031500Z        # pide escribir "restaurar"; --yes lo omite (uso no interactivo)
```

El argumento es el nombre de la copia o la ruta de su directorio. Pasos del script:

1. Valida la copia (`pg_restore --list` de los volcados y los directorios de MinIO) **antes de tocar nada**; si falla, no cambia nada y la API sigue en marcha.
2. Restaura PostgreSQL en una base nueva `somoscotorra_restore` (`--single-transaction --exit-on-error`) con la API aún en marcha. Si la copia trae
   `keycloak.dump`, hace lo mismo con `keycloak_restore` (propietario: el rol `keycloak`). Si falla, descarta las bases temporales: las originales quedan intactas.
3. Para la API **y, si estaba en marcha, Keycloak**, copia los objetos al bucket (`mc mirror --remove`) y, en una única transacción, cierra conexiones y renombra
   la base actual a `somoscotorra_prev_<AAAAMMDDHHMMSS>` (y `keycloak` a `keycloak_prev_<AAAAMMDDHHMMSS>`) y las restauradas a `somoscotorra` y `keycloak`. Las bases quedan
   **exactamente** como en la copia (no sobreviven tablas ni migraciones posteriores a ella).
4. Arranca la API y, si estaba en marcha, Keycloak (esperando a que estén sanos).

Una copia **sin** `keycloak.dump` (anterior a Keycloak, o hecha sin el perfil `idp`) restaura la aplicación, avisa y **no toca** la base `keycloak`: tenlo en
cuenta si restauras una copia de antes del corte con Keycloak ya en marcha (los vínculos de la aplicación y los usuarios de Keycloak dejarían de
corresponderse; en `local` no importa, en `oidc` sí). Restaurar no activa el perfil `idp`.

Si un paso falla, el mensaje de error indica en qué fase falló, el estado real de PostgreSQL (se consulta; si no se
puede comprobar, lo dice) y si la API está parada. Antes del mirror de MinIO (validación, base temporal, parada de la
API) la base original sigue intacta y se puede arrancar la API
(`docker compose -f infra/docker-compose.prod.yml up -d --wait api`). **Si falla durante o después del mirror de MinIO,
los buckets pueden estar parcialmente sustituidos** (uno espejado con `--remove` y otro no), y la base puede seguir siendo
la original: **no arranques la API tal cual** (vería adjuntos y base de copias distintas). La recuperación correcta es
repetir `restore.sh` con la **misma copia**; es idempotente.

**Recursos.** Hace falta disco para la base temporal más la `somoscotorra_prev_*` (hasta unas 3 veces el tamaño de la base
mientras coexisten las tres). Además, la restauración en la temporal se hace con la API en marcha y compite con ella por
CPU y E/S: ejecútala en horas de poco uso.

La base anterior **se conserva** (`somoscotorra_prev_*` y, con Keycloak, `keycloak_prev_*`) por seguridad y ocupa disco. Cuando compruebes que todo está bien, bórrala:

```
docker compose -f infra/docker-compose.prod.yml exec -T postgres psql -U somoscotorra -d postgres -c '\l'
docker compose -f infra/docker-compose.prod.yml exec -T postgres psql -U somoscotorra -d postgres -c 'DROP DATABASE "somoscotorra_prev_20261207031700"'
docker compose -f infra/docker-compose.prod.yml exec -T postgres psql -U somoscotorra -d postgres -c 'DROP DATABASE "keycloak_prev_20261207031700"'   # si la hubo
```

Recuperación completa en un servidor nuevo: instala Docker, clona el repositorio, restaura `infra/.env`, copia el
directorio de la copia al nuevo `BACKUP_DIR`, arranca el stack con `docker compose -f infra/docker-compose.prod.yml up -d --build`
(la API crea el esquema y migra a la versión actual en una base vacía) y ejecuta `./infra/restore.sh <copia>`: la base
restaurada, con el esquema de la copia, sustituye por completo a la recién creada (que queda como `somoscotorra_prev_*`), y la
API vuelve a arrancar con su `Database__MigrateOnStartup`, que aplica las migraciones pendientes si la copia es más
antigua que el código.

Probado con Keycloak (ensayo del plan 008, stack aislado con la topología de producción): copia con `keycloak.dump`, borrar un usuario de Keycloak
después, restaurar (Keycloak volvió a tener todos sus usuarios, API y Keycloak sanos, y un usuario migrado entró con su TOTP); y restaurar una copia
antigua sin `keycloak.dump` (aviso, aplicación restaurada y Keycloak intacto). Probado también: ida y vuelta en un stack local (también con una tabla creada después de la copia, que no sobrevive) (usuario, servidor y un objeto de MinIO creados, copia, `down -v` para
destruir los datos, `up`, `restore.sh --yes`; el usuario, el servidor y el objeto reaparecen) y la retención (borra las
copias antiguas y no toca nada fuera de `BACKUP_DIR`). **Repite la prueba en tu VPS** tras desplegar y de vez en cuando:
una copia que nunca se ha restaurado no es una copia.

Variables para probar los scripts con otro stack (no hacen falta en el VPS): `COTORRA_COMPOSE_FILES` (archivos separados
por `:`), `COTORRA_ENV_FILE` y `COTORRA_PROJECT`.

## Cambio de nombre a Cotorra

Los despliegues anteriores al cambio de marca usan otro nombre de proyecto de Compose, y de él derivan los volúmenes. El
compose nuevo (`somoscotorra-prod`) crea **volúmenes vacíos** y no renombra nada: cambiar `POSTGRES_DB` o `POSTGRES_USER`
sobre un volumen existente tampoco migra los datos. Para conservar usuarios, mensajes y adjuntos, pasa por una copia y una
restauración. En los comandos, `<proyecto-anterior>` y `<bucket-anterior>` son los nombres que descubras en el paso 1.

1. **Descubre el proyecto y el bucket anteriores.** `docker compose ls -a` muestra el proyecto en marcha y `docker volume ls`
   los volúmenes (llevan el nombre del proyecto como prefijo). El bucket es el de `S3__Bucket` del compose anterior
   (`docker compose -p <proyecto-anterior> exec -T api printenv S3__Bucket`).
2. **Copia con la pila anterior en marcha**, indicando el proyecto y el bucket anteriores:

   ```
   COTORRA_PROJECT=<proyecto-anterior> BACKUP_BUCKETS=<bucket-anterior> ./infra/backup.sh
   ```

   Si el servidor aún tiene los scripts antiguos, usa los de la versión nueva del repositorio (conviven con la pila anterior
   gracias a `COTORRA_PROJECT`). Si el `.env` anterior tiene `MINIO_ROOT_USER` con el valor anterior, no lo cambies todavía.
3. **Renombra el bucket en la copia:** dentro del directorio de la copia (`BACKUP_DIR/<fecha>/minio/`), renombra la carpeta
   `<bucket-anterior>` a `somoscotorra-attachments`. `restore.sh` restaura cada carpeta `minio/<bucket>` en el bucket del mismo
   nombre.
4. **Para la pila anterior sin borrar nada:**
   `docker compose -p <proyecto-anterior> -f infra/docker-compose.prod.yml down` (**sin `-v`**).
5. **Levanta la pila nueva:** actualiza el `.env` (`COTORRA_DESKTOP_DIR` en lugar de la variable anterior del directorio de
   releases y, para el volumen nuevo de MinIO, `MINIO_ROOT_USER=somoscotorra`) y ejecuta
   `docker compose -f infra/docker-compose.prod.yml up -d --build`. Crea volúmenes y certificados nuevos: Caddy pide los
   certificados de nuevo (comprueba que los puertos 80 y 443 y el DNS siguen bien).
6. **Restaura la copia:** `./infra/restore.sh <copia>`.
7. **Comprueba:** `/health`, el inicio de sesión de un usuario existente, los mensajes antiguos, la descarga de un adjunto y la
   entrada a un canal de voz.
8. **Solo al final, borra los volúmenes de `<proyecto-anterior>`** (`docker volume ls` y `docker volume rm <volumen>`). Es
   **irreversible**: no lo hagas hasta haber comprobado el paso 7 y conservar la copia del paso 2 fuera del servidor.

**Efectos para los usuarios.** Las sesiones abiertas caducan (cambian la cookie de sesión, el emisor y la audiencia del JWT),
así que todos tienen que iniciar sesión de nuevo. El estado efímero de Redis (presencia, estado de voz) se reconstruye con los
latidos y la reconciliación. Mientras dura el cambio (pasos 4 a 6) el servicio está parado. Además:

- **Se pierden las preferencias locales del navegador y de la app de escritorio** (los dispositivos de voz elegidos y el estado del
  panel de miembros), porque sus claves de `localStorage` cambian de nombre. Se vuelven a elegir en Configuración de usuario.
- **Se cambia a la app de escritorio portable.** La versión anterior, con instalador, no se actualiza sola a la portable: cada
  usuario desinstala la anterior y descarga `Cotorra_<versión>_x64-portable.exe` (ver
  [../desktop/README.md](../desktop/README.md#dejar-la-app-de-escritorio-anterior)). Las dos versiones tienen identificadores
  distintos, así que no comparten sesión ni ajustes.
- **Las claves de cifrado de extremo a extremo (E2EE) de voz y pantalla derivan distinto**: la sal cambia de nombre, así que una
  contraseña de canal da una clave diferente. Un cliente antiguo y uno nuevo **no pueden mezclarse** en un canal con E2EE: todos
  deben usar la versión nueva de la web y de la app de escritorio.

**Variante local (desarrollo).** Para copiar y restaurar el compose de desarrollo en lugar del de producción:
`COTORRA_COMPOSE_FILES=infra/docker-compose.yml`. Los datos de desarrollo suelen ser desechables: si lo son, basta con
`docker compose -p <proyecto-anterior> -f infra/docker-compose.yml down -v` y levantar la pila nueva (esto sí borra los datos).

**Si cambia el dominio.** Actualiza `APP_DOMAIN` y `TURN_DOMAIN` (y el resto de dominios) en `infra/.env` antes del paso 5 y
apunta el DNS a la misma IP. Las apps de escritorio ya instaladas comprueban las actualizaciones en la URL con la que se
compilaron: si el dominio cambia, hay que publicar una versión compilada con la URL nueva en la URL anterior mientras siga
activa.

## Content-Security-Policy y Permissions-Policy

Solo en `APP_DOMAIN` (la web; los otros dominios no sirven HTML). Los dominios salen de las mismas variables del
Caddyfile:

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
connect-src 'self' wss://APP_DOMAIN wss://LIVEKIT_DOMAIN https://LIVEKIT_DOMAIN https://S3_DOMAIN;
img-src 'self' https://S3_DOMAIN; worker-src 'self' blob:;
frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'
```

(en la cabecera real va en una sola línea). Por qué cada excepción:

- **Sin `unsafe-inline` ni `unsafe-eval` (solo `wasm-unsafe-eval`, ver más abajo)**: el build emite un único `<script type="module">` y una hoja de estilos
  externos, y la interfaz no usa atributos `style`. Los estilos que `livekit-client` asigna por la API CSSOM
  (`elemento.style.x = ...`) no están sujetos a `style-src`.
- `script-src 'self' 'wasm-unsafe-eval'`: la supresión de ruido del micrófono (RNNoise, `web/src/voice/noise/`) compila
  WebAssembly en la página (`WebAssembly.compile`, una prueba previa que detecta un bloqueo de la CSP) y dentro de un
  AudioWorklet. `wasm-unsafe-eval` solo permite compilar y crear instancias de WebAssembly; **no** habilita `eval` ni
  `new Function`, que siguen prohibidos (`unsafe-eval` no se añade). Los dos worklets (RNNoise y la puerta de ruido) y el
  `.wasm` son archivos del build en `/assets/`, del mismo origen: no se cargan desde `data:` ni `blob:`, y
  `audioWorklet.addModule` se rige por `script-src`. Sin este valor la llamada sigue con la supresión del navegador y el
  panel muestra «No se pudo activar la supresión de ruido: se usa la del navegador.».
- `connect-src`: API y SignalR (mismo origen; `wss://APP_DOMAIN` por los navegadores que no cubren `wss` con `'self'`),
  la señalización de LiveKit (`wss`, y `https` porque `livekit-client` consulta `/rtc/v1/validate` por HTTPS al fallar o
  reintentar la conexión) y MinIO (PUT de las subidas prefirmadas y GET con `fetch` del audio de los sonidos por servidor). Los medios viajan por WebRTC (UDP/TCP/TURN), que la
  CSP no controla.
- `img-src`: las imágenes adjuntas se muestran desde MinIO por URL prefirmada. No hacen falta `blob:` ni `data:`.
- Audio y vídeo de la sala se pintan con `MediaStream` (`srcObject`), que no pasa por `media-src`.
- `worker-src 'self'`: el worker del cifrado de extremo a extremo (`livekit-client/e2ee-worker`) lo emite Vite como un
  archivo propio (`/assets/livekit-client.e2ee.worker-*.js`) y se sirve desde el mismo origen. Se comprobó en `dist/` que
  no usa WebAssembly, `eval` ni `new Function`, así que el worker en sí no necesita `wasm-unsafe-eval` ni `unsafe-eval`. `blob:` no lo
  necesita el cifrado; se conserva por si `livekit-client` crea algún otro worker desde `blob:`.
- Si añades una CDN, fuentes externas o analítica, añade solo ese origen a la directiva que corresponda; no abras `default-src`.

### CSP propia de `/idp` (Keycloak)

Esa política **no** se aplica en `/idp`: allí Caddy envía otra, y solo una (quita la de Keycloak con `header_down`; dos políticas se intersecarían):

```
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self';
form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'
```

- `script-src` y `style-src` con `'unsafe-inline'`: Keycloak incrusta el `kcContext` en un `<script>` en línea que cambia en cada petición (con
  `script-src 'self'` la página queda en blanco) y el tema usa un `<style>` fijo. Sin `'unsafe-eval'` ni recursos externos.
- `img-src data:`: el código QR del alta de la app de autenticación. Solo en `/idp`.
- Las passkeys (WebAuthn) no necesitan más directivas. El resto de la CSP de la app no cambia y no se aplica en `/idp`.
- **Riesgo aceptado** (mismo origen, decisión D-01): un XSS en una página de `/idp` correría en el origen de la app y podría pedir `/api/auth/refresh` con la
  cookie. Se mitiga porque `/idp` solo sirve páginas del tema, sin datos de otros usuarios, Keycloak escapa su contexto, no hay consola de cuenta
  ni recursos externos, y las versiones de Keycloak y Keycloakify van fijadas. La alternativa con subdominio está en «Keycloak».
- Caddy responde 404 a `/idp/admin*`, `/idp/realms/master*`, `/idp/realms/cotorra/account*` y `/idp/realms/cotorra/clients-registrations*`, aunque el
  gateway ya solo reenvía `/idp/realms/cotorra/*` y `/idp/resources/*`. Comprobado con la imagen de Caddy del ensayo, también con variantes
  (`/idp/ADMIN/`, `/idp//admin/`, `/idp/%61dmin/`, `/idp/Realms/Master`): 404.

`Permissions-Policy`: micrófono, captura de pantalla y cámara solo para el propio origen (`self`); geolocalización,
pagos, USB, serie, Bluetooth, HID, MIDI y sensores de movimiento desactivados.

Cómo se probó: stack de producción local (dominios `*.localhost` con TLS interno de Caddy) y Chromium con Playwright
escuchando `securitypolicyviolation`: registro, servidor y canales, mensaje por SignalR, subida y visualización de una
imagen adjunta, entrada a un canal de voz de dos usuarios (micrófono falso) y pantalla compartida vista por el otro
usuario. Cero violaciones; un control negativo (script en línea y `fetch` a un origen ajeno) sí se bloquea. Tras cambiar
el cliente web, repite esa comprobación: una violación aparece en la consola del navegador (`Refused to ...`).

Comprobación de la supresión de ruido: con la pila de producción local, registra `securitypolicyviolation` antes de entrar
(`document.addEventListener("securitypolicyviolation", (e) => console.log(e.violatedDirective, e.blockedURI))`), entra a un
canal de voz con la supresión activa (la del panel o la de Configuración > Voz y audio) y comprueba que no aparece ninguna
violación y que el panel no muestra el aviso de fallo. Control negativo: con la CSP anterior (`script-src 'self'`) debe verse una
violación de `script-src`, la llamada seguir conectada con la supresión del navegador y aparecer el aviso. Vite no envía CSP, así
que las pruebas e2e normales no lo cubren.

### Cliente de escritorio (`desktop/`)

La app de escritorio (Tauri v2) carga esta misma web. En Windows su puente nativo llama a `http://ipc.localhost/<comando>` con `fetch`;
esa URL **no** está en `connect-src` y no se ha añadido. Comprobado con esta misma CSP en la ventana de escritorio: el primer `fetch` se
bloquea (una violación en la consola, `Fetch API cannot load http://ipc.localhost/...`) y Tauri pasa solo a `postMessage`, que la CSP no
controla; `window.__TAURI__` (lo inyecta el motor, no la página) sigue disponible y todas las llamadas funcionan. Por eso no se
amplía la política de todos los navegadores por un aviso en la consola del escritorio. Si se quisiera evitar, la opción mínima sería
añadir `http://ipc.localhost` a `connect-src` (efecto: cualquier navegador podría conectarse a `ipc.localhost`, que resuelve al
equipo local); no se recomienda salvo que el aviso moleste.

### Cliente de escritorio: releases del auto-update

La app de escritorio comprueba `https://APP_DOMAIN/desktop/latest.json` (la URL sale de `COTORRA_APP_URL` al compilarla) y descarga
el ejecutable portable firmado que ese archivo indica. Caddy sirve `/desktop/*` desde `/srv/desktop`, que es el directorio del host
`COTORRA_DESKTOP_DIR` montado **de solo lectura** (`infra/docker-compose.prod.yml`; el contenedor nunca escribe ahí):

- `/desktop/latest.json`: `Cache-Control: no-cache` (el updater debe ver siempre la última versión).
- Cualquier otro archivo existente (`Cotorra_<versión>_x64-portable.exe` y su `.sig`): `public, max-age=31536000, immutable`; el nombre
  lleva la versión y no se reescribe. Un archivo que no existe da 404 sin cabecera de caché.
- Sin listado de directorio (`/desktop/` y `/desktop` dan 404) y sin alternativa SPA: el bloque `handle @desktop` va antes del
  `handle` de la web y es independiente, así que no choca con `/assets/*` ni con las rutas del cliente. Los archivos ocultos
  (`.*`) no se sirven.
- La CSP y el resto de cabeceras de seguridad se aplican igual (el updater lo descarga el lado nativo, no la página).

Publicar una versión (lo hace solo el «Despliegue automático al publicar una release», si está activado): copia al directorio el ejecutable `Cotorra_<versión>_x64-portable.exe` (el `.sig` es opcional: la firma va en `latest.json`) y, **al final**, `latest.json`. No hace falta reiniciar nada. El
procedimiento completo (generar la clave de firma, compilar y firmar, generar `latest.json`) está en
[../desktop/README.md](../desktop/README.md#publicar-una-versión-auto-update). Resumen de lo que importa al operar:

- La clave **privada** de firma nunca vive en el servidor ni en el repositorio: se firma en la máquina de compilación. Al servidor solo
  llegan archivos ya firmados. Quien pueda escribir en `COTORRA_DESKTOP_DIR` no puede hacer que se instale nada sin esa clave (la
  app verifica la firma con la clave pública fijada al compilar y que la versión firmada sea la anunciada), pero sí puede
  impedir actualizaciones: restringe el acceso a ese directorio.
- **Perder la clave privada impide actualizar las instalaciones existentes** (solo aceptan paquetes firmados con la pública con la
  que se compilaron): guárdala con copia de seguridad fuera del repositorio y del servidor.
- Los archivos de `desktop-releases/` no entran en las copias de `infra/backup.sh` (son regenerables desde la compilación; guarda
  los ejecutables si quieres poder volver a publicar una versión concreta).

Cómo se comprobó: stack de producción local con dominios `*.localhost`: `latest.json` con `no-cache`, ejecutable de prueba con caché
larga, 404 sin listado en `/desktop/`, y el SPA y `/assets/*` intactos.

## Pendiente (partes siguientes de la Fase 6)

Nada anotado por ahora.

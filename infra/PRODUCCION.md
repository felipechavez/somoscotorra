# Despliegue en producción (un VPS)

Stack de `infra/docker-compose.prod.yml`: Caddy (TLS automático y proxy), gateway (puerta de entrada de la API), API,
PostgreSQL, Redis, MinIO y LiveKit. Cadena de peticiones de la API: Caddy → gateway → API.
Es independiente del compose de desarrollo.

## Requisitos

- Un VPS Linux con Docker y el plugin de Compose, e IP pública fija.
- Cuatro registros DNS **A** hacia esa IP (los nombres son tuyos; los de abajo son ejemplos):

| Variable | Ejemplo | Uso |
|---|---|---|
| `APP_DOMAIN` | `chat.example.com` | Cliente web y API (mismo origen) |
| `LIVEKIT_DOMAIN` | `lk.example.com` | Señalización de LiveKit (`wss`) |
| `TURN_DOMAIN` | `turn.example.com` | TURN/TLS para redes restrictivas |
| `S3_DOMAIN` | `files.example.com` | URL prefirmadas de los adjuntos (MinIO) |

Los DNS deben resolver antes del primer arranque: Caddy pide los certificados a Let's Encrypt (HTTP-01 por el 80).

## Firewall

Abre solo estos puertos del VPS:

| Puerto | Protocolo | Servicio |
|---|---|---|
| 80 | TCP | Caddy (retos ACME y redirección a HTTPS) |
| 443 | TCP | Caddy: web, API, LiveKit y TURN/TLS (por SNI) |
| 7881 | TCP | LiveKit RTC (alternativa por TCP) |
| 7882 | UDP | LiveKit RTC (medios) |
| 3478 | UDP | TURN/UDP |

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

Opcional: `COTORRA_DESKTOP_DIR` (ruta absoluta en el host) es el directorio de las releases de la app de escritorio; ver
«Cliente de escritorio: releases del auto-update». Por defecto, `infra/desktop-releases/` (ignorado por git; Docker lo crea vacío
si no existe).

La subred de Docker es `172.29.240.0/24`, con dos IP fijas: Caddy en `172.29.240.2` (la única en la que confía el
gateway para `X-Forwarded-For`) y el gateway en `172.29.240.3` (la única en la que confía la API). Si choca con otra red
del servidor, cámbiala en el compose: hay que tocar la subred, `ipv4_address` de Caddy y del gateway y los dos
`ForwardedHeaders__KnownProxies__0` (el del gateway apunta a Caddy y el de la API, al gateway).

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

Con el despliegue automático activado (abajo) el clon queda en un tag (*detached HEAD*), así que `git pull` ya no sirve:
para actualizar a mano, `git fetch --tags && git checkout X.Y.Z` y el mismo `up -d --build`.

## Despliegue automático al publicar una release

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

No toca `infra/.env`, las copias ni los volúmenes. No reinicia los contenedores cuyo único cambio sea un archivo montado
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

## Copias de seguridad y restauración

Dos scripts de Bash para el VPS (no hay un servicio con cron dentro de Docker): `infra/backup.sh` y
`infra/restore.sh`, con la lógica común en `infra/backup-common.sh`. Activa el bit de ejecución una vez por clon:

```
chmod +x infra/backup.sh infra/restore.sh
```

**Qué se copia.** PostgreSQL (`pg_dump` en formato custom, contiene usuarios, servidores, mensajes y metadatos de
adjuntos) y los objetos del bucket de MinIO `somoscotorra-attachments` (`mc mirror`, con la imagen `pgsty/mc`, un fork de terceros como el servidor MinIO del compose (`pgsty/minio`), porque MinIO dejó de publicar imágenes oficiales; fijada por
versión y digest, ejecutada en la red de Docker del proyecto). **No se copian Redis ni LiveKit**: su estado es
efímero (presencia, conexiones, estado de voz y salas activas) y se reconstruye solo; las claves de LiveKit y los
secretos viven en `infra/.env`, que **sí debes guardar aparte** (gestor de contraseñas o similar): sin él la copia
no sirve de nada. El tipo de contenido de los adjuntos se guarda en la base, no en el objeto, así que el espejo no
pierde nada necesario.

**Dónde quedan.** En `BACKUP_DIR` (por defecto `/var/backups/somoscotorra`, fuera del repositorio; también se puede fijar en
`infra/.env`, ver `infra/env.prod.example`). Cada copia es un directorio con la fecha UTC como nombre
(`AAAAMMDDTHHMMSSZ`) con `postgres.dump` y `minio/<bucket>/...`. Los archivos y directorios de la copia son 600/700 (el script fuerza los permisos tras el espejo de MinIO, que crea 644/755). La copia se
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

1. Valida la copia (`pg_restore --list` y los directorios de MinIO) **antes de tocar nada**; si falla, no cambia nada y la API sigue en marcha.
2. Restaura PostgreSQL en una base nueva `somoscotorra_restore` (`--single-transaction --exit-on-error`) con la API aún en marcha.
   Si falla, descarta esa base temporal: la original queda intacta.
3. Para la API, copia los objetos al bucket (`mc mirror --remove`) y, en una transacción, cierra conexiones y renombra la base
   actual a `somoscotorra_prev_<AAAAMMDDHHMMSS>` y la restaurada a `somoscotorra`. La base queda **exactamente** como en la copia
   (no sobreviven tablas ni migraciones posteriores a ella).
4. Arranca la API y espera a que esté sana.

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

La base anterior **se conserva** (`somoscotorra_prev_*`) por seguridad y ocupa disco. Cuando compruebes que todo está bien, bórrala:

```
docker compose -f infra/docker-compose.prod.yml exec -T postgres psql -U somoscotorra -d postgres -c '\l'
docker compose -f infra/docker-compose.prod.yml exec -T postgres psql -U somoscotorra -d postgres -c 'DROP DATABASE "somoscotorra_prev_20261207031700"'
```

Recuperación completa en un servidor nuevo: instala Docker, clona el repositorio, restaura `infra/.env`, copia el
directorio de la copia al nuevo `BACKUP_DIR`, arranca el stack con `docker compose -f infra/docker-compose.prod.yml up -d --build`
(la API crea el esquema y migra a la versión actual en una base vacía) y ejecuta `./infra/restore.sh <copia>`: la base
restaurada, con el esquema de la copia, sustituye por completo a la recién creada (que queda como `somoscotorra_prev_*`), y la
API vuelve a arrancar con su `Database__MigrateOnStartup`, que aplica las migraciones pendientes si la copia es más
antigua que el código.

Probado: ida y vuelta en un stack local (también con una tabla creada después de la copia, que no sobrevive) (usuario, servidor y un objeto de MinIO creados, copia, `down -v` para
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
  reintentar la conexión) y MinIO (PUT de las subidas prefirmadas). Los medios viajan por WebRTC (UDP/TCP/TURN), que la
  CSP no controla.
- `img-src`: las imágenes adjuntas se muestran desde MinIO por URL prefirmada. No hacen falta `blob:` ni `data:`.
- Audio y vídeo de la sala se pintan con `MediaStream` (`srcObject`), que no pasa por `media-src`.
- `worker-src 'self'`: el worker del cifrado de extremo a extremo (`livekit-client/e2ee-worker`) lo emite Vite como un
  archivo propio (`/assets/livekit-client.e2ee.worker-*.js`) y se sirve desde el mismo origen. Se comprobó en `dist/` que
  no usa WebAssembly, `eval` ni `new Function`, así que el worker en sí no necesita `wasm-unsafe-eval` ni `unsafe-eval`. `blob:` no lo
  necesita el cifrado; se conserva por si `livekit-client` crea algún otro worker desde `blob:`.
- Si añades una CDN, fuentes externas o analítica, añade solo ese origen a la directiva que corresponda; no abras `default-src`.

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

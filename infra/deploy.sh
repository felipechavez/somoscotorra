#!/usr/bin/env bash
# Despliegue de una release en el VPS. Lo lanza el job `deploy` de .github/workflows/release.yml por SSH, como comando
# forzado de authorized_keys (la clave no da una shell). Guía: infra/PRODUCCION.md («Despliegue automático»).
#
#   Uso: deploy.sh <ruta-absoluta-del-clon>
#   Versión a desplegar (X.Y.Z): SSH_ORIGINAL_COMMAND, el comando que pidió el cliente SSH.
#   Entrada estándar: un tar con Cotorra_<versión>_x64-portable.exe y latest.json.
#
# Se instala FUERA del clon (una copia propiedad de root): el checkout no lo cambia mientras se ejecuta y volver a un
# tag anterior no lo elimina. Si este archivo cambia en el repositorio, hay que reinstalarlo a mano.
# Sale con código distinto de 0 si algo falla.
set -euo pipefail

# Topes (el portable ocupa mucho menos) para no llenar el disco con lo que llegue: MAX_PAYLOAD_BYTES limita la entrada y
# cada archivo extraído del tar; MAX_MANIFEST_BYTES, latest.json.
MAX_PAYLOAD_BYTES=$((200 * 1024 * 1024))
MAX_MANIFEST_BYTES=$((64 * 1024))
WORK=""
LOGFILE=""
PUBLISHED=""

# Un fallo al escribir (SSH cortado) no debe abortar un despliegue a medias.
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" || true; }
die() { log "ERROR: $*" >&2; exit 1; }
cleanup() {
  local status=$?
  # El resultado queda en el servidor aunque la sesión SSH ya no exista. El éxito no se deduce de $?: si una señal
  # (SIGTERM) interrumpe el script, aquí vale 0.
  if [[ -n "$LOGFILE" ]]; then
    if [[ -n "$PUBLISHED" ]]; then
      log "RESULTADO: correcto; versión publicada." >> "$LOGFILE" || true
    else
      ((status != 0)) || status="desconocido, interrumpido"
      log "RESULTADO: fallido (código $status); latest.json no se ha actualizado." >> "$LOGFILE" || true
    fi
  fi
  if [[ -n "$WORK" ]]; then rm -rf -- "$WORK"; fi
}

# Todo dentro de main: bash lee la función entera antes de ejecutarla.
main() {
  # El checkout y el contexto de build deben poder leerlos los contenedores (p. ej. prometheus.yml no corre como root).
  umask 022
  export LC_ALL=C GIT_TERMINAL_PROMPT=0

  [[ $# -eq 1 ]] || die "uso: deploy.sh <ruta-absoluta-del-clon>"
  local repo="${1%/}" tag="${SSH_ORIGINAL_COMMAND-}"
  # Entrada no fiable: no se repite en el mensaje ni se usa antes de validarla.
  [[ "$tag" =~ ^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$ ]] || die "versión no válida (se espera X.Y.Z, sin nada más)."
  [[ "$repo" == /* && -d "$repo/.git" ]] || die "$repo no es la ruta absoluta de un clon de git."

  local env_file="$repo/infra/.env"
  [[ -f "$env_file" ]] || die "no existe $env_file."
  [[ -f "$repo/infra/backup.sh" && -f "$repo/infra/backup-common.sh" ]] || die "faltan los scripts de copia en $repo/infra."

  if command -v flock >/dev/null 2>&1; then
    exec 8>"$repo/.git/cotorra-deploy.lock"
    flock -n 8 || die "ya hay otro despliegue en curso."
  fi

  # Mismo lector de infra/.env que las copias, en una subshell para no heredar su umask.
  local desktop_dir
  # shellcheck source=backup-common.sh
  desktop_dir="$(source "$repo/infra/backup-common.sh"; env_file_get COTORRA_DESKTOP_DIR)"
  desktop_dir="${desktop_dir:-./desktop-releases}"
  # Como compose: las rutas relativas parten del directorio del compose.
  [[ "$desktop_dir" == /* ]] || desktop_dir="$repo/infra/${desktop_dir#./}"
  [[ -d "$desktop_dir" && -w "$desktop_dir" ]] \
    || die "$desktop_dir no existe o este usuario no puede escribir en él (COTORRA_DESKTOP_DIR)."

  # Dentro del propio directorio (mismo sistema de archivos: el mv final es atómico). Caddy no sirve rutas ocultas.
  trap cleanup EXIT
  WORK="$(mktemp -d "$desktop_dir/.deploy.XXXXXX")"

  # 1. Recibir y validar los archivos antes de tocar nada. Después, nada más lee la entrada estándar.
  local exe="Cotorra_${tag}_x64-portable.exe" payload="$WORK/payload.tar" size entries name
  head -c "$((MAX_PAYLOAD_BYTES + 1))" > "$payload"
  size="$(wc -c < "$payload")"
  ((size > 0)) || die "no ha llegado ningún archivo."
  ((size <= MAX_PAYLOAD_BYTES)) || die "la entrada supera el máximo de $MAX_PAYLOAD_BYTES bytes."
  # Solo tar sin comprimir: si no, el tope de la entrada no diría nada de lo que ocupa. La marca ustar descarta lo que no
  # parece un tar, pero se puede falsificar; lo que impide descomprimir es leerlo siempre por la entrada estándar (-f -),
  # donde GNU tar no lo hace por su cuenta y falla.
  [[ "$(head -c 262 "$payload" | tail -c 5 | tr -d '\0')" == ustar ]] || die "la entrada no es un tar sin comprimir."
  entries="$(tar -tf - < "$payload" | sort)" || die "la entrada no es un tar sin comprimir válido."
  [[ "$entries" == "$(printf '%s\n' "$exe" latest.json | sort)" ]] \
    || die "el tar debe contener exactamente $exe y latest.json."
  if tar -tvf - < "$payload" | cut -c1 | grep -qv '^-$'; then die "el tar solo puede contener archivos normales."; fi
  mkdir "$WORK/files"
  local limit status
  for name in "$exe" latest.json; do
    limit=$MAX_PAYLOAD_BYTES
    [[ "$name" != latest.json ]] || limit=$MAX_MANIFEST_BYTES
    # -O: el contenido sale por stdout; el tar no crea rutas en el disco. head corta lo que se escribe: un archivo
    # disperso ocupa en el tar mucho menos de lo que mide.
    status=0
    tar -xOf - "$name" < "$payload" | head -c "$((limit + 1))" > "$WORK/files/$name" || status=$?
    size="$(wc -c < "$WORK/files/$name")"
    ((size <= limit)) || die "$name supera el máximo de $limit bytes."
    ((status == 0)) || die "no se pudo extraer $name."
    ((size > 0)) || die "$name está vacío."
  done
  grep -Eq "\"version\"[[:space:]]*:[[:space:]]*\"${tag//./\\.}\"" "$WORK/files/latest.json" \
    || die "latest.json no anuncia la versión $tag."
  grep -Fq "/desktop/$exe\"" "$WORK/files/latest.json" || die "latest.json no apunta a $exe."

  # 2. Comprobar el clon antes de tocar nada. Solo se descarga la referencia del tag.
  local dirty head target
  dirty="$(git -C "$repo" status --porcelain --untracked-files=no)"
  [[ -z "$dirty" ]] || die "el clon tiene cambios locales en archivos versionados; no se despliega:"$'\n'"$dirty"
  git -C "$repo" fetch --quiet --no-tags origin "+refs/tags/$tag:refs/tags/$tag" < /dev/null \
    || die "no se pudo descargar el tag $tag; no se ha desplegado nada."
  head="$(git -C "$repo" rev-parse HEAD)"
  target="$(git -C "$repo" rev-parse "refs/tags/$tag^{commit}")"
  # Lo que hay en el clon debe estar contenido en el tag: si no, se perdería código (una versión posterior o commits sin
  # publicar) sobre una base cuyas migraciones no se deshacen.
  git -C "$repo" merge-base --is-ancestor "$head" "$target" \
    || die "el clon (${head:0:12}) tiene commits que la versión $tag no contiene; no se ha desplegado nada. Qué hacer: infra/PRODUCCION.md, «El clon tiene commits que la versión no contiene»."

  # 3. Copia de seguridad con la versión que está en marcha.
  log "Copia de seguridad previa..."
  bash "$repo/infra/backup.sh" < /dev/null || die "la copia de seguridad ha fallado; no se ha desplegado nada."
  if [[ "$head" == "$target" ]]; then
    log "AVISO: el clon ya estaba en $tag (reintento o checkout manual): esta copia puede no ser la previa a la versión. Para volver atrás usa la del primer intento o la que anotaste antes del checkout (infra/PRODUCCION.md, «Volver atrás»)."
  else
    log "La copia recién creada es la previa a $tag: es la que hay que restaurar si vuelves atrás."
  fi

  # 4. Exactamente el tag pedido. No toca los archivos ignorados (infra/.env, desktop-releases).
  log "Actualizando el código a $tag..."
  # Desde aquí se termina aunque se corte la sesión SSH o se cancele el job.
  trap '' HUP PIPE
  LOGFILE="$repo/.git/cotorra-deploy-$tag.log"
  log "INICIO del despliegue de $tag." >> "$LOGFILE"
  git -C "$repo" checkout --quiet --detach --no-overwrite-ignore "refs/tags/$tag" < /dev/null \
    || die "no se pudo cambiar al tag $tag; los contenedores no se han tocado."
  [[ "$(git -C "$repo" rev-parse HEAD)" == "$target" ]] || die "el clon no ha quedado en el tag $tag."
  if [[ -f "$repo/infra/deploy.sh" ]] && ! cmp -s "${BASH_SOURCE[0]}" "$repo/infra/deploy.sh"; then
    log "AVISO: infra/deploy.sh de $tag difiere del script instalado; reinstálalo (infra/PRODUCCION.md)."
  fi

  # 5. Levantar y esperar a que todos los servicios estén sanos. La salida de compose se queda en el servidor: no llega a
  # los logs de GitHub ni depende de que la sesión SSH siga abierta.
  local compose=(docker compose --env-file "$env_file" -f "$repo/infra/docker-compose.prod.yml")
  log "Construyendo y levantando los servicios (salida en $LOGFILE)..."
  if ! "${compose[@]}" up -d --build --wait --wait-timeout 600 < /dev/null >> "$LOGFILE" 2>&1; then
    "${compose[@]}" ps < /dev/null >> "$LOGFILE" 2>&1 || true
    die "el despliegue de $tag ha fallado; revisa $LOGFILE y los logs de los servicios en el servidor. El clon queda en $tag y no se ha publicado el portable."
  fi

  # 6. Publicar el escritorio: latest.json al final, para que nunca apunte a un archivo que aún no está.
  chmod 644 "$WORK/files/$exe" "$WORK/files/latest.json"
  mv -f -- "$WORK/files/$exe" "$desktop_dir/$exe"
  # Sin interrupciones entre el mv y la marca: el resultado anotado coincide con lo publicado.
  trap '' TERM INT
  mv -f -- "$WORK/files/latest.json" "$desktop_dir/latest.json"
  PUBLISHED=1
  log "Desplegada la versión $tag."
}

main "$@"
exit

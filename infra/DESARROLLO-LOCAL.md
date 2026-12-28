# Desarrollo local con Keycloak

Cómo levantar la aplicación en local con Keycloak (plan 008). Para uso diario, ejecuta el script `infra/levantar-local.ps1`; los pasos manuales están abajo por si hace falta.

## Antes de empezar

- Para el stack de la carpeta principal (`D:\Desarrollo\somoscotorra`). Los dos compose declaran el mismo proyecto (`somoscotorra`), así que comparten nombres de contenedor, volúmenes y puertos:

  ```powershell
  Set-Location "D:\Desarrollo\somoscotorra"
  docker compose -f infra/docker-compose.yml down
  ```

  No añadas `-v`: borraría los datos de la aplicación.

- El archivo `infra/.env` no está en git. En el worktree hay que copiarlo desde la carpeta principal:

  ```powershell
  Copy-Item "D:\Desarrollo\somoscotorra\infra\.env" "D:\Desarrollo\somoscotorra-kc\infra\.env"
  ```

- Comprueba que `infra/.env` tiene valores (no vacíos) para:
  - `KEYCLOAK_DB_PASSWORD`
  - `KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD`
  - `OIDC_CLIENT_SECRET`
  - `IDP_ADMIN_CLIENT_SECRET`
  - `AUTH_MODE=dual` (el login de siempre sigue funcionando)
  - `WEBAUTHN_RP_ID=localhost`

  No pegues los valores en ningún sitio.

## Uso diario: el script

```powershell
Set-Location "D:\Desarrollo\somoscotorra-kc"
.\infra\levantar-local.ps1
```

Parámetros:
- `-ResetKeycloak`: borra la base de datos de Keycloak para que el realm se reimporte. Borra también los usuarios de prueba de Keycloak. No toca los datos de la aplicación.
- `-SinWeb`: levanta solo el backend, sin Vite.
- `-Confirmar`: no pide confirmación antes de continuar.

El script comprueba el `.env`, levanta la base de datos, construye la API y Keycloak, espera a que estén sanos y arranca Vite en una ventana nueva. Si ya hay un Vite escuchando en el puerto 5173 (por ejemplo, la ventana de una ejecución anterior), no abre otra y avisa si ese Vite es de otra carpeta. Para parar Vite, cierra su ventana.

## Pasos manuales

1. Levantar la base de datos:

   ```powershell
   docker compose -f infra/docker-compose.yml up -d postgres
   ```

2. Solo si hay que reimportar el realm (por ejemplo, tras cambiar `infra/keycloak/realm-cotorra.json` o algún secreto de Keycloak). Primero hay que parar Keycloak, porque Postgres no borra una base con conexiones abiertas:

   ```powershell
   docker compose -f infra/docker-compose.yml stop keycloak gateway
   docker compose -f infra/docker-compose.yml exec postgres psql -U somoscotorra -d somoscotorra -c "DROP DATABASE IF EXISTS keycloak;"
   ```

3. Levantar todo:

   ```powershell
   docker compose -f infra/docker-compose.yml up -d --build
   docker compose -f infra/docker-compose.yml ps
   ```

   Keycloak tarda cerca de un minuto en estar listo.

4. La web, en otra terminal:

   ```powershell
   Set-Location "D:\Desarrollo\somoscotorra-kc\web"
   npm ci
   npm run dev
   ```

## Recuperación de contraseña por correo

«¿La olvidaste?» (plan 015) funciona en local con Mailpit, un buzón de pruebas del compose: ningún correo sale a Internet y se leen en
http://127.0.0.1:8025. El script la activa en el realm (paso 5c). A mano, con Keycloak en marcha:

```powershell
$env:RECOVERY_SMTP_PASSWORD_READY = docker compose -f infra/docker-compose.yml exec -T keycloak bash -c '[ -f $KC_VAULT_DIR/cotorra_smtp-password ] && [ -s $KC_VAULT_DIR/cotorra_smtp-password ] && echo true'
docker compose -f infra/docker-compose.yml run --rm --build --no-deps -T keycloak-recovery --check
docker compose -f infra/docker-compose.yml run --rm --no-deps -T keycloak-recovery --apply
Remove-Item Env:RECOVERY_SMTP_PASSWORD_READY -ErrorAction SilentlyContinue
```

`--check` sale con 1 si falta algo. Solo si quieres apagar la función:

```powershell
docker compose -f infra/docker-compose.yml run --rm --build --no-deps -T keycloak-recovery --off
```

Usa el administrador local (`KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD`), así que no
hace falta crear uno temporal. Para recuperar una cuenta hace falta que tenga segundo factor. La guía para producción está en
[PRODUCCION.md](PRODUCCION.md), «Recuperación de contraseña por correo».

## Direcciones

- Aplicación: http://localhost:5173
- Keycloak por el gateway: http://localhost:8080/idp
- Keycloak directo y consola de administración (solo local): http://127.0.0.1:8090
- Buzón de correo de pruebas (Mailpit): http://127.0.0.1:8025

## Qué funciona y qué no

- Con `AUTH_MODE=dual` la aplicación entra con usuario y contraseña de siempre.
- El botón de entrar con Keycloak desde la web aún no existe (incremento 5). El flujo de Keycloak se puede recorrer desde `/idp` o llamando a la API.

## Registro cerrado

El realm `cotorra` se importa con `registrationAllowed: false` (RF-29): Keycloak no muestra «Regístrate» propio ni sirve su página de registro. Las cuentas nuevas las crea la API (`POST /api/auth/oidc/register`) con una invitación válida, desde el formulario `/register` de la aplicación (o `/invite/<código>`); después la persona entra por Keycloak, donde da de alta el segundo factor.

Keycloak solo importa el realm la primera vez, así que **un realm ya importado con el registro abierto sigue abierto** hasta que se cierre de una de estas formas:

- Reimportarlo: `.\infra\levantar-local.ps1 -ResetKeycloak` (borra los usuarios de prueba de Keycloak, no los datos de la aplicación).
- Desde la consola de administración, que solo es accesible en `http://127.0.0.1:8090`: realm `cotorra`, «Realm settings», pestaña «Login», y apagar «User registration». La cuenta de servicio de la API no puede hacerlo (no tiene `manage-realm`): da 403, a propósito.

En producción la consola no se publicará: se llegará solo por un túnel SSH, y la guía de producción lo detallará cuando se despliegue Keycloak (todavía no está en `docker-compose.prod.yml`).

## Problemas frecuentes

### `keycloak-db-init` termina con «exit 2» y la API queda `unhealthy`

Si el log dice `password authentication failed for user "somoscotorra"`, la contraseña de `POSTGRES_PASSWORD` del `.env` no coincide con la que tiene la base. Postgres solo la fija al crear el volumen, así que cambiar el `.env` después no la actualiza.

Para alinearla sin perder datos, fija la contraseña con el valor que el contenedor de Postgres recibió del `.env`. No se muestra ni hay que copiarla, así que se evitan errores de comillas o espacios. Ejecútalo en Git Bash:

```bash
docker exec -i somoscotorra-postgres-1 sh -c 'psql -U somoscotorra -d somoscotorra -v ON_ERROR_STOP=1 -q' <<'SQL'
\getenv pw POSTGRES_PASSWORD
ALTER ROLE somoscotorra PASSWORD :'pw';
SQL
```

Después vuelve a ejecutar `.\infra\levantar-local.ps1`. Como el volumen se comparte con la carpeta principal, el arreglo vale para las dos.

Para ver el log: `docker logs somoscotorra-keycloak-db-init-1`.

### La consola de administración dice «Timeout when waiting for 3rd party check iframe message»

El realm `master` está usando la dirección pública (`KC_HOSTNAME`, que pasa por el gateway, y el gateway bloquea `master` a propósito). Hay que decirle que use la de administración. El script lo hace solo; a mano, en Git Bash:

```bash
export MSYS_NO_PATHCONV=1
docker exec somoscotorra-keycloak-1 bash -c '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080/idp --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" --config /tmp/kcadm.config >/dev/null && /opt/keycloak/bin/kcadm.sh update realms/master -s attributes.frontendUrl=http://127.0.0.1:8090/idp --config /tmp/kcadm.config; rm -f /tmp/kcadm.config'
```

El ajuste se guarda en la base de Keycloak, así que `-ResetKeycloak` lo borra y hay que volver a aplicarlo. El realm `cotorra` de la aplicación no cambia.

## Parar

```powershell
Set-Location "D:\Desarrollo\somoscotorra-kc"
docker compose -f infra/docker-compose.yml down
```

Sin `-v`, para conservar los datos.

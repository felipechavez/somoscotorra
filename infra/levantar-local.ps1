<#
.SYNOPSIS
Levanta el entorno local de Cotorra: Postgres, el resto del compose (con Keycloak) y el cliente web.

.PARAMETER ResetKeycloak
Borra la base de datos keycloak (se pierden los usuarios de prueba de Keycloak).

.PARAMETER SinWeb
No arranca el cliente web (npm run dev).

.PARAMETER Confirmar
No pide confirmaciones interactivas.
#>
[CmdletBinding()]
param(
    [switch]$ResetKeycloak,
    [switch]$SinWeb,
    [switch]$Confirmar
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$infra = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$compose = Join-Path $infra 'docker-compose.yml'
$envFile = Join-Path $infra '.env'
$webDir = Join-Path $repo 'web'
$carpetaPrincipal = 'D:\Desarrollo\somoscotorra'

function Escribir-Paso($texto) { Write-Host ''; Write-Host ('== ' + $texto) -ForegroundColor Cyan }

# Ejecuta un comando nativo sin que el stderr de docker/npm aborte el script
# y comprueba el codigo de salida.
function Invocar-Nativo {
    param([string]$Descripcion, [scriptblock]$Comando)
    $previo = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $Comando } finally { $ErrorActionPreference = $previo }
    if ($LASTEXITCODE -ne 0) {
        throw ('Fallo: ' + $Descripcion + ' (codigo ' + $LASTEXITCODE + ').')
    }
}

function Obtener-Salida {
    param([scriptblock]$Comando)
    $previo = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $salida = & $Comando } finally { $ErrorActionPreference = $previo }
    if ($LASTEXITCODE -ne 0) { return $null }
    return $salida
}

function Estado-Servicio($servicio) {
    $id = Obtener-Salida { docker compose -f $compose ps -q $servicio }
    if (-not $id) { return 'ausente' }
    $id = ($id | Select-Object -First 1)
    $estado = Obtener-Salida { docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $id }
    if (-not $estado) { return 'desconocido' }
    return ($estado | Select-Object -First 1).Trim()
}

function Esperar-Servicio {
    param([string]$Servicio, [int]$Segundos, [string[]]$Validos)
    $limite = (Get-Date).AddSeconds($Segundos)
    while ((Get-Date) -lt $limite) {
        $estado = Estado-Servicio $Servicio
        if ($Validos -contains $estado) { return $true }
        Start-Sleep -Seconds 3
    }
    return $false
}

function Confirmar-Continuar($mensaje) {
    if ($Confirmar) { return }
    if (-not [Environment]::UserInteractive) { throw 'Modo no interactivo: usa -Confirmar para continuar.' }
    $r = Read-Host ($mensaje + ' Continuar? (s/N)')
    if ($r -notmatch '^[sS]') { throw 'Cancelado por el usuario.' }
}

# 1. Comprobar infra\.env (solo se valida que no este vacio; nunca se imprimen valores)
Escribir-Paso 'Comprobando infra\.env'
if (-not (Test-Path -LiteralPath $envFile)) {
    throw 'No existe infra\.env. Copia infra\.env.example a infra\.env y rellena los secretos.'
}
$requeridas = @('KEYCLOAK_DB_PASSWORD', 'KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD', 'OIDC_CLIENT_SECRET',
    'IDP_ADMIN_CLIENT_SECRET', 'AUTH_MODE', 'WEBAUTHN_RP_ID')
$definidas = @{}
foreach ($linea in Get-Content -LiteralPath $envFile) {
    if ($linea -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
        $valor = $Matches[2].Trim().Trim('"').Trim("'")
        if ($valor.Length -gt 0) { $definidas[$Matches[1]] = $true }
    }
}
foreach ($nombre in $requeridas) {
    if (-not $definidas.ContainsKey($nombre)) {
        throw ('Falta en infra\.env, o esta vacia, la variable: ' + $nombre)
    }
}
Write-Host 'infra\.env tiene las variables necesarias.'

# 2. Avisar si la carpeta principal tiene contenedores en marcha
Escribir-Paso 'Buscando contenedores de la carpeta principal'
function Normalizar-Ruta($ruta) { return ([string]$ruta).Replace('/', '\').TrimEnd('\').ToLowerInvariant() }
$miCarpeta = Normalizar-Ruta $infra
$candidatos = Obtener-Salida { docker ps --filter 'label=com.docker.compose.project=somoscotorra' --format '{{.Names}}|{{.Label "com.docker.compose.project.working_dir"}}' }
$enMarcha = @()
foreach ($c in @($candidatos)) {
    if (-not $c) { continue }
    $partes = ([string]$c).Split('|', 2)
    $dirContenedor = ''
    if ($partes.Count -gt 1) { $dirContenedor = $partes[1] }
    if ((Normalizar-Ruta $dirContenedor) -ne $miCarpeta) { $enMarcha += $partes[0] }
}
if ($enMarcha.Count -gt 0) {
    Write-Warning ('Hay contenedores del proyecto somoscotorra que pertenecen a otra carpeta (probablemente la principal, ' + $carpetaPrincipal + '):')
    $enMarcha | ForEach-Object { Write-Host ('  ' + $_) }
    Write-Warning 'Pueden chocar en puertos con este entorno. Paralos desde esa carpeta con: docker compose -f infra/docker-compose.yml down (sin -v).'
    Confirmar-Continuar 'Hay contenedores de la carpeta principal en marcha.'
} else {
    Write-Host 'No hay contenedores de otra carpeta en marcha.'
}

# 3. Postgres
Escribir-Paso 'Levantando postgres'
Invocar-Nativo 'docker compose up -d postgres' { docker compose -f $compose up -d postgres }
if (-not (Esperar-Servicio -Servicio 'postgres' -Segundos 60 -Validos @('healthy'))) {
    throw 'postgres no llego a healthy en 60 segundos.'
}
Write-Host 'postgres esta healthy.'

# 4. Reinicio opcional de Keycloak
if ($ResetKeycloak) {
    Escribir-Paso 'Reiniciando la base de datos de Keycloak'
    Write-Warning 'Se borrara la base de datos keycloak: se pierden los usuarios de prueba de Keycloak.'
    Confirmar-Continuar 'Se va a borrar la base de datos keycloak.'
    Write-Host 'Parando keycloak y gateway para liberar las conexiones a la base de datos.'
    Invocar-Nativo 'docker compose stop keycloak gateway' { docker compose -f $compose stop keycloak gateway }
    Invocar-Nativo 'DROP DATABASE keycloak' {
        docker compose -f $compose exec -T postgres psql -U somoscotorra -d somoscotorra -c 'DROP DATABASE IF EXISTS keycloak;'
    }
}

# 5. Resto del compose
Escribir-Paso 'Levantando el compose completo'
function Mostrar-LogsKeycloak {
    Write-Warning 'Ultimas 40 lineas de los logs de keycloak-db-init y keycloak:'
    Obtener-Salida { docker compose -f $compose logs --tail 40 keycloak-db-init } | ForEach-Object { Write-Host $_ }
    Obtener-Salida { docker compose -f $compose logs --tail 40 keycloak } | ForEach-Object { Write-Host $_ }
}
try {
    Invocar-Nativo 'docker compose up -d --build' { docker compose -f $compose up -d --build }
} catch {
    Mostrar-LogsKeycloak
    throw
}
$listo = Esperar-Servicio -Servicio 'keycloak' -Segundos 180 -Validos @('healthy', 'running')
Invocar-Nativo 'docker compose ps' { docker compose -f $compose ps }
if (-not $listo) {
    Write-Warning 'keycloak no llego a healthy ni running en 3 minutos.'
    Mostrar-LogsKeycloak
    throw 'keycloak no arranco.'
}

# 5b. frontendUrl del realm master (consola de administracion directa en 127.0.0.1:8090).
# Las credenciales se leen dentro del contenedor; el script solo se pasa por stdin.
Escribir-Paso 'Ajustando frontendUrl del realm master'
$urlAdmin = 'http://127.0.0.1:8090/idp'
$scriptKcadm = '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080/idp --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" --config /tmp/kcadm.config >/dev/null && /opt/keycloak/bin/kcadm.sh update realms/master -s attributes.frontendUrl=' + $urlAdmin + ' --config /tmp/kcadm.config; rc=$?; rm -f /tmp/kcadm.config; exit $rc #'
try {
    $previo = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $scriptKcadm | docker compose -f $compose exec -T keycloak bash -s } finally { $ErrorActionPreference = $previo }
    if ($LASTEXITCODE -ne 0) {
        Write-Warning ('No se pudo fijar frontendUrl del realm master (codigo ' + $LASTEXITCODE + '). La app funciona, pero la consola de administracion directa puede fallar.')
    } else {
        $issuer = ''
        try { $issuer = [string](Invoke-RestMethod -Uri 'http://127.0.0.1:8090/idp/realms/master/.well-known/openid-configuration' -TimeoutSec 15).issuer } catch { }
        if ($issuer.StartsWith($urlAdmin)) {
            Write-Host ('frontendUrl aplicado; issuer del realm master: ' + $issuer)
        } else {
            Write-Warning ('El issuer del realm master no empieza por ' + $urlAdmin + ' (es: ' + $issuer + '). La consola de administracion puede fallar.')
        }
    }
} catch {
    Write-Warning ('No se pudo ajustar frontendUrl del realm master: ' + $_.Exception.Message)
}

# 5c. Recuperacion de contrasena por correo (plan 015). Contenedor de un solo uso en la red de Keycloak, con el
# administrador local; el correo va a Mailpit salvo que infra\.env defina SMTP_*. Repetirlo no cambia nada.
Escribir-Paso 'Activando la recuperacion de contrasena por correo'
# El indicador dice si el Keycloak en marcha tiene la contrasena SMTP (archivo no vacio en su almacen).
$indicadorPrevio = $env:RECOVERY_SMTP_PASSWORD_READY
try {
    # La orden va como argumento, sin comillas dobles (PowerShell 5.1 las pierde). Por la entrada estandar no: en una consola
    # UTF-8 llega con BOM y bash no la entiende.
    $comprobacion = '[ -f $KC_VAULT_DIR/cotorra_smtp-password ] && [ -s $KC_VAULT_DIR/cotorra_smtp-password ] && echo true'
    $previo = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $listoSmtp = docker compose -f $compose exec -T keycloak bash -c $comprobacion } finally { $ErrorActionPreference = $previo }
    $env:RECOVERY_SMTP_PASSWORD_READY = [string]$listoSmtp
    Invocar-Nativo 'idp-admin recovery --apply' { docker compose -f $compose run --rm --build --no-deps -T keycloak-recovery --apply }
} catch {
    Write-Warning ('La recuperacion por correo no quedo configurada (el resto funciona): ' + $_.Exception.Message)
} finally {
    $env:RECOVERY_SMTP_PASSWORD_READY = $indicadorPrevio
}

# 6. Cliente web
if (-not $SinWeb) {
    Escribir-Paso 'Cliente web'
    $escucha = @(Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue)
    if ($escucha.Count -gt 0) {
        $pidWeb = $escucha[0].OwningProcess
        Write-Host ('La web ya esta en marcha en http://localhost:5173 (PID ' + $pidWeb + '). No se abre otra ventana.')
        $proc = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $pidWeb) -ErrorAction SilentlyContinue
        $lineaCmd = ''
        if ($proc -and $proc.CommandLine) { $lineaCmd = [string]$proc.CommandLine }
        if ($lineaCmd -and ($lineaCmd.ToLowerInvariant().Replace('/', '\').IndexOf((Normalizar-Ruta $webDir) + '\') -lt 0)) {
            Write-Warning 'Ese proceso parece ser de otra carpeta: la web servida en el puerto 5173 es de esa otra carpeta, no de este worktree.'
        }
    } else {
        if (-not (Test-Path -LiteralPath (Join-Path $webDir 'node_modules'))) {
            Write-Host 'No existe web\node_modules: ejecutando npm ci (requiere Node 22).'
            Push-Location -LiteralPath $webDir
            try { Invocar-Nativo 'npm ci' { npm ci } } finally { Pop-Location }
        }
        $comandoWeb = 'Set-Location -LiteralPath ''' + $webDir + '''; npm run dev'
        Start-Process powershell -WorkingDirectory $webDir -ArgumentList @('-NoExit', '-Command', $comandoWeb)
        Write-Host 'npm run dev arrancado en una ventana nueva.'
    }
}

# 7. URL
Escribir-Paso 'Listo'
Write-Host 'App:                       http://localhost:5173'
Write-Host 'Keycloak (por el gateway): http://localhost:8080/idp'
Write-Host 'Keycloak (directo, local): http://127.0.0.1:8090 (consola de administracion solo local)'
Write-Host 'Correo de prueba (Mailpit): http://127.0.0.1:8025'

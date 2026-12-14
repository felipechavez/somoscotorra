#!/bin/sh
# Crea el rol y la base de datos de Keycloak en el PostgreSQL existente. Idempotente: no toca la base de la API.
# Lo ejecuta el servicio de un solo uso keycloak-db-init; la conexión llega por las variables PG* de libpq.
set -eu

for name in KEYCLOAK_DB_PASSWORD KEYCLOAK_ADMIN_BOOTSTRAP_PASSWORD OIDC_CLIENT_SECRET IDP_ADMIN_CLIENT_SECRET; do
  eval "value=\${$name:-}"
  if [ -z "$value" ]; then
    echo "Falta la variable $name (ver infra/.env.example)." >&2
    exit 1
  fi
done

# La contraseña se lee con \getenv: no aparece en los argumentos del proceso ni en la salida.
psql -v ON_ERROR_STOP=1 -q <<'SQL'
\getenv password KEYCLOAK_DB_PASSWORD
SELECT format('CREATE ROLE keycloak LOGIN PASSWORD %L', :'password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keycloak') \gexec
SELECT format('ALTER ROLE keycloak PASSWORD %L', :'password') \gexec
SELECT 'CREATE DATABASE keycloak OWNER keycloak'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'keycloak') \gexec
SQL

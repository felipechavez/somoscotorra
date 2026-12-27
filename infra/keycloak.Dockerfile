# Keycloak con el tema de Cotorra. Contexto de compilación: la raíz del repositorio (ver keycloak.Dockerfile.dockerignore).
# El JAR del tema se construye aquí: el equipo de desarrollo no necesita Java ni Maven.
FROM node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS theme
RUN apk add --no-cache openjdk21-jdk maven
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build:idp-theme

FROM quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43 AS builder
ENV KC_DB=postgres KC_HEALTH_ENABLED=true KC_HTTP_RELATIVE_PATH=/idp
COPY --from=theme /web/idp-theme/dist/jar/cotorra-theme.jar /opt/keycloak/providers/
# --vault=file es opción de construcción: la contraseña SMTP se lee de un archivo de KC_VAULT_DIR (${vault.smtp-password}).
RUN /opt/keycloak/bin/kc.sh build --vault=file

FROM quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43
COPY --from=builder /opt/keycloak/ /opt/keycloak/
# Se importa solo si el realm no existe; las ${VARIABLES} se sustituyen por el entorno.
COPY infra/keycloak/realm-cotorra.json /opt/keycloak/data/import/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized", "--import-realm"]

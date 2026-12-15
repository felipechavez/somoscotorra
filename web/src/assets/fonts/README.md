# Fuentes autoalojadas

Archivos woff2 servidos desde el mismo origen (la CSP de producción no cambia y no hay peticiones a terceros). Licencia SIL OFL 1.1: ver `OFL-BricolageGrotesque.txt`, `OFL-JetBrainsMono.txt` y `OFL-InstrumentSans.txt`.

Se descargaron solo los archivos (sin instalar paquetes npm) de los paquetes publicados de Fontsource, a través de jsDelivr:

| Archivo | Origen |
|---|---|
| `bricolage-grotesque-{latin,latin-ext}-opsz-normal.woff2` | https://cdn.jsdelivr.net/npm/@fontsource-variable/bricolage-grotesque@5.3.1/files/ (variable, ejes `opsz` y `wght`) |
| `jetbrains-mono-{latin,latin-ext}-{400,600}-normal.woff2` | https://cdn.jsdelivr.net/npm/@fontsource/jetbrains-mono@5.3.1/files/ |
| `OFL-*.txt` | `LICENSE` de cada paquete, en las mismas versiones |

Versión de origen: `5.3.1` de ambos paquetes de Fontsource. Los rangos Unicode de los `@font-face` en `src/styles.css` son los de esos paquetes.

## Instrument Sans (pantallas de acceso)

No hay copia en esta carpeta: es la dependencia `@fontsource-variable/instrument-sans` de `web/package.json` (versión fija `5.3.1`), que `src/styles.css` referencia desde `node_modules` y Vite copia al build. Solo se usa en `.auth-layout` (`--font-auth`). `OFL-InstrumentSans.txt` es el `LICENSE` de esa versión.

| Archivo del paquete (`files/`) | Peso |
|---|---|
| `instrument-sans-latin-wght-normal.woff2` | 30 092 bytes |
| `instrument-sans-latin-ext-wght-normal.woff2` | 11 144 bytes |

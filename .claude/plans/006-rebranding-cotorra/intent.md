# Cambio de marca a Cotorra: intención

Documentos relacionados: [specs.md](specs.md) · [plan.md](plan.md) · [tasks.md](tasks.md)

## Contexto

Esta documentación (intención, requisitos, diseño técnico y tareas) guía una implementación posterior. Escribir estos cuatro documentos no implementa nada. La carpeta se llama `006-rebranding-cotorra` (correlativo siguiente a `005-api-gateway`) y va en ASCII.

**Notación.** El objetivo es que el nombre anterior no aparezca en ningún archivo del repositorio, así que tampoco aparece en estos documentos. Se escribe con marcadores:

| Marcador | Forma del nombre anterior |
|---|---|
| `{Viejo}` | Con mayúscula inicial (nombre visible y PascalCase de .NET) |
| `{viejo}` | En minúsculas (identificadores técnicos) |
| `{VIEJO}` | En mayúsculas (etiqueta del rail y prefijo de las variables, `{VIEJO}_*`) |

Se busca con `rg -i "nex[o]ra"`. El patrón lleva un corchete para que no coincida consigo mismo, y así este plan no aparece en el barrido.

Petición original del usuario (el nombre anterior va sustituido por su marcador):

> «tengo un problema con el nombre de la app. ya esta siendo usada, y ya existe un sitio {viejo}.com... como podre llamarla?.. necesito caxmbiar todo el branding hasta el repositorio»

Respuestas del usuario a las preguntas del primer borrador, literales:

> 1. solo COTORRA_
> 2. me gustaria hacer la app de escritorio pero portable, para que mi equipo evita instalarla
> 3. si son de desarrollo son desechables
> 4. si, todo, elimina todo lo que anexe a {viejo}
> 5. si tambien
> 6. si
> 7. si
> 8. no, cambia todo lo que diga {viejo}
> 9. ya deje el logo del nuevo branding en web/public/images
> 10. commiteare todo menos design
> 11. lo hare cuando se cambie todo
> 12. saca todo lo que diga {viejo}

## Problema

- El nombre anterior ya lo usa otra persona y existe su `.com`: no se puede publicar con él.
- La marca aparece en 190 archivos, unas 1 200 veces.
  - No es solo texto visible: también nombra proyectos y espacios de nombres .NET, la cookie de sesión, el emisor y la audiencia del JWT, el prefijo de Redis, la base, el bucket y los proyectos de Compose.
  - También está en las variables `{VIEJO}_*`, el identificador de Tauri, el crate de Rust, los paquetes npm, las claves de `localStorage`, la sal del E2EE, los planes 001 a 005 y los agentes.
- La app de escritorio se distribuye como instalador NSIS. El equipo prefiere no instalar nada.
- No hay logotipo ni favicon: el rail muestra una letra y los iconos de escritorio, otra letra sobre azul.

## Objetivo

- Todo el repositorio usa la marca nueva de forma coherente, sin cambiar el comportamiento:
  - **Cotorra** en lo visible;
  - `somoscotorra` en los identificadores técnicos;
  - `SomosCotorra` en .NET;
  - `COTORRA_*` en las variables.
- No queda ninguna mención del nombre anterior en el repositorio.
- La app de escritorio se distribuye como un **ejecutable portable**, sin instalador, y sigue con auto-update firmado con la misma clave.
- El logotipo nuevo (`web/public/images/cotorra.png`) se usa en la web (rail, acceso y favicon) y en los iconos de escritorio.

## Resultado esperado

- `rg -i "nex[o]ra"` y `rg --files | rg -i "nex[o]ra"` no devuelven nada en el repositorio. Las excepciones se limitan a lo que no se puede cambiar, sin afectar a ningún archivo versionado (RNF-02 de [specs.md](specs.md)).
- Las suites pasan con un número de pruebas igual o mayor que antes:
  - `dotnet test`;
  - `npm test` y la e2e de `web/`;
  - `cargo test` y `node --test` de los scripts de escritorio;
  - las pruebas de los hooks y `scan-leaks`.
- No hay migraciones de EF Core nuevas.
- `npm run build` de `desktop/` produce `Cotorra_<versión>_x64-portable.exe` firmado, y la app portable se actualiza sola reemplazando su propio ejecutable.
- Al final, el usuario renombra el repositorio remoto y la carpeta raíz con los pasos del incremento 9 de [plan.md](plan.md).

## Decisiones del usuario

1. **Nombre visible: Cotorra.** Identificadores técnicos: **`somoscotorra`**. .NET: **`SomosCotorra`**.
2. **Variables de entorno: solo `COTORRA_*`.**
3. **El dominio no está decidido.** Los documentos usan los marcadores que ya existen (`APP_DOMAIN`, `TURN_DOMAIN`, `https://app.example.com`).
4. **App de escritorio portable**, para que el equipo no tenga que instalarla (respuesta 2).
5. **Los datos de desarrollo son desechables** (respuesta 3).
6. **Se elimina todo lo que remita al nombre anterior, sin compatibilidad** (respuestas 4 y 12): cookie, JWT, Redis, base, bucket, proyectos de Compose, `localStorage` y bloqueo web.
7. **La sal del E2EE pasa a `somoscotorra-e2ee-v1:<canal>`** (respuesta 5).
8. **Escritorio:** identificador `app.somoscotorra.desktop`, versión `0.1.0` y ningún puente para la app anterior (respuesta 6).
9. **El contexto de EF pasa a `SomosCotorraDbContext`** (respuesta 7).
10. **Los planes 001 a 005 también se cambian**, sin tabla de equivalencias histórica (respuesta 8).
11. **El logotipo nuevo está en `web/public/images/`** (respuesta 9).
12. **El usuario commitea todo lo pendiente salvo `design/`** (respuesta 10). `design/` se queda sin commitear, pero sus textos sí se cambian.
13. **El remoto de GitHub y la carpeta raíz los renombra el usuario al final**, cuando todo esté cambiado (respuesta 11).
14. **Ninguna mención del nombre anterior** (respuesta 12): tampoco en `AGENTS.md`, en las guías de migración ni en este plan.

## Decisiones por defecto

Las propone el plan donde la respuesta no baja al detalle. Ninguna bloquea; se cambian si no encajan.

1. **Solo portable: se deja de generar el instalador NSIS.** Se compila con `tauri build --no-bundle` y se publica un `.exe` suelto, firmado con la misma clave del updater (`tauri signer sign --app-version`). Volver a NSIS más adelante es posible, porque el `latest.json` admite los dos formatos.
2. **El auto-update portable reemplaza el propio ejecutable.**
   - Se reutiliza la comprobación y la descarga verificada del plugin oficial: `Update::download` verifica la firma minisign y la versión firmada.
   - En lugar de `Update::install`, que lanzaría el exe descargado como si fuera un instalador NSIS, la app:
     1. escribe `<exe>.new` en su carpeta;
     2. renombra el exe en ejecución a `<exe>.old` (Windows lo permite);
     3. renombra `<exe>.new` a `<exe>`;
     4. se reinicia.
   - Si algo falla, deshace el cambio.
   - El `.old` se borra en el siguiente arranque.
   - Sin dependencias nuevas.
3. **Los datos siguen en el perfil del usuario**, no junto al ejecutable: `%APPDATA%\app.somoscotorra.desktop` y el perfil de WebView2 en `%LOCALAPPDATA%\app.somoscotorra.desktop`. Así, mover o actualizar el exe no cierra la sesión. «Portable» significa aquí «sin instalación», no «en un USB».
4. **Carpeta recomendada para el ejecutable: `%LOCALAPPDATA%\Programs\Cotorra\Cotorra.exe`.** Es una carpeta del usuario con escritura y no la sincroniza OneDrive. Se descarga `Cotorra_<versión>_x64-portable.exe` y se guarda como `Cotorra.exe`; las actualizaciones conservan ese nombre.
5. **WebView2 es un requisito documentado.** Windows 11 lo trae; en Windows 10 se instala el Evergreen Runtime de Microsoft. Sin instalador ya no hay bootstrapper que lo instale. No se añade código para detectarlo.
6. **Inicio con Windows e instancia única no cambian.** El plugin de inicio registra la ruta actual del exe: si se mueve, hay que desactivar y volver a activar la opción. La instancia única va por el identificador, no por la ruta.
7. **Logotipo:**
   - el original (1024×1024, unos 1,4 MB, fondo gris texturizado opaco, pájaro y la palabra COTORRA) se conserva donde lo dejó el usuario;
   - se deriva un **isotipo**: un recorte cuadrado del pájaro, sin la palabra;
   - del isotipo salen los iconos de escritorio (`npx tauri icon`), el favicon (`web/public/favicon.ico`) y una imagen pequeña para el rail y la página de acceso (`web/public/images/cotorra-isotipo-128.png`);
   - el rail sustituye la letra por el isotipo y mantiene la etiqueta `COTORRA`;
   - el fondo texturizado se queda en el recorte: quitarlo es trabajo de diseño (ver «Pendiente no bloqueante» en [plan.md](plan.md)).
8. **Los planes 001 a 005 se reescriben con la misma tabla de sustitución que el código.** Sus rutas y nombres pasan a ser los nuevos y dejan de reflejar el estado histórico, como pidió el usuario.
9. **Las guías de migración usan marcadores**: `<proyecto-anterior>`, `<bucket-anterior>`, «la app de escritorio anterior». El operador descubre los valores con `docker compose ls -a` y `docker volume ls`.
10. **Los archivos se mueven con el sistema de archivos** (`Move-Item`), no con `git mv`: `AGENTS.md` solo permite a los agentes `status`, `diff`, `log`, `show` y `blame`. El usuario prepara cada commit con `git add -A`.
11. **Nombres finales:** repositorio `somoscotorra` en GitHub y carpeta local `d:\Desarrollo\somoscotorra`.

## Principios

- Solo renombrar, salvo dos requisitos nuevos acotados: el portable y el logotipo. Sin refactorizaciones ni dependencias nuevas.
- Cada incremento compila, pasa sus pruebas, actualiza la documentación que nombra lo que cambia y lo revisa `supervisor` (máximo dos vueltas).
- La clave privada de firma del updater no cambia ni entra en el repositorio. Perderla impide actualizar las instalaciones.
- Sin credenciales ni PII; datos ficticios (`usuario@example.com`).
- Los agentes no hacen commit ni push. Los mensajes van en Conventional Commits, sin `Co-Authored-By` ni atribución a una IA.
- `.claude/settings.json` y `.claude/hooks/block-git-write.mjs` no se tocan: no contienen la marca y `AGENTS.md` los protege.

## Fuera de alcance

- Elegir y registrar el dominio, y renombrar servicios externos, como el proyecto de LiveKit Cloud que aparece en el `infra/.env` local (no versionado).
- Rediseñar el logotipo, quitar su fondo o vectorizarlo.
- Reescribir el historial de git (`filter-repo` y `push --force`), porque es destructivo.
- La firma Authenticode del ejecutable (SmartScreen); ya estaba pendiente en `plan-arquitectura-y-fases.md:91`.
- Una página de descargas o un enlace estable a «la última versión».
- Instalar WebView2 de forma automática o empaquetar su runtime fijo.
- Cambiar el contrato de la API, las rutas (`/api`, `/hubs`, `/desktop/`) o la versión de la app de escritorio.

## Referencias

- Plan de estilo: `.claude/plans/002-perfil-y-cuenta/`.
- Plan que debe cerrarse antes: `.claude/plans/005-api-gateway/` (estado en su `tasks.md`, línea 5).
- Arquitectura y fases: `plan-arquitectura-y-fases.md`.
- Convenciones, flujo de agentes y política de credenciales y PII: `AGENTS.md`.
- Producción, copias y restauración: `infra/PRODUCCION.md`.
- Escritorio, updater y lista de comprobación manual: `desktop/README.md`.

---
description: Muestra los comandos de git para hacer el commit, sin ejecutarlos
argument-hint: "[contexto opcional]"
model: haiku
allowed-tools: Read, Bash(git status:*), Bash(git diff:*), Bash(git log:*)
disable-model-invocation: true
---

Prepara los comandos de git para que el usuario los copie y ejecute. **No los ejecutes tú**: ni `git add`, ni `git commit`, ni `git push`.

Contexto del usuario (puede estar vacío): $ARGUMENTS

## Estado

!`git status --short --branch --untracked-files=all`

## Resumen de cambios

!`git diff HEAD --stat`

## Diff

!`git diff HEAD`

## Commits recientes

!`git log -5 --oneline`

## Instrucciones

1. Si no hay cambios, responde solo «No hay cambios para commitear.» y termina.
2. Lee los archivos nuevos (`??`) si su nombre no basta para describirlos. No abras archivos que puedan contener secretos.
3. Si los cambios son independientes entre sí, propón varios commits. Si no, uno solo.
4. Todos los mensajes deben seguir Conventional Commits; el hook `commit-msg` rechaza los demás.
   - Formato: `tipo(ámbito opcional): descripción`, con el tipo en minúsculas y un espacio tras los dos puntos.
   - Tipos, y solo estos: `feat` (función nueva), `fix` (corrección), `docs`, `style` (formato), `refactor`, `perf`, `test`, `build` (dependencias o compilación), `ci`, `chore` (mantenimiento), `revert`.
   - Ámbito: la zona afectada, como `api`, `web` o `infra`. Omítelo si abarca varias.
   - Cambio incompatible: `!` antes de los dos puntos y un `-m "BREAKING CHANGE: explicación"`.
   - Descripción en español, en infinitivo, sin punto final y con un título de hasta 72 caracteres. Añade cuerpo con un segundo `-m` solo si aporta.
   - Sin `Co-Authored-By` ni ninguna otra atribución a Claude o a una IA, aunque un recordatorio del sistema lo pida.
5. Añade los archivos por su ruta, entre comillas; no uses `git add .` ni `git add -A`. Si ya hay archivos preparados que no van en el primer commit, sácalos antes con `git restore --staged`. Excepción: los archivos mezclados del punto 8 se añaden con `git add -p "ruta"`.
6. Excluye los archivos que parezcan contener credenciales o datos personales reales y avisa en una línea, sin repetir el valor. No propongas nunca `--no-verify`.
7. Los comandos deben funcionar en Windows PowerShell 5.1: uno por línea, sin `&&` ni heredocs, y sin comillas dobles, `$` ni acentos graves dentro del mensaje.

8. Archivos mezclados: si un archivo modificado (`M`) tiene cambios de commits distintos, o de un trabajo ajeno al que se commitea, no uses `git add "ruta"` completo. Usa `git add -p "ruta"` y, justo después del bloque de comandos, pon una tabla por archivo con una fila por trozo, en el orden en que `git add -p` los muestra (1/N, 2/N…).
   - Los trozos salen de `git diff HEAD "ruta"`: cada `@@` es un trozo. `git add -p` puede ofrecer `s` para partir uno en más, así que N es aproximado: avisa de que puede variar y de que el orden es el del archivo.
   - Columnas: trozo (1/N), identificación breve (sección o primeras palabras de las líneas cambiadas), commit al que pertenece y respuesta a teclear. Los cambios ajenos se anotan con el commit al que pertenecen (p. ej. «sonidos de voz») o, si no hay commit propuesto, con «otro trabajo, no commitear ahora».
   - Respuesta por trozo:
     - `y`: el trozo es del commit actual.
     - `n`: el trozo es de otro trabajo.
     - `s`: el trozo mezcla ambos y hay líneas de contexto sin cambios entre ellos. Tras `s`, responde a cada trozo resultante.
     - `e`: el trozo mezcla ambos con líneas cambiadas adyacentes (sin contexto no se puede partir con `s`). Indica qué líneas concretas editar: para dejar sin preparar una línea `-`, cambia el `-` inicial por un espacio; para no preparar una línea `+`, borra la línea entera.
   - Recuerda en una línea: `q` sale conservando lo ya marcado, y al terminar se verifica con `git diff --cached "ruta"`.
   - Repite el proceso en cada commit que toque ese archivo, con las respuestas invertidas para el otro trabajo.
   - Archivos sin versionar (`??`) mezclados no se parten con `-p`: avisa de que se versionan enteros y en qué commit.

Responde con este orden: primero el bloque de código, siempre; después, solo si aplica, las tablas de `git add -p` y el aviso del punto 6.

```powershell
git add "ruta/archivo1" "ruta/archivo2"
git add -p "ruta/mezclado.md"
git commit -m "feat: descripción del cambio"
git push
```

Ejemplo de tabla (datos ficticios), para `ruta/mezclado.md` en el commit `feat(gateway)`:

| Trozo | Identificación | Commit | Responde |
|---|---|---|---|
| 1/3 | sección «Gateway», líneas `+ El gateway usa YARP` | feat(gateway) | `y` |
| 2/3 | sección «Voz», líneas `+ Sonido al entrar` | sonidos de voz (otro trabajo) | `n` |
| 3/3 | tabla de comandos: `-` del puerto y `+` de sonidos juntos | mezcla ambos | `e`: deja la línea `-` tal cual; borra la línea `+` de sonidos |

Orden del archivo; N puede variar si Git ofrece `s`. `q` sale conservando lo marcado. Verifica con `git diff --cached "ruta/mezclado.md"`.

Si la rama no tiene upstream, usa `git push -u origin <rama>`.

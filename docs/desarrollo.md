# Desarrollo

[← Volver al README](../README.md)

Comandos, pruebas, seguridad y lo que sigue.

## Comandos

Los feeds reales de AMBA y La Plata no se suben al repo. Sin ellos, esas regiones usan sus datos de ejemplo
(`npm run gtfs:sample` los regenera en `data/gtfs/<región>/sample`). `npm run gtfs:fetch -- amba/subte` baja uno solo.

| Comando | Qué hace |
| --- | --- |
| `npm run check` | typecheck + lint (sin avisos) + tests |
| `npm test` | tests; no leen ni regeneran `public/data` (usan `data/gtfs`, y lo que generan va a carpetas temporales) |
| `npm run gtfs:fetch [región]` | baja y descomprime los GTFS reales que declara cada conector (reusa el zip si el portal dice que no cambió; `--force` lo baja igual) |
| `npm run gtfs:ingest [-- --sample\|--real]` | GTFS -> `public/data`; por defecto, reales donde estén bajados |
| `npm run data:upload [-- región\|--dry-run\|--to=r2]` | sube las salidas por parada a un bucket: el público de Supabase o, con `--to=r2`, el de Cloudflare R2 (ver [Despliegue](despliegue.md)) |
| `npm run map:build [-- --build=AAAAMMDD\|--dry-run]` | recorta el mapa base propio (AMBA, La Plata y Córdoba) en `data/maps`, sin versionar |
| `npm run map:upload` | lo publica en Cloudflare R2 y deja a la app apuntando a él (`src/lib/map/basemap.json`) |
| `npm run cordoba:build` | baja de OpenStreetMap las líneas y paradas de Córdoba a `data/gtfs/cordoba/osm`, que se versiona |
| `npm run calles:build` | arma el listado de calles que corrige los nombres de las paradas |
| `npm run bocas:build` | baja las bocas de subte de la Ciudad y arma `public/bocas/subte.json`, que se versiona, con la fecha del archivo (`Last-Modified`) |
| `npm run smoke` | prueba el build de producción en Chrome sin ventana: service worker (segunda visita y sin servidor), búsqueda, planificador, viaje en el mapa, panel de línea, bocas de subte, pestañas, sin WebGL2, accesibilidad (axe en cada pantalla) y recorridos solo con teclado; con el mapa propio, también sus estilos. Antes, `npm run build`. Los viajes nocturnos necesitan los feeds reales; `CHROME_PATH` y `SMOKE_SHOTS=<carpeta>` son opcionales |
| `npm run lint` / `typecheck` / `build` | como indican sus nombres |
| `npm run audit:prod` | `npm audit` solo de dependencias de producción |
| `npm run bench:ingest [filas]` | mide tiempo y memoria de la ingesta con un GTFS sintético grande |
| `npm run bench:search [región] [rondas]` | arma el índice de búsqueda con `public/data/<región>/network.json` y mide cada consulta letra por letra (objetivo: p95 < 50 ms) |
| `npm run icons` | regenera los PNG de `public/icons` a partir de `public/icon.svg` |

Los tests no dependen de la zona horaria del proceso (se corren en CI con UTC y Buenos Aires).

## Seguridad y calidad

- Cabeceras en `next.config.ts`: política de seguridad de contenido (con `'unsafe-inline'` en scripts,
  porque Next no usa nonces aquí), `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`,
  COOP y HSTS (solo en producción). `/admin` y `/api/admin` salen con `noindex`.
- **Los tres workflows de GitHub corren solo a mano** (Actions → Run workflow): con el pago de la cuenta pendiente
  GitHub no arranca ninguno. Al resolverlo, devolverles el disparo automático (`git log -p .github/workflows`) y correr
  `npm run tareas:quitar`.
- Mientras tanto, `npm run tareas:instalar` deja en esta Mac dos tareas de launchd (`scripts/mac-tareas.sh`): cada 6 horas
  consulta los reportes y los horarios, para que Supabase no pause el proyecto, y los lunes compara la fecha de las bocas de
  subte con la del archivo de la Ciudad. Si algo falla o cambió, muestra un aviso; el registro queda en
  `~/Library/Logs/transito`. Si la Mac estaba dormida, corren al despertar. Para actualizar las bocas: `npm run bocas:build`,
  revisar y commitear.
- CI (`.github/workflows/ci.yml`): typecheck, lint, tests con dos zonas horarias, build, smoke (con los datos de ejemplo) y auditoría de
  dependencias. Las acciones están fijadas por SHA, con la versión en un comentario; Dependabot las
  propone una vez por mes.
- **CI en esta computadora:** `npm run ci` corre los mismos pasos sobre un clon limpio del último commit (o de otro:
  `npm run ci -- main`). Hay que correrlo antes de subir a `main`, que publica. Si se cambia `ci.yml`, cambiar
  también `scripts/ci.mjs`.
- `npm audit --omit=dev` da 0 vulnerabilidades. Next 16.5.0 ya trae `postcss` 8.5.23, así que no hace falta
  ningún `overrides`.
- Next 16 compila con Turbopack, sin avisos en el build. `next.config.ts` saca de todas las funciones de
  `/api/**` las salidas por parada, `routing.json` y `network.json`, y cada función lleva unos 115 archivos (sin eso, `/api/reports` arrastraba 43 mil).

## Próximos pasos

1. Fuentes: credenciales de la API de Transporte BA (tiempo real y feeds vigentes) y un feed de Córdoba con horarios;
   para La Plata, las líneas que faltan. Feriados: cargar los días turísticos de 2027 en `DECREED` cuando se publiquen.
2. Despliegue: el proyecto de Supabase ya existe, con el bucket de salidas y las migraciones de
   reportes. Cada proyecto de Vercel tiene que configurarse como dice [Despliegue](despliegue.md).
   Si el CDN de la Ciudad falla durante el build, esa región cae a los datos de ejemplo (`--real` en
   vez de eso hace fallar el build).
3. Planificador: los viajes entre días de servicio ya se encuentran en una sola corrida, con mañana
   como respaldo (decidido, ver [Ruteo](ruteo.md)), el aviso por viaje cuando sigue mañana y la alternativa que
   sale más tarde cuando hay una espera larga. Falta el tiempo real.
4. Fase 2: crear la base de Redis (Upstash) y cargar sus variables; probar el conector de la API de
   Transporte cuando lleguen las credenciales (data.buenosaires.gob.ar dice que la API está suspendida
   y en revisión).
5. Reportes: las tres migraciones de `supabase/migrations` ya están aplicadas (la tercera da permisos explícitos solo al rol del servidor, para proyectos creados sin "Grant API access to new tables automatically"); la purga corre todos los días con el cron de Vercel.
6. Dependencias: TypeScript 7 queda en espera. `eslint-config-next` 16.5 acepta TypeScript menor a 6.1, así
   que Dependabot lo ignora (`.github/dependabot.yml`). Cuando `eslint-config-next` y typescript-eslint
   lo soporten, sacar esa regla y probar la actualización.

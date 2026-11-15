# Tránsito

App de transporte público multimodal para CABA/AMBA, La Plata y Córdoba:
subte, tren, colectivo e interurbano, con prioridad en baja latencia, uso sin
conexión y degradación a horarios programados cuando no hay datos en vivo.

> **Estado:** funciona de punta a punta con **datos de ejemplo**. Los horarios se
> generan con frecuencias fijas y las coordenadas son aproximadas; no sirven
> para viajar. Faltan las fuentes reales y sus credenciales (ver "Próximos pasos").

## Puesta en marcha

```bash
npm install           # requiere Node 24 o superior
npm run gtfs:sample   # genera GTFS de ejemplo en data/gtfs/<región>/sample
npm run dev           # copia el worker de MapLibre, ingesta el GTFS y levanta Next.js
```

Variables de entorno: copiá `.env.example` a `.env.local` (todas son opcionales en desarrollo).

| Comando | Qué hace |
| --- | --- |
| `npm run check` | typecheck + lint (sin avisos) + tests |
| `npm test` | tests; antes regenera `public/data` (los tests de búsqueda lo leen) |
| `npm run lint` / `typecheck` / `build` | como indican sus nombres |
| `npm run audit:prod` | `npm audit` solo de dependencias de producción |
| `npm run bench:ingest [filas]` | mide tiempo y memoria de la ingesta con un GTFS sintético grande |
| `npm run icons` | regenera los PNG de `public/icons` a partir de `public/icon.svg` |

Los tests no dependen de la zona horaria del proceso (se corren en CI con UTC y Buenos Aires).

## Arquitectura

```
data/gtfs/<región>/<feed>/*.txt      GTFS estático (hoy: ejemplos generados)
scripts/make-sample-gtfs.ts          generador de los feeds de ejemplo
scripts/ingest.ts                    GTFS -> public/data/<región>/
  network.json                       líneas, paradas, recorridos, calendarios y vigencia
  stop-ids.json                      solo los ids de las paradas (el servidor valida contra este archivo)
  routing.json                       patrones de recorrido y viajes para el ruteo
  departures/<parada>.json           salidas programadas, un archivo por parada
src/lib/model/types.ts               modelo normalizado (Agency, Route, Stop, Trip, NetworkValidity…)
src/lib/gtfs/                        parser CSV en streaming, normalización, vigencia
src/lib/connectors/<región>/         qué feeds usa cada región y cómo clasificar sus líneas
src/lib/schedule/                    calendarios, feriados, próximas salidas y zonas horarias
src/lib/routing/                     RAPTOR y combinación de días de servicio
src/lib/search/                      índice MiniSearch, ejecutado en un Web Worker
src/lib/realtime/                    caché con coalescencia y fuentes de llegadas
src/lib/reports/, src/lib/server/    reportes de la comunidad y utilidades de servidor
src/lib/pwa/, public/sw.js           service worker, versionado de datos, modo sin conexión
src/components/                      mapa (MapLibre), búsqueda, planificador, panel de detalle
```

Decisiones:

- **IDs con prefijo** `región:feed:id`, porque los IDs crudos se repiten entre feeds.
- **"Interurbano" lo decide cada región** (`classifyRoute`), ya que no es un `route_type` de GTFS.
- **Las salidas se reparten por parada** para que el cliente baje solo lo que mira.
- **Cada dato con horario lleva su origen** (`Freshness`: `live`, `stale` o `scheduled`).
  Hoy todo es `scheduled` y se muestra "Horario programado (sin señal en vivo)".
- **Mapa base:** OpenFreeMap (sin API key). Se cambia con `NEXT_PUBLIC_MAP_STYLE`; solo el
  origen de esa URL se agrega a la política de seguridad de contenido.
- **Zona horaria:** los horarios se interpretan y se muestran en la zona de la agencia
  (por defecto `America/Argentina/Buenos_Aires`), no en la del dispositivo.

## Ingesta de datos

- El parser CSV es incremental: lee por chunks (maneja comillas con saltos de línea, CRLF, BOM y
  caracteres multibyte partidos) y `stop_times` se guarda en columnas `Int32` (16 bytes por fila).
  Con un feed sintético de 3 millones de filas la ingesta tarda ~6 s y usa ~400 MB; con 20 millones,
  ~29 s y ~1,1 GB. La versión anterior fallaba a partir de ~9 millones de filas.
- **Vigencia:** la ingesta calcula qué fechas cubre cada feed y guarda `validity` en `network.json`
  (intersección entre los feeds de la región). La UI avisa si los horarios vencieron, todavía no rigen
  o si el calendario es supuesto. La ingesta lo informa en español y nunca falla por eso.
- **Sin `calendar.txt`:** con `calendar_dates.txt` se usan solo esas fechas; sin ninguno de los dos se
  sintetiza un calendario que rige todos los días y se marca `assumed`. Así el feed real de colectivos
  de CABA (que no trae calendario) no queda sin servicio.
- Se descartan, con contador y aviso, paradas y puntos de recorrido con coordenadas inválidas.

## Tiempo real (Fase 2, sin credenciales)

- `GET /api/realtime/<región>/arrivals?stop=<id>` devuelve las llegadas y su estado
  (`live`, `stale` o `scheduled`). El servidor consulta la fuente como máximo una vez
  cada 15 s por parada (caché con coalescencia y tope de 2000 entradas), sin importar cuántos
  clientes consulten. Una parada que no existe en la red responde 404 sin consultar la fuente.
- El panel consulta cada 20 s. Si no hay señal, muestra el horario programado.
- `REALTIME_SOURCE=mock|off`: en desarrollo usa por defecto una fuente simulada
  (horario más una demora inventada, marcada "simulado" en la UI); en producción
  queda en `off`. Los conectores reales se agregan en `src/lib/realtime/` cuando haya
  credenciales de la API de Transporte BA.

## Ruteo (Fase 3)

- `src/lib/routing/raptor.ts` implementa RAPTOR: devuelve el conjunto de viajes no dominados
  entre hora de llegada y cantidad de combinaciones, con transbordos a pie de hasta 400 m
  y 1 min para cambiar de vehículo.
- `src/lib/routing/plan-day.ts` corre el ruteador con los servicios de hoy y de la noche anterior
  (viajes GTFS que pasan de las 24:00) y combina ambos resultados con filtro de Pareto.
- La UI ("Salir de acá" / "Llegar acá" en una parada) muestra el viaje más rápido y el de menos
  combinaciones, con filtro "solo líneas con monitoreo en vivo" y selector de salida
  (ahora, o una hora de hoy o de mañana). Las llegadas después de medianoche se marcan "día siguiente".
- Se calcula en un Web Worker (`routing.worker.ts`): descarga `routing.json` solo al abrir un plan y el mapa no se traba.
- Limitaciones: no combina un
  viaje de la noche anterior con un trasbordo a uno de hoy, y todavía no incorpora tiempo real.
  `routing.json` es una sola descarga por región: con datos reales del AMBA habrá que partirlo por zona
  o cargarlo bajo demanda (un feed sintético de 3 millones de filas ya da ~22 MB).

## Uso sin conexión y favoritos (Fase 4)

- **PWA instalable:** `manifest.webmanifest` e íconos PNG (`npm run icons`).
- **Service worker** (solo en producción): los datos de `/data/` se piden con `?v=<generatedAt>` y se
  sirven desde la caché porque la URL cambia con cada ingesta; `network.json` va primero por red y cae a
  la caché. Tras cargar la red, la app avisa al service worker, que borra los datos de versiones viejas.
  Hay topes de entradas, y `/api` y `/admin` nunca se cachean. La app queda lista sin conexión a partir
  de la segunda visita; sin conexión se muestra un aviso y los horarios programados de lo ya visto.
- **Mapa sin conexión:** si el estilo del mapa base no se puede bajar, se dibujan las líneas y las paradas
  sobre un fondo liso y se avisa.
- **Favoritos y viajes diarios** (paradas y pares origen→destino) se guardan en el navegador; lo leído se
  valida y sanea, y un JSON corrupto no rompe la app.

## Reportes de la comunidad (Fase 4)

- Cualquiera puede reportar sobre una parada (demora, sin servicio, parada dañada, otro), sin cuenta.
  Solo se aceptan paradas que existen en la red; el cuerpo admite hasta 4 KB. Límite de 5 por hora por
  cliente; la IP se guarda solo como hash con sal.
- Los reportes entran como `pending` y no se ven hasta que se aprueban en `/admin/reports`.
  Si hay `REPORTS_MAX_PENDING` pendientes (por defecto 500) se rechazan los nuevos.
- **Secretos mínimos:** `ADMIN_TOKEN` de al menos 24 caracteres (si no, la administración queda cerrada)
  y, en producción, `REPORTS_IP_SALT` de al menos 16 (si no, los reportes quedan deshabilitados).
  Diez intentos fallidos de administración por cliente en 15 minutos bloquean con 429.
- **IP del cliente:** se toma de `x-real-ip` o, si falta, de la última entrada de `x-forwarded-for`.
  Es confiable detrás de un proxy propio (Vercel lo es); sin proxy el cliente puede falsear esas cabeceras.
- **Lista de paradas en el servidor:** se lee de `public/data/<región>/stop-ids.json` (o de `network.json`
  en datos generados antes de ese archivo) y se mantiene en memoria; mientras se recarga, se sigue usando la
  anterior. En hosting serverless, donde `public/` no está en disco, se baja de `SITE_ORIGIN`, de
  `https://$VERCEL_PROJECT_PRODUCTION_URL` o de `https://$VERCEL_URL`, en ese orden. La URL de cada
  despliegue suele estar detrás de la protección de despliegues, así que conviene fijar `SITE_ORIGIN`.
  La URL nunca sale del request, para que nadie pueda apuntar al servidor a otra dirección.
- **Almacenamiento:** con `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` usa Supabase (esquemas en
  `supabase/migrations/`, con RLS y sin políticas: solo accede el servidor). En desarrollo, sin esas
  variables, usa memoria. En producción sin configurar, los reportes quedan deshabilitados.
- **Retención:** `public.purge_reports(retention)` borra los rechazados y blanquea el hash de IP de los
  reportes más viejos que la retención (30 días por defecto). Se dispara con
  `POST /api/admin/reports/purge` (`{"retentionDays": 30}`, opcional) o programándola en Supabase.
- Limitación: los límites de intentos y de reportes, y el tope de pendientes, son por instancia (en
  memoria); con varias instancias conviene Redis.

## Seguridad y calidad

- Cabeceras en `next.config.ts`: política de seguridad de contenido (con `'unsafe-inline'` en scripts,
  porque Next no usa nonces aquí), `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`,
  COOP y HSTS (solo en producción). `/admin` y `/api/admin` salen con `noindex`.
- CI (`.github/workflows/ci.yml`): typecheck, lint, tests con dos zonas horarias, build y auditoría de
  dependencias. Las acciones están fijadas por versión mayor; lo ideal es fijarlas por SHA.
- `npm audit --omit=dev` da 0 vulnerabilidades. Next 15.5.29 fija `postcss` 8.4.31, por eso `package.json`
  fuerza `postcss` ^8.5.23 dentro de Next (`overrides`); revisar al subir de versión mayor.

## Próximos pasos

1. Fase 0: confirmar fuentes reales (API Transporte BA, GTFS de Trenes Argentinos,
   La Plata, Córdoba), pedir credenciales y reemplazar los feeds `sample` en cada conector.
   El GTFS de trenes publicado está vencido (2020) y el de colectivos no trae calendario ni `feed_info`.
2. Fase 2: conectores reales y caché en Redis (Upstash) con la misma interfaz que `createTtlCache`
   (los limitadores de reportes también pasarían a Redis).
3. Ruteo con datos reales: `routing.json` partido por zona o bajo demanda.
4. Reportes: crear el proyecto de Supabase, aplicar las dos migraciones y programar `purge_reports`.

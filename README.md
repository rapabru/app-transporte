# Tránsito

App de transporte público multimodal para CABA/AMBA, La Plata y Córdoba:
subte, tren, colectivo e interurbano, con prioridad en baja latencia, uso sin
conexión y degradación a horarios programados cuando no hay datos en vivo.

> **Estado:** CABA/AMBA corre con los **GTFS públicos de colectivos, trenes y subte** del Gobierno de
> la Ciudad, que son viejos (colectivos: sept.–dic. 2019; trenes: feb.–abr. 2020; subte: hasta dic.
> 2021). La app repite su semana tipo y avisa que son horarios de referencia. La Plata sale de esos mismos
> feeds, sin todas sus líneas. Faltan el tiempo real (credenciales de la API de Transporte BA) y el feed de
> Córdoba, que sigue con **datos de ejemplo**.

## Puesta en marcha

```bash
npm install           # requiere Node 24 o superior
npm run gtfs:sample   # genera GTFS de ejemplo en data/gtfs/<región>/sample
npm run gtfs:fetch    # opcional: baja los GTFS reales (~200 MB) a data/gtfs/<región>/<feed>
                      # (npm run gtfs:fetch -- amba/subte baja uno solo)
npm run dev           # copia el worker de MapLibre, ingesta el GTFS y levanta Next.js
```

Los feeds reales no se suben al repo. Sin ellos, cada región usa sus datos de ejemplo.

Variables de entorno: copiá `.env.example` a `.env.local` (todas son opcionales en desarrollo).

| Comando | Qué hace |
| --- | --- |
| `npm run check` | typecheck + lint (sin avisos) + tests |
| `npm test` | tests; no leen ni regeneran `public/data` (usan `data/gtfs`, y lo que generan va a carpetas temporales) |
| `npm run gtfs:fetch [región]` | baja y descomprime los GTFS reales que declara cada conector (reusa el zip si el portal dice que no cambió; `--force` lo baja igual) |
| `npm run gtfs:ingest [-- --sample\|--real]` | GTFS -> `public/data`; por defecto, reales donde estén bajados |
| `npm run data:upload [-- región\|--dry-run\|--to=r2]` | sube las salidas por parada a un bucket: el público de Supabase o, con `--to=r2`, el de Cloudflare R2 (ver "Despliegue") |
| `npm run map:build [-- --build=AAAAMMDD\|--dry-run]` | recorta el mapa base propio (AMBA, La Plata y Córdoba) en `data/maps`, sin versionar |
| `npm run map:upload` | lo publica en Cloudflare R2 y deja a la app apuntando a él (`src/lib/map/basemap.json`) |
| `npm run bocas:build` | baja las bocas de subte de la Ciudad y arma `public/bocas/subte.json`, que se versiona, con la fecha del archivo (`Last-Modified`) |
| `npm run smoke` | prueba el build de producción en Chrome sin ventana: service worker (segunda visita y sin servidor), búsqueda, planificador, viaje en el mapa, panel de línea, bocas de subte, pestañas, sin WebGL2, accesibilidad (axe en cada pantalla) y recorridos solo con teclado; con el mapa propio, también sus estilos. Antes, `npm run build`. Los viajes nocturnos necesitan los feeds reales; `CHROME_PATH` y `SMOKE_SHOTS=<carpeta>` son opcionales |
| `npm run lint` / `typecheck` / `build` | como indican sus nombres |
| `npm run audit:prod` | `npm audit` solo de dependencias de producción |
| `npm run bench:ingest [filas]` | mide tiempo y memoria de la ingesta con un GTFS sintético grande |
| `npm run bench:search [región] [rondas]` | arma el índice de búsqueda con `public/data/<región>/network.json` y mide cada consulta letra por letra (objetivo: p95 < 50 ms) |
| `npm run icons` | regenera los PNG de `public/icons` a partir de `public/icon.svg` |

Los tests no dependen de la zona horaria del proceso (se corren en CI con UTC y Buenos Aires).

## Arquitectura

```
data/gtfs/<región>/<feed>/*.txt      GTFS estático: reales (no versionados) y sample/ (generados)
scripts/fetch-gtfs.ts                descarga de los GTFS reales
scripts/make-sample-gtfs.ts          generador de los feeds de ejemplo
scripts/ingest.ts                    GTFS -> public/data/<región>/
  network.json                       líneas, paradas, recorridos, calendarios y vigencia
  shapes.json                        recorridos de los colectivos, solo en una red grande
  stop-ids.json                      solo los ids de las paradas (el servidor valida contra este archivo)
  routing.json                       patrones de recorrido y viajes para el ruteo
  lines/<línea>.json                 paradas de la línea en orden, por sentido, un archivo por línea
  departures/<parada>.json           salidas programadas, un archivo por parada
src/lib/model/types.ts               modelo normalizado (Agency, Route, Stop, Trip, NetworkValidity…)
src/lib/gtfs/                        parser CSV en streaming, normalización, vigencia
src/lib/connectors/<región>/         feeds reales y de ejemplo de cada región, y cómo clasificar sus líneas
src/lib/entrances/                   bocas de subte: del GeoJSON de la Ciudad a public/bocas/subte.json
src/lib/schedule/                    calendarios, feriados, próximas salidas y zonas horarias
src/lib/routing/                     RAPTOR y combinación de días de servicio
src/lib/search/                      índice MiniSearch, ejecutado en un Web Worker
src/lib/realtime/                    caché con coalescencia y fuentes de llegadas
src/lib/reports/, src/lib/server/    reportes de la comunidad y utilidades de servidor
src/lib/pwa/, public/sw.js           service worker, versionado de datos, modo sin conexión
worker/                              Worker de Cloudflare que publica el mapa y las salidas (proyecto aparte, con su lockfile)
public/basemap/<versión>/            fuentes e íconos del mapa base propio
src/components/                      mapa (MapLibre), búsqueda, planificador, panel de detalle
```

Decisiones:

- **IDs con prefijo** `región:feed:id`, porque los IDs crudos se repiten entre feeds.
- **"Interurbano" lo decide cada región** (`classifyRoute`), ya que no es un `route_type` de GTFS.
- **Las salidas se reparten por parada** para que el cliente baje solo lo que mira.
- **Cada dato con horario lleva su origen** (`Freshness`: `live`, `stale` o `scheduled`).
  Hoy todo es `scheduled` y se muestra "Horario programado (sin señal en vivo)".
- **Carga inicial:** en una red grande, los recorridos que no se dibujan al abrir (colectivos) van en
  `shapes.json`, que el mapa baja cuando la app ya está abierta, y el HTML pide `network.json` sin
  esperar al JavaScript. Con un celular simulado (CPU 4 veces más lenta, 9 Mbps), la red de AMBA queda
  lista en 1,9 s en vez de 3,2 y la búsqueda responde a los 2,3 s en vez de 3,3.
  Las paradas de colectivo pasan al mapa recién al acercarse (zoom 12,5): entregarle las 43 mil lo traba
  unos 300 ms.
- **Pestañas de medios:** cada región muestra solo los medios que tiene (AMBA no tiene líneas interurbanas cargadas).
- **Escape** cierra la parada, la línea o la boca abierta y, si no hay ninguna, el planificador.
- **Accesibilidad (WCAG 2.2 AA):** todo se puede hacer con el teclado. Al abrir un panel el foco va a su título; al
  cerrarlo, o si desaparece lo que tenía el foco, vuelve a lo que lo abrió o al buscador (`src/lib/a11y/focus.ts`).
  Los avisos que cambian se escriben en zonas que ya estaban en la página, porque un lector de pantalla solo
  anuncia esos cambios. En una pantalla muy baja (o con la página al 400 %) los paneles van arriba del mapa y la
  página se desplaza (variante `short` en `globals.css`). El smoke test pasa axe por cada pantalla en cuatro
  tamaños y repite los recorridos solo con teclado; no reemplaza una prueba con un lector de pantalla real.
- **Panel de línea:** nombre legible ("Línea 152 · ramal A" en vez de "JNAMBA152", `lineName` en
  `src/lib/display.ts`) y las paradas en orden por sentido, de a tandas. Salen de `lines/<línea>.json`
  (0,6 KB con gzip en promedio) y no de `routing.json` (1,4 MB). Si la línea tiene servicios cortos o
  ramales, la lista los junta a todos y avisa que algunos servicios no pasan por todas.
- **Destino de cada salida:** los carteles del feed de colectivos mezclan destino y ramal ("F - Calzada",
  "19 - IDA"). La ingesta deja el lugar que nombran o, si no nombran ninguno, la última parada
  (`src/lib/lines/destinations.ts`), y lo guarda con cada línea en `network.json`: los archivos de
  horarios siguen con el cartel original, así que cambiar la regla no obliga a volver a subirlos.
- **Mapa base:** OpenFreeMap (sin API key), que se cambia con `NEXT_PUBLIC_MAP_STYLE`. Con
  `NEXT_PUBLIC_FILES_URL` la app usa su propio mapa (`src/lib/map/basemap.ts`): datos de OpenStreetMap
  en un solo archivo PMTiles que el navegador lee por partes, con el estilo de Protomaps en los mismos
  grises, nombres en castellano, y fuentes e íconos de la app. Las licencias están en `public/licencias.txt`, con link en los créditos del mapa. Si no se puede abrir, o fallan tres
  pedazos con conexión, sigue OpenFreeMap sin perder las líneas, las paradas ni el viaje dibujado; si ese
  tampoco responde, queda el fondo liso. Solo los orígenes de esas URL entran en la política de seguridad.
- **Estilos del mapa propio:** `src/lib/map/basemap-themes.ts` tiene cuatro, y cada uno es solo sus colores y qué
  capas se ven y desde qué zoom: `clasico` (los grises de siempre), `marca` (celeste de la app), `transporte` (vías,
  estaciones y avenidas adelante) y `noche` (oscuro; los paneles siguen claros). Se abre en
  `DEFAULT_BASEMAP` (`noche`); el botón Normal/Noche, abajo a la derecha, cambia a `NORMAL_BASEMAP` (`marca`) y
  recuerda la elección en el dispositivo. Los trenes sin color en el feed van en `#0e7490` y los colectivos en gris; para comparar, `?estilo=<nombre>` en la dirección (sin `NEXT_PUBLIC_FILES_URL` no cambia
  nada). En los tres nuevos los nombres se corren de las estaciones y los escudos dicen "RN 3" o "RP 4". Los
  tests piden 4,5 de contraste en localidades y avenidas, y que las líneas de subte y tren se distingan del fondo.
- **Líneas en el mapa:** en una red grande (más de 2.000 paradas) los colectivos no se dibujan hasta tocar su
  pestaña, y una línea elegida se dibuja sola. Los tramos que comparten varias líneas del mismo color se
  dibujan una sola vez (en AMBA, 220 mil tramos de colectivo -> 61 mil). De lejos los colectivos son trazos finos y
  tenues, más marcados donde pasan varias líneas, y desde zoom 15 se ven como las demás (`routeWidth`).
- **Opciones de viaje** (`JourneyCard.tsx`): cada una resume a qué hora salís y llegás, cuánto tarda, cuánto se camina
  y en qué líneas. La elegida se abre paso a paso, con hora y parada de cada tramo; sin mapa se abren todas.
- **Bocas de subte:** el botón "Bocas de subte" (apagado al abrir; recuerda la elección) muestra desde zoom 15 una por estación, y desde 17 las 379 (más lejos se tapan entre sí). Son datos de la Ciudad (dataset "Bocas de Subte", CC BY 2.5 AR), con el
  color y la letra de su línea, en un cartel con una escalera (`src/lib/map/entrance-icon.ts`) para que no se confundan con las paradas, que son círculos; las que son solo salida y la que figura cerrada van más claras. El archivo
  (`public/bocas/subte.json`, 67 KB) se pide recién al llegar a zoom 14,5, y el crédito a la Ciudad aparece solo
  mientras la capa se ve. Una pestaña de medios que no incluye Subte las oculta.
  Al tocar una se abre su panel (`EntrancePanel.tsx`): línea, estación, hacia dónde van los trenes, dirección,
  con qué líneas combina, ascensor, escalera mecánica, rampa, salvaescaleras (hay uno solo) y si cierra el fin de semana. En el mapa solo se llega con puntero, así que
  el panel de cada estación también las lista (`StationEntrances.tsx`), con las que tienen ascensor primero. El
  archivo de la Ciudad es del 13/09/2019, aunque su ficha en el portal muestre una fecha posterior, y la app lo dice.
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
- **Calendario vencido proyectado:** un feed con `expiredCalendar: "project"` cuyo calendario ya terminó
  repite su semana tipo en todas las fechas. Un service_id pertenece a un día de la semana si corre en al
  menos la mitad de esas fechas (se mira el último año del calendario, que es lo que informa `projectedFrom`). Los de fechas sueltas, como el
  servicio de feriados de los colectivos, se descartan y se avisa. La vigencia queda `assumed` con
  `projectedFrom`, y la app muestra "Horarios de referencia (… a …). Pueden no coincidir con los actuales".
- **Feriados:** un calendario proyectado no sabe nada de los feriados de este año. En un feriado nacional
  argentino corren los servicios de su patrón del domingo, como el "domingos y feriados" de las líneas
  del AMBA, y el aviso lo dice. Los feeds vigentes no se tocan: traen sus feriados en `calendar_dates`.
  La regla se aplica al leer, en `activeServicesOn` (`src/lib/schedule/departures.ts`), así que vale igual
  para las próximas salidas, el planificador y los viajes que pasan la medianoche (un 24:30 pertenece al
  día en que sale). La ingesta marca esos calendarios con `projected: true` en `network.json`;
  `routing.json` y las salidas por parada no cambian. La lista está en `src/lib/schedule/holidays.ts`:
  inamovibles, Carnaval y Viernes Santo (desde Pascua) y trasladables de la Ley 27.399 se calculan para
  cualquier año; los días turísticos, los extraordinarios y los traslados por decreto se cargan a mano
  en la tabla `DECREED` desde argentina.gob.ar/jefatura/feriados-nacionales-<año> (hoy 2025 y 2026).
  Los días turísticos también usan el horario de domingo.
- **La Plata sale de los feeds de la Ciudad** (`includeRoute` en `src/lib/connectors/laplata`): 58 ramales de colectivo de La
  Plata, Berisso y Ensenada y los dos del Roca. Lo que usan solo las otras líneas no entra. No hay una descarga aparte: con
  los feeds de AMBA bajados ya usa los reales. El 195 va como interurbano. Faltan la 508, la 518 y casi toda la Este, y la 129
  termina en Florencio Varela en ese feed, así que queda afuera; la app avisa lo que falta (`coverageNote`).
- **Córdoba, sin horarios** (`noTimetable`): no hay un GTFS público de la ciudad. `npm run cordoba:build` baja de OpenStreetMap (ODbL)
  sus 72 líneas y 5.115 paradas a `data/gtfs/cordoba/osm`; la app muestra recorridos y paradas, dice que no hay horarios y apaga el
  planificador en esa región. Esa carpeta se versiona, así el build no depende de que OpenStreetMap responda: para actualizarla, correr el comando y commitear.
- **Reales o de ejemplo:** una región usa sus feeds reales solo si están todos bajados (nunca mezcla);
  si no, los de ejemplo, y `network.json` lleva `sample: true` para que la app lo diga.
- **`frequencies.txt`:** un viaje con frecuencias se repite desde `start_time`, cada `headway_secs`, mientras
  no llegue a `end_time`; sus horarios en `stop_times` solo dan los tiempos entre paradas (así viene el subte).
- **Andenes y estaciones:** un andén con `parent_station` cuenta como su estación, así se ve una sola
  "Catalinas" con las salidas de los dos sentidos.
- **Nombres:** cada feed puede corregir los de paradas y líneas (`fixName`). El de colectivos perdió la Ñ y el º
  ("SAENZ PE?A") y viene en mayúsculas; `src/lib/connectors/amba/stop-names.ts` lo arregla al ingerir. En CABA pone
  número y apellido primero: "821 GARAY JUAN DE AV." pasa a "Av. Juan de Garay 821" si la calle está en
  `streets.json`, y si no queda en ese orden. Esa tabla sale del callejero de la Ciudad, que separa el apellido
  con una coma (`npm run calles:build`, CC BY 2.5 AR). Conserva las mismas palabras, así que buscar en el orden viejo
  también la encuentra. Los ids no cambian.
- Se descartan, con contador y aviso, paradas y puntos de recorrido con coordenadas inválidas.
- Los recorridos se simplifican (Douglas-Peucker, 3 m): con los colectivos reales pasan de 884 mil a 226 mil puntos.
- `network.json` (`format: 3`, `src/lib/model/network-file.ts`): las paradas van en columnas (tabla de
  prefijos de id, líneas como índices, coordenadas en microgrados con deltas) y los recorridos como
  polilíneas codificadas con 6 decimales. La app también lee el formato anterior, sin `format`.
- Con los feeds reales de CABA (29,3 millones de filas de `stop_times`) la ingesta tarda ~33 s y usa ~1,3 GB.
  Resultado: `network.json` 3,4 MB (0,9 MB con gzip), `shapes.json` 1,2 MB (0,6), `routing.json` 7,4 MB (1,4) y 43.395
  archivos de salidas (474 MB en total, el más grande 202 KB).

## Búsqueda

- Índice MiniSearch en un Web Worker, con las líneas y las paradas de la región. `npm run bench:search`
  mide cada consulta letra por letra con la red real.
- **Dos fases para un solo carácter:** "1" coincide por prefijo con ~22.000 documentos de AMBA (50–100 ms).
  El worker contesta primero con el término exacto, sin prefijo ni errores de tipeo (menos de 1 ms), y
  si pasan 150 ms sin otra tecla contesta con la búsqueda completa, con el mismo id. Una tecla nueva
  cancela la búsqueda completa pendiente, así quien escribe rápido nunca la espera. La lista muestra la
  respuesta rápida y la reemplaza por la completa; el lector de pantalla anuncia la cantidad una sola
  vez, al final. Desde 2 caracteres hay una sola fase. La lógica está en `src/lib/search/phases.ts`.
- **Números de línea:** el feed de colectivos de la Ciudad no tiene una línea "60", sino sus ramales
  (60C, 60F…). Cada ramal se indexa también con su número, así "60" los encuentra a todos.
- **Las líneas primero:** con un término de línea (con una cifra, o de hasta dos caracteres: "60",
  "D"), las líneas pesan 3 veces más que las paradas. Las paradas guardan los nombres de sus líneas, y
  una de Cabildo, con 19 ramales del 60, ganaba por sumar un prefijo por ramal. Las búsquedas por
  palabra ("constitucion") no cambian.
- **Ramales agrupados:** si una línea tiene 2 o más ramales del mismo modo, la lista muestra un solo
  resultado ("Línea 60 · 19 ramales") en el lugar de su mejor ramal; al elegirlo se despliegan los
  ramales debajo, sin dibujarlos en el mapa (Escape los pliega). Un ramal escrito completo ("60C") va
  primero, solo. Se agrupa todo nombre de número seguido de letras ("60C", "707AZU", "505R3", "96Ñ").
  Los municipios repiten números: el 506 de Almirante Brown y el de La Plata son dos grupos, y cuando
  pasa eso cada uno muestra su partido ("Línea 506 · 6 ramales · Almirante Brown"). Los códigos del feed
  ("JNAMBA152") se pueden buscar, pero nunca se muestran.
- **Palabras de tipo:** "línea", "ramal", "estación" y "parada" no se buscan; "subte", "tren" y
  "colectivo" (también "bondi" y "micro") tampoco, y además filtran por modo, aunque haya otra pestaña
  elegida: "subte d" busca "d" solo en el subte. Si la consulta es solo esa palabra, se busca tal cual.

## Paradas cerca de mí

- El botón pide la ubicación recién al tocarlo, lista las 10 paradas más cercanas en línea recta (hasta 1,5 km, según las
  pestañas de medios), con sus líneas, y las encuadra en el mapa. El cálculo es del dispositivo (`src/lib/nearby`): la posición
  no se manda ni se guarda, y se olvida al cerrar la lista. Los pedazos de mapa que se bajan sí muestran la zona que se mira.
- "Salir de acá", en cada parada, la pone de origen del viaje sin abrirla: lo que guarda el planificador es la parada, no la posición.
- Avisa si no hay permiso, si no hay señal, si la ubicación es aproximada y si está fuera de la región (y ofrece la otra, si
  corresponde).

## Tiempo real (Fase 2)

- `GET /api/realtime/<región>/arrivals?stop=<id>` devuelve las llegadas y su estado
  (`live`, `stale` o `scheduled`). El servidor consulta la fuente como máximo una vez
  cada 15 s por parada (caché con coalescencia y tope de 2000 entradas), sin importar cuántos
  clientes consulten. Una parada que no existe en la red responde 404 sin consultar la fuente.
- El panel consulta cada 20 s. Si no hay señal, muestra el horario programado.
- `REALTIME_SOURCE=mock|ba-transporte|off`: en desarrollo usa por defecto una fuente simulada
  (horario más una demora inventada, marcada "simulado" en la UI); en producción
  queda en `off`.
- **API de Transporte de la Ciudad (sin probar todavía con la API real):** con
  `REALTIME_SOURCE=ba-transporte`, `BA_TRANSPORTE_CLIENT_ID` y `BA_TRANSPORTE_CLIENT_SECRET`, AMBA
  muestra llegadas en vivo del subte (`/subtes/forecastGTFS`, JSON) y de los colectivos de la Ciudad
  (`/colectivos/tripUpdates`, GTFS-Realtime, decodificado sin dependencias en
  `src/lib/realtime/sources/`). Cada feed se baja entero como mucho una vez cada 15 s por instancia y
  se reparte por parada; encima sigue la caché por parada. Si falta una credencial, avisa una vez y
  queda apagado. Si la API falla o tarda más de 8 s, la app vuelve al último dato o al horario. Las
  credenciales viajan en la URL, como pide la API, pero nunca aparecen en logs, errores ni respuestas.
  `BA_TRANSPORTE_BASE_URL` (opcional, solo https) cambia la base si la API se muda. Las paradas del
  feed en vivo que no existen en `stop-ids.json` se cuentan y se avisan una vez: así se ve el primer
  día si los ids actuales no coinciden con los del GTFS de 2019. Los trenes no tienen conector.
- **Caché y límites compartidos (Redis, opcional):** en Vercel cada instancia tiene su propia memoria.
  Con `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` (o `KV_REST_API_URL` y `KV_REST_API_TOKEN`,
  los que carga la integración de Upstash en Vercel), la caché de llegadas, el límite de reportes y el de intentos del admin
  pasan a Redis, por la API REST de Upstash con `fetch` (`src/lib/server/redis.ts`). Sin esas
  variables, o con una sola (se avisa una vez), todo sigue en memoria. Si Redis falla, tarda más de
  300 ms o responde un error, la caché sigue en memoria y el límite vuelve al contador en memoria de
  la instancia: una falla de infraestructura nunca bloquea reportes por sí sola. Se avisa una vez por
  caída y Redis no se vuelve a consultar durante 30 s. Las claves llevan el prefijo `transito:` y el
  límite usa el hash salado de la IP. Las llegadas se conservan 10 min en Redis, así otra instancia
  puede mostrar el último dato como "señal vieja" si la fuente falla.

## Ruteo (Fase 3)

- `src/lib/routing/raptor.ts` implementa RAPTOR: devuelve el conjunto de viajes no dominados
  entre hora de llegada y cantidad de combinaciones, con transbordos a pie de hasta 400 m
  y 1 min para cambiar de vehículo.
- `src/lib/routing/plan-day.ts` corre el ruteador una sola vez con los servicios de tres días de
  servicio: el de anoche (sus viajes GTFS que pasan de las 24:00), el de hoy y el de mañana, cada
  viaje corrido por el desfasaje de su día (medido, así que respeta los cambios de horario). Un
  viaje puede combinar un servicio de anoche con uno de hoy, o el último de hoy con el primero de mañana.
- La UI ("Salir de acá" / "Llegar acá" en una parada) muestra el viaje más rápido y el de menos
  combinaciones, con filtros por medio de transporte (propios del viaje, aparte de las pestañas del
  mapa) y "solo líneas con monitoreo en vivo", y selector de salida (ahora, o una hora de hoy o de mañana). Las llegadas después de medianoche se marcan "día siguiente".
- **Mañana como respaldo (decidido):** los viajes de mañana solo aparecen si con los de hoy y anoche
  no se llega. Si con hoy y anoche se llega, no se ofrece uno que use servicios de mañana aunque
  llegue antes: así no se mezclan días cuando no hace falta. No se mira más allá de mañana.
- **Después del último servicio:** un viaje puede salir hoy y seguir mañana (p. ej. el último Roca y
  el primer subte C). Su tarjeta lo dice: "El viaje sigue mañana, jueves 3 de diciembre: el subte C
  sale a las 05:30". El aviso general "No quedan más viajes hoy. Estos son los primeros de mañana,
  <día y fecha>" sale solo cuando todos los viajes son enteramente de mañana.
- **Esperas largas:** si un viaje espera más de una hora entre dos vehículos (p. ej. toda la noche en
  Constitución), se planea otra vez saliendo más tarde y se ofrece también ese viaje (el Roca de las
  04:23 y el C de las 05:42), si llega a lo sumo tanto más tarde como sale. Si llega a la misma hora,
  reemplaza al que espera. Esa segunda corrida usa servicios de mañana solo si la primera ya los
  usaba, así respeta el respaldo.
- **Empates:** a igual hora de llegada y cantidad de combinaciones, gana el viaje que sube más tarde
  al primer vehículo, también entre viajes de días de servicio distintos. En la tarjeta: "más rápido",
  "menos combinaciones" y "sale más tarde".
- **Viaje en el mapa:** al elegir una tarjeta se dibujan sus tramos y el mapa se encuadra ahí (una vez por
  elección: la actualización de cada minuto no lo mueve). El ruteador devuelve todas las paradas de cada
  tramo y `src/lib/map/trip-lines.ts` recorta con ellas el recorrido de la línea; si ninguno pasa por ahí,
  une las paradas. Las caminatas van en línea recta, punteadas. En el celular el planificador se achica al
  viaje elegido.
- Se calcula en un Web Worker (`routing.worker.ts`): descarga `routing.json` solo al abrir un plan y el mapa no se traba.
- **Formato compacto de `routing.json` (versión 2):** los viajes de un patrón casi siempre comparten los
  tiempos entre paradas, así que cada juego distinto de tiempos se guarda una vez (perfil) y cada viaje es
  su primera salida más un perfil. Con los colectivos reales: 29 millones de horarios -> 3.133 perfiles y
  441 mil viajes; el archivo pasa de 189 MB a 7,4 MB sin perder información. El ruteador lo lee sin expandirlo
  (~0,4 s para armarse y ~45 ms por consulta en una computadora).
- **Viajes que se adelantan:** RAPTOR supone que en un patrón ningún viaje pasa a otro. Los datos reales
  no lo cumplen (un rápido que sale después y llega antes), así que el ruteador parte esos patrones en
  grupos donde nadie adelanta a nadie. Sin eso, podía subir a un colectivo que ya había pasado.
- Limitación: todavía no incorpora tiempo real.

## Uso sin conexión y favoritos (Fase 4)

- **PWA instalable:** `manifest.webmanifest` e íconos PNG (`npm run icons`).
- **Service worker** (solo en producción): los datos de `/data/` se piden con `?v=<generatedAt>` y se
  sirven desde la caché porque la URL cambia con cada ingesta; `network.json` va primero por red y cae a
  la caché. Tras cargar la red, la app avisa al service worker, que borra los datos de versiones viejas.
  Hay topes de entradas, y `/api` y `/admin` nunca se cachean. La app queda lista sin conexión a partir
  de la segunda visita; sin conexión se muestra un aviso y los horarios programados de lo ya visto.
- **Mapa sin conexión:** si el estilo del mapa base no se puede bajar, se dibujan las líneas y las paradas
  sobre un fondo liso y se avisa.
  Con el mapa propio, el service worker guarda los pedazos ya vistos (hasta 600, además del índice del
  mapa), así que lo recorrido sigue ahí. Al volver la conexión se piden los que faltaban.
- **Sin WebGL2** (MapLibre lo necesita) o si el mapa falla al arrancar, se muestra un aviso en su lugar y el
  resto de la app sigue andando.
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
  `POST /api/admin/reports/purge` (`{"retentionDays": 30}`, opcional) o, todos los días, con el cron de
  Vercel de `vercel.json`: `GET /api/cron/purge-reports` a las 06:17 UTC (03:17 en Argentina; en el
  plan Hobby puede correr en cualquier minuto de esa hora). Hace falta `CRON_SECRET` (24 caracteres o
  más) en las variables del proyecto: Vercel lo manda como `Authorization: Bearer`, y sin él la ruta
  responde 401 y no purga.
- Limitación: sin Redis, el límite de reportes y el de intentos del admin son por instancia (en memoria);
  con Redis (ver "Tiempo real") se comparten. El del admin guarda el hash de la IP (con la sal de los
  reportes si está), nunca la IP. Si Redis falla, los dos vuelven a la memoria de la instancia. El tope
  de pendientes sigue en memoria.

## Despliegue con datos reales

Las salidas por parada de AMBA son 43 mil archivos (~474 MB): no conviene que viajen con el deploy.
Se sirven desde un bucket público de Supabase Storage (o desde R2, ver "Archivos en Cloudflare R2") y el resto (`network.json`, `routing.json`,
~22 MB) sigue en la app.

1. `npm run gtfs:fetch && npm run gtfs:ingest` en una máquina con los feeds.
2. `npm run data:upload` con `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` (entorno o `.env.local`).
   Crea el bucket `transito-datos` (público, solo JSON) si no existe, sube solo los archivos que
   cambiaron, borra los de paradas que ya no existen y escribe `<región>/departures-manifest.json` al
   final. Al terminar imprime el valor de `NEXT_PUBLIC_DEPARTURES_BASE_URL`.
3. En el deploy: `NEXT_PUBLIC_DEPARTURES_BASE_URL` y un build que tenga los feeds
   (`npm run gtfs:fetch && npm run build`). Con esa variable, `npm run build` no escribe `departures/`,
   la app los pide al bucket con `?v=<versión de los datos>` (el CDN lo trata como un objeto nuevo), el
   origen del bucket entra en `connect-src` y el service worker (registrado como
   `sw.js?departures=<base>`, una vez por cada dirección) los guarda para usarlos sin conexión.

`gtfs:fetch` guarda cada zip con el `ETag` y el `Last-Modified` del portal (en Vercel, en
`.next/cache/gtfs`, que su caché de build conserva) y la vez siguiente pregunta si cambió: si el
portal responde 304 reusa el zip y el build no vuelve a bajar los 200 MB de colectivos (unos 8 minutos
desde Vercel). Reintenta cada descarga hasta cuatro veces; si igual falla, usa el zip anterior.
`npm run gtfs:fetch -- --force` baja todo de nuevo. Si un build trae un feed nuevo (el log dice
`(nuevo)` en vez de `(sin cambios)`), hay que repetir los pasos 1 y 2: las salidas del bucket son
las del feed anterior.

Los archivos se sobrescriben en su lugar, así que entre la subida y el deploy nuevo la app vieja lee
salidas nuevas; con los mismos feeds el contenido es idéntico. Plan gratis de Supabase: 1 GB de
almacenamiento y 5 GB + 5 GB (CDN) de tráfico por mes; cada parada consultada pesa ~11 KB en promedio.
Probado contra un servidor que imita la API de Storage (con errores 503 al azar): 43.424 archivos en
menos de 2 minutos, y una segunda pasada sin cambios no sube nada.

## Archivos en Cloudflare R2

El mapa base propio y las salidas por parada pueden servirse desde un bucket privado de R2, que publica un
Worker de solo lectura (`worker/`). Así una pausa de Supabase solo afecta a los reportes.

**El Worker** acepta GET y HEAD, con rangos (206), `ETag` y 304, y solo publica `maps/*.pmtiles` y
`data/<región>/departures/*.json`; el resto del bucket responde 404. Los navegadores solo pueden leerlo desde
los orígenes de `ALLOWED_ORIGINS` (`worker/wrangler.jsonc`) y desde localhost. No lleva claves: el
bucket está vinculado.

```bash
cd worker
npm ci
npx wrangler login     # una sola vez, con la cuenta de Cloudflare que tiene el bucket
npm run deploy         # imprime la URL https://transito-archivos.<cuenta>.workers.dev
```

**Para activarlo,** en el deploy de la app: `NEXT_PUBLIC_FILES_URL=<esa URL>` y un build nuevo. Desde ahí el
mapa es el propio. Las salidas siguen en Supabase mientras exista `NEXT_PUBLIC_DEPARTURES_BASE_URL`, que
tiene prioridad: al borrarla (y con otro build) pasan a R2. **Con las dos, la segunda es el respaldo:** si Supabase
no responde en 10 s o pasó su cupo, la app le pide los horarios al Worker (un 404 no cuenta: es una parada sin salidas).
Para que sirva, las salidas tienen que estar subidas a los dos lados. Para usar un dominio propio alcanza con
cambiar `NEXT_PUBLIC_FILES_URL`. Si cambia el dominio de la app, hay que sumarlo a `ALLOWED_ORIGINS`.

**Para actualizar los archivos** hacen falta `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` y
`R2_SECRET_ACCESS_KEY` en `.env.local`:

- Mapa (un par de veces por año): `npm run map:build && npm run map:upload`, commit de `basemap.json` y deploy.
  Son 73 MB. El nombre lleva la fecha y un hash, así que nunca se pisa el que está en uso.
- Salidas: `npm run gtfs:ingest && npm run data:upload -- --to=r2`. Solo sube lo que cambió.

**Límites del plan gratis:**

| | Límite | Uso |
| --- | --- | --- |
| Pedidos al Worker | 100.000 por día | 14 al abrir el mapa; entre 44 y 76 si además se busca un viaje; 1 por parada consultada |
| Escrituras en R2 | 1 millón por mes | 43.424 por cada subida completa de las salidas |
| Lecturas de R2 | 10 millones por mes | a lo sumo una por pedido al Worker |
| Espacio en R2 | 10 GB | 73 MB por mapa y 475 MB de salidas |

El primero es el que manda: alcanza para unas 1.300 visitas diarias con viaje (o 7.000 que solo abran el
mapa), sin contar lo que el navegador ya tiene guardado. Pasado el límite, el Worker responde con error
hasta las 21:00 (medianoche UTC): el mapa vuelve solo a OpenFreeMap, pero las paradas no muestran horarios si salen solo de ahí (sin
`NEXT_PUBLIC_DEPARTURES_BASE_URL`). El
plan pago de Workers (US$ 5 por mes) incluye 10 millones de pedidos por mes. La caché en el borde ahorra lecturas de R2, no pedidos, y
Cloudflare solo la garantiza con un dominio propio.

**Para probarlo sin tocar el bucket real:**

```bash
cd worker && npm run seed && npm run dev      # bucket local con public/data y data/maps, en el puerto 8788
NEXT_PUBLIC_FILES_URL=http://localhost:8788 npx next build
NEXT_PUBLIC_FILES_URL=http://localhost:8788 npm run smoke    # suma las pruebas del mapa propio
```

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

1. Fuentes: credenciales de la API de Transporte BA (tiempo real y feeds vigentes) y feed de Córdoba;
   para La Plata, las líneas que faltan. Feriados: cargar los días turísticos de 2027 en `DECREED` cuando se publiquen.
2. Despliegue: el proyecto de Supabase ya existe, con el bucket de salidas y las migraciones de
   reportes. Cada proyecto de Vercel tiene que configurarse como dice "Despliegue con datos reales".
   Si el CDN de la Ciudad falla durante el build, esa región cae a los datos de ejemplo (`--real` en
   vez de eso hace fallar el build).
3. Planificador: los viajes entre días de servicio ya se encuentran en una sola corrida, con mañana
   como respaldo (decidido, ver "Ruteo"), el aviso por viaje cuando sigue mañana y la alternativa que
   sale más tarde cuando hay una espera larga. Falta el tiempo real.
4. Fase 2: crear la base de Redis (Upstash) y cargar sus variables; probar el conector de la API de
   Transporte cuando lleguen las credenciales (data.buenosaires.gob.ar dice que la API está suspendida
   y en revisión).
5. Reportes: las tres migraciones de `supabase/migrations` ya están aplicadas (la tercera da permisos explícitos solo al rol del servidor, para proyectos creados sin "Grant API access to new tables automatically"); la purga corre todos los días con el cron de Vercel.
6. Dependencias: TypeScript 7 queda en espera. `eslint-config-next` 16.5 acepta TypeScript menor a 6.1, así
   que Dependabot lo ignora (`.github/dependabot.yml`). Cuando `eslint-config-next` y typescript-eslint
   lo soporten, sacar esa regla y probar la actualización.

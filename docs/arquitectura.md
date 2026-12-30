# Arquitectura

[← Volver al README](../README.md)

Cómo está armada la app y por qué: archivos, decisiones, mapa, búsqueda, paradas cercanas y uso sin conexión.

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

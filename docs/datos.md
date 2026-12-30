# Datos

[← Volver al README](../README.md)

De dónde salen los horarios y los recorridos, y qué hace la ingesta con ellos.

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

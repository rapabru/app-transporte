# Ruteo y tiempo real

[← Volver al README](../README.md)

Cómo se calculan los viajes y de dónde salen las llegadas en vivo.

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

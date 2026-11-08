# Tránsito

App de transporte público multimodal para CABA/AMBA, La Plata y Córdoba:
subte, tren, colectivo e interurbano, con prioridad en baja latencia, uso sin
conexión y degradación a horarios programados cuando no hay datos en vivo.

> **Estado:** Fase 1 en curso, con **datos de ejemplo**. Los horarios se
> generan con frecuencias fijas y las coordenadas son aproximadas; no sirven
> para viajar.

## Puesta en marcha

```bash
npm install
npm run gtfs:sample   # genera GTFS de ejemplo en data/gtfs/<región>/sample
npm run dev           # copia el worker de MapLibre, ingesta el GTFS y levanta Next.js
```

Otros comandos: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`.

## Arquitectura

```
data/gtfs/<región>/<feed>/*.txt      GTFS estático (hoy: ejemplos generados)
scripts/make-sample-gtfs.ts          generador de los feeds de ejemplo
scripts/ingest.ts                    GTFS -> public/data/<región>/
  network.json                       líneas, paradas, recorridos, calendarios
  departures/<parada>.json           salidas programadas, un archivo por parada
src/lib/model/types.ts               modelo normalizado (Agency, Route, Stop, Trip, ServiceAlert…)
src/lib/gtfs/                        parser CSV y normalización
src/lib/connectors/<región>/         qué feeds usa cada región y cómo clasificar sus líneas
src/lib/schedule/departures.ts       calendarios, feriados y próximas salidas
src/lib/search/                      índice MiniSearch, ejecutado en un Web Worker
src/components/                      mapa (MapLibre), búsqueda, panel de detalle
```

Decisiones:

- **IDs con prefijo** `región:feed:id`, porque los IDs crudos se repiten entre feeds.
- **"Interurbano" lo decide cada región** (`classifyRoute`), ya que no es un `route_type` de GTFS.
- **Las salidas se reparten por parada** para que el cliente baje solo lo que mira.
  Con los datos reales del AMBA, `stop_times` pesa cientos de MB.
- **Cada dato con horario lleva su origen** (`Freshness`: `live`, `stale` o `scheduled`).
  Hoy todo es `scheduled` y se muestra "Horario programado (sin señal en vivo)".
- **Mapa base:** OpenFreeMap (sin API key). Se cambia con `NEXT_PUBLIC_MAP_STYLE`.

## Tiempo real (Fase 2, sin credenciales)

- `GET /api/realtime/<región>/arrivals?stop=<id>` devuelve las llegadas y su estado
  (`live`, `stale` o `scheduled`). El servidor consulta la fuente como máximo una vez
  cada 15 s por parada (caché con coalescencia), sin importar cuántos clientes consulten.
- El panel consulta cada 20 s. Si no hay señal, muestra el horario programado.
- `REALTIME_SOURCE=mock|off`: en desarrollo usa por defecto una fuente simulada
  (horario más una demora inventada, marcada "simulado" en la UI); en producción
  queda en `off`. Los conectores reales se agregan en `src/lib/realtime/` cuando haya
  credenciales de la API de Transporte BA.

## Ruteo (Fase 3)

- `scripts/ingest.ts` genera `public/data/<región>/routing.json` (patrones de recorrido y viajes).
- `src/lib/routing/raptor.ts` implementa RAPTOR: devuelve el conjunto de viajes no dominados
  entre hora de llegada y cantidad de combinaciones, con transbordos a pie de hasta 400 m
  y 1 min para cambiar de vehículo.
- La UI ("Salir de acá" / "Llegar acá" en una parada) muestra el viaje más rápido y el de menos
  combinaciones, con filtro "solo líneas con monitoreo en vivo".
- Limitaciones: se calcula en el hilo principal (con datos reales conviene un Web Worker), usa
  solo los servicios del día (no sube a viajes de la noche anterior que pasan de las 24:00) y todavía
  no incorpora tiempo real.

## Reportes de la comunidad (Fase 4)

- Cualquiera puede reportar sobre una parada (demora, sin servicio, parada dañada, otro), sin cuenta.
  Límite de 5 por hora por cliente; la IP se guarda solo como hash con sal.
- Los reportes entran como `pending` y no se ven hasta que se aprueban en `/admin/reports`
  (token en `ADMIN_TOKEN`; sin esa variable, la administración queda cerrada).
- Almacenamiento: con `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` usa Supabase (esquema en
  `supabase/migrations/`, con RLS y sin políticas: solo accede el servidor). En desarrollo, sin
  esas variables, usa memoria. En producción sin configurar, los reportes quedan deshabilitados.
- Limitación: el límite por cliente es en memoria, por instancia; con varias instancias conviene Redis.

## Próximos pasos

1. Fase 0: confirmar fuentes reales (API Transporte BA, GTFS de Trenes Argentinos,
   La Plata, Córdoba) y reemplazar los feeds `sample` en cada conector.
2. Fase 2: conectores reales y caché en Redis (Upstash) con la misma interfaz que
   `createTtlCache`; activables con credenciales en `.env.local`.

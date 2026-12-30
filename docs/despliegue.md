# Despliegue

[← Volver al README](../README.md)

Cómo se publican la app, los horarios y el mapa.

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

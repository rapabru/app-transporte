<div align="center">

<img src="docs/img/icono.svg" width="96" alt="">

# Tránsito

**Subte, tren y colectivo en un solo mapa, para CABA/AMBA, La Plata y Córdoba.**

Buscá una parada, planeá un viaje y mirá las próximas salidas. También sin conexión.

[**Abrir la app →**](https://app-transporte-eight.vercel.app)

![Next.js 16](https://img.shields.io/badge/Next.js-16-0f172a?style=flat-square&logo=nextdotjs) ![React 19](https://img.shields.io/badge/React-19-0284c7?style=flat-square&logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-estricto-3178c6?style=flat-square&logo=typescript&logoColor=white) ![MapLibre](https://img.shields.io/badge/MapLibre-GL-0e7490?style=flat-square&logo=maplibre&logoColor=white) ![WCAG 2.2 AA](https://img.shields.io/badge/WCAG_2.2-AA-15803d?style=flat-square)

<br>

<img src="docs/img/viaje.webp" width="100%" alt="Un viaje de Plaza Italia a Constitución: las opciones a la izquierda y el recorrido dibujado en el mapa">

</div>

<br>

## Qué hace

| Función | Detalle |
| --- | --- |
| 🧭 **Planea viajes** | Combina subte, tren, colectivo y caminata, y explica cada opción paso a paso |
| 📍 **Paradas cerca de mí** | Las 10 más cercanas, con "Salir de acá" en cada una. La ubicación no se manda ni se guarda |
| 🔎 **Búsqueda inmediata** | 43.929 paradas y todas las líneas, con o sin acentos. También entiende "bondi" |
| 🕐 **Próximas salidas** | Por parada, con el destino en palabras y no el código del ramal |
| 🚇 **Bocas de subte** | Las 379 de la Ciudad: ascensor, escalera mecánica, rampa y combinaciones |
| 📶 **Sin conexión** | Lo que ya miraste sigue andando: mapa, horarios y viajes |
| 🌙 **De día y de noche** | Dos estilos de mapa propios, y se recuerda el que elegiste |
| ♿ **Para todos** | Se usa entera con el teclado, y cada pantalla pasa la revisión automática de accesibilidad |

<br>

<div align="center">
<table>
  <tr>
    <td width="25%"><img src="docs/img/cel-inicio.webp" alt="El mapa al abrir la app, con las líneas de subte y tren"></td>
    <td width="25%"><img src="docs/img/cel-cerca.webp" alt="La lista de paradas cercanas, con su distancia y sus líneas"></td>
    <td width="25%"><img src="docs/img/cel-parada.webp" alt="Las próximas salidas de Plaza Italia"></td>
    <td width="25%"><img src="docs/img/cel-cordoba.webp" alt="La línea 65 de Córdoba y sus paradas"></td>
  </tr>
  <tr align="center">
    <td>Al abrir</td>
    <td>Cerca de mí</td>
    <td>Próximas salidas</td>
    <td>Córdoba</td>
  </tr>
</table>
</div>

## Qué datos usa

> [!IMPORTANT]
> Los horarios son **de referencia**: los datos públicos que hay son viejos. La app repite su semana tipo y lo avisa en pantalla.
> Todavía no hay llegadas en vivo.

| Región | Líneas y ramales | Paradas | Horarios | Fuente |
| --- | ---: | ---: | --- | --- |
| **CABA / AMBA** | 1.087 | 43.929 | 2019 a 2021 | Datos abiertos de la Ciudad de Buenos Aires |
| **La Plata** | 60 | 2.847 | 2019 y 2020 | Los mismos. Faltan la 129, la 508, la 518 y casi toda la Este |
| **Córdoba** | 72 | 5.115 | Sin horarios | OpenStreetMap: solo recorridos y paradas |

## Cómo probarla

Hace falta **Node 24** o superior.

```bash
npm install
npm run dev          # http://localhost:3000
```

Con eso, CABA y La Plata usan datos de ejemplo. Para usar los reales (unos 200 MB):

```bash
npm run gtfs:fetch
npm run dev
```

Las variables de entorno son opcionales en desarrollo: están explicadas en [`.env.example`](.env.example).

Antes de subir a `main`, que publica:

```bash
npm run ci           # tipos, lint, tests, build y recorrido en un Chrome sin ventana
```

## Cómo funciona

```mermaid
flowchart LR
  A["Datos públicos<br/>GTFS y OpenStreetMap"] --> B["Ingesta<br/>npm run gtfs:ingest"]
  B --> C["Red, recorridos y ruteo<br/>van con la app en Vercel"]
  B --> D["Horarios por parada<br/>Supabase, con respaldo en R2"]
  E["Mapa propio<br/>PMTiles en R2"] --> F
  C --> F(["App en el navegador"])
  D --> F
```

La búsqueda y el cálculo de viajes corren **en el dispositivo**, cada uno en su Web Worker. Por eso responden al instante y siguen
andando sin conexión.

## Documentación

| Página | Contenido |
| --- | --- |
| [**Arquitectura**](docs/arquitectura.md) | Archivos, decisiones, mapa, búsqueda y uso sin conexión |
| [**Datos**](docs/datos.md) | Fuentes, ingesta, vigencia y feriados |
| [**Ruteo y tiempo real**](docs/ruteo.md) | Cómo se calculan los viajes y las llegadas en vivo |
| [**Reportes**](docs/reportes.md) | Avisos de la comunidad y su moderación |
| [**Despliegue**](docs/despliegue.md) | Vercel, Supabase y Cloudflare R2 |
| [**Desarrollo**](docs/desarrollo.md) | Todos los comandos, pruebas, seguridad y próximos pasos |

## Créditos

Horarios y bocas de subte: [Gobierno de la Ciudad de Buenos Aires](https://data.buenosaires.gob.ar). Mapa y recorridos de Córdoba:
© colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright), con estilos de [Protomaps](https://protomaps.com).
El detalle de las licencias está en [`public/licencias.txt`](public/licencias.txt).

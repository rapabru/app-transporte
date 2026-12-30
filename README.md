<div align="center">

<img src="docs/img/icono.svg" width="96" alt="">

# TransportAPP

**Subte, tren y colectivo en un solo mapa, para CABA/AMBA, La Plata y Córdoba.**

Buscá una parada, planeá un viaje y mirá las próximas salidas. También sin conexión.

[**Abrir la app →**](https://apptransportar.vercel.app)

[Qué hace](#qué-hace) · [Datos](#qué-datos-usa) · [Cómo funciona](#cómo-funciona) · [Probarla](#cómo-probarla) · [Colaborar](#colaborar)

![Next.js 16](https://img.shields.io/badge/Next.js-16-0f172a?style=flat-square&logo=nextdotjs) ![React 19](https://img.shields.io/badge/React-19-0284c7?style=flat-square&logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-estricto-3178c6?style=flat-square&logo=typescript&logoColor=white) ![MapLibre](https://img.shields.io/badge/MapLibre-GL-0e7490?style=flat-square&logo=maplibre&logoColor=white) ![Licencia AGPL-3.0](https://img.shields.io/badge/Licencia-AGPL--3.0-7c3aed?style=flat-square) ![WCAG 2.2 AA](https://img.shields.io/badge/WCAG_2.2-AA-15803d?style=flat-square)

<br>

<img src="docs/img/viaje.webp" width="100%" alt="Un viaje de Plaza Italia a Constitución: las opciones a la izquierda y el recorrido dibujado en el mapa">

</div>

<br>

Moverse por Buenos Aires es combinar: un colectivo hasta la estación, el tren, dos paradas de subte. TransportAPP junta todo eso en un
solo mapa y te dice cómo llegar, desde el navegador del celular, sin cuenta ni instalación.

Está hecha para usarse en la calle: abre rápido, busca mientras escribís, funciona cuando se corta la señal y no manda tu
ubicación a ningún lado.

## Qué hace

### Te dice cómo llegar

Elegís de dónde a dónde y compara las opciones: la más rápida y la de menos combinaciones. Cada una se abre paso a paso, con la
hora y la parada de cada tramo, y se dibuja en el mapa. Podés sacar medios ("sin colectivo"), salir ahora o a otra hora, y guardar
el viaje de todos los días. Si el último servicio ya pasó, te avisa y muestra los primeros de mañana.

### Te muestra lo que tenés cerca

<table>
  <tr>
    <td width="25%"><img src="docs/img/cel-inicio.webp" alt="El mapa al abrir la app, con las líneas de subte y tren"></td>
    <td width="25%"><img src="docs/img/cel-cerca.webp" alt="La lista de paradas cercanas, con su distancia y sus líneas"></td>
    <td width="25%"><img src="docs/img/cel-parada.webp" alt="Las próximas salidas de Plaza Italia"></td>
    <td width="25%"><img src="docs/img/cel-cordoba.webp" alt="La línea 65 de Córdoba y sus paradas"></td>
  </tr>
  <tr align="center">
    <td>Al abrir</td>
    <td>Paradas cerca de mí</td>
    <td>Próximas salidas</td>
    <td>Una línea en Córdoba</td>
  </tr>
</table>

"Paradas cerca de mí" lista las diez más cercanas, con sus líneas y un botón para salir desde ahí. El cálculo se hace en tu
teléfono: la ubicación no se manda ni se guarda (los pedazos de mapa que se bajan sí muestran qué zona mirás).

### Se lee de lejos y de cerca

<table>
  <tr>
    <td width="50%"><img src="docs/img/colectivos.webp" alt="Los recorridos de colectivo de la Ciudad, más marcados en las avenidas que comparten varias líneas"></td>
    <td width="50%"><img src="docs/img/bocas.webp" alt="Las bocas de subte del centro, con la letra y el color de cada línea"></td>
  </tr>
  <tr>
    <td valign="top"><b>Colectivos.</b> De lejos son trazos finos, más marcados donde pasan varias líneas. Al acercarte aparecen todos los recorridos y las paradas.</td>
    <td valign="top"><b>Bocas de subte.</b> Las 379 de la Ciudad, con ascensor, escalera mecánica, rampa y combinaciones. De lejos, una por estación.</td>
  </tr>
</table>

### Y además

| Función | Detalle |
| --- | --- |
| 🔎 **Busca como hablamos** | Con o sin acentos, por línea, ramal o esquina. "bondi 60" también vale |
| 📶 **Funciona sin conexión** | Lo que ya miraste sigue ahí: mapa, horarios y viajes |
| 🌙 **De día y de noche** | Dos estilos de mapa propios; recuerda el que elegiste. [Así se ve de día](docs/img/dia.webp) |
| ♿ **Accesible** | Se usa entera con el teclado, y cada pantalla pasa una revisión automática en cuatro tamaños |
| 💬 **Avisos de la gente** | Cualquiera puede reportar una demora o una parada dañada; se publican después de revisarlos |
| 🔒 **Sin cuenta ni rastreo** | Favoritos y viajes quedan en tu navegador |

## Qué datos usa

> [!IMPORTANT]
> Los horarios son **de referencia**: los datos públicos que hay son viejos. La app repite su semana tipo y lo avisa en pantalla.
> Todavía no hay llegadas en vivo.

| Región | Líneas y ramales | Paradas | Horarios | Fuente |
| --- | ---: | ---: | --- | --- |
| **CABA / AMBA** | 1.087 | 43.929 | 2019 a 2021 | Datos abiertos de la Ciudad de Buenos Aires |
| **La Plata** | 60 | 2.847 | 2019 y 2020 | Los mismos. Faltan la 129, la 508, la 518 y casi toda la Este |
| **Córdoba** | 72 | 5.115 | Sin horarios | OpenStreetMap: solo recorridos y paradas |

## Cómo funciona

```mermaid
flowchart LR
  A["Datos públicos<br/>GTFS y OpenStreetMap"] --> B["Ingesta<br/>npm run gtfs:ingest"]
  B --> C["Red, recorridos y ruteo<br/>viajan con la app"]
  B --> D["Horarios por parada<br/>Supabase, con respaldo en Cloudflare R2"]
  E["Mapa propio<br/>PMTiles en R2"] --> F
  C --> F(["App en el navegador"])
  D --> F
```

La búsqueda y el cálculo de viajes corren **en tu dispositivo**, cada uno en su propio Web Worker: por eso siguen andando sin
conexión y el mapa no se traba. Algunos problemas que hubo que resolver:

- **29 millones de horarios en un teléfono.** Los viajes de un mismo recorrido casi siempre tardan lo mismo entre paradas. Guardando
  cada juego de tiempos una sola vez, el archivo de ruteo de AMBA pasó de 189 a 7,4 MB, sin perder información.
- **Buscar entre 43.929 paradas mientras escribís.** El índice vive en el navegador y el 95 % de las consultas responde en menos de
  20 ms en una computadora.
- **Viajes que cruzan la medianoche.** Un viaje puede combinar el último tren de hoy con el primer subte de mañana. El ruteador usa
  RAPTOR y mira ayer, hoy y mañana en una sola corrida.
- **Datos con nombres imposibles.** "821 GARAY JUAN DE AV." se lee "Av. Juan de Garay 821", y "19 - IDA" dice adónde va.
- **Que no dependa de un solo servidor.** Si no responde el de los horarios, los pide a otro. Si falla el mapa propio, usa uno público.

**Hecha con** Next.js, React, TypeScript, MapLibre, Tailwind, Zustand, TanStack Query y MiniSearch. **1.066 tests**, y antes de cada
publicación un recorrido completo de la app en un Chrome real.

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

## Documentación

| Página | Contenido |
| --- | --- |
| [**Arquitectura**](docs/arquitectura.md) | Archivos, decisiones, mapa, búsqueda y uso sin conexión |
| [**Datos**](docs/datos.md) | Fuentes, ingesta, vigencia y feriados |
| [**Ruteo y tiempo real**](docs/ruteo.md) | Cómo se calculan los viajes y las llegadas en vivo |
| [**Reportes**](docs/reportes.md) | Avisos de la comunidad y su moderación |
| [**Despliegue**](docs/despliegue.md) | Vercel, Supabase y Cloudflare R2 |
| [**Desarrollo**](docs/desarrollo.md) | Todos los comandos, pruebas, seguridad y próximos pasos |

## Lo que sigue

- [ ] Llegadas en vivo de subte y colectivo: el conector está escrito, faltan las credenciales de la API de la Ciudad
- [ ] Horarios vigentes, cuando se publiquen
- [ ] Las líneas que faltan en La Plata
- [ ] Horarios de Córdoba

## Colaborar

Lo que más ayuda es **avisar cuando algo no coincide con la calle**: una parada mal ubicada, un recorrido que cambió, un nombre mal
escrito. Para eso, o para una idea, abrí un [issue](../../issues). **Si sabés de un GTFS vigente** de AMBA, La Plata o Córdoba, mejor todavía.

Para cambios de código, abrí un issue antes de empezar algo grande, y corré `npm run ci` antes del pull request.

## Licencia y créditos

El código es de **Bruno Rapacini** y tiene licencia [AGPL-3.0](LICENSE): podés usarlo y modificarlo, y si publicás una versión
modificada, también como sitio web, tenés que compartir su código.

Los datos tienen la suya. Horarios y bocas de subte: [Gobierno de la Ciudad de Buenos Aires](https://data.buenosaires.gob.ar). Mapa y
recorridos de Córdoba: © colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright), con estilos de
[Protomaps](https://protomaps.com). El detalle está en [`public/licencias.txt`](public/licencias.txt).

<sub>TransportAPP es un proyecto independiente: no es una app oficial de ninguna empresa de transporte ni del Gobierno.</sub>

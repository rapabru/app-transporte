# Reportes de la comunidad

[← Volver al README](../README.md)

Cómo se guardan, se limitan y se moderan.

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
  con Redis (ver [Tiempo real](ruteo.md)) se comparten. El del admin guarda el hash de la IP (con la sal de los
  reportes si está), nunca la IP. Si Redis falla, los dos vuelven a la memoria de la instancia. El tope
  de pendientes sigue en memoria.

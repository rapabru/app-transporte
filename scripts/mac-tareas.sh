#!/bin/bash
# The two checks that GitHub Actions cannot run while the account's billing is unpaid, on this Mac with launchd.
#
#   npm run tareas:instalar    installs both and runs the Supabase one right away
#   npm run tareas:quitar      removes them; the logs stay
#   scripts/mac-tareas.sh supabase | bocas    runs one by hand
#
# Only curl and what macOS brings: launchd does not see the Node of nvm, and a task that cannot even
# start has no way to show its notice.

set -uo pipefail
export LC_ALL=C

APP="${TRANSITO_APP:-https://app-transporte-eight.vercel.app}"
BOCAS="https://cdn.buenosaires.gob.ar/datosabiertos/datasets/sbase/bocas-subte/bocas-de-subte.geojson"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/transito"
# A copy: the worktree this is installed from gets deleted, and launchd has no permission to read the Desktop.
COPY="$HOME/Library/Application Support/transito/mac-tareas.sh"

# Up to a minute of retries: right after waking up, the Mac has no network yet.
get() { curl --fail --silent --show-error --retry "${TRANSITO_RETRIES:-6}" --retry-all-errors --max-time 30 "$@"; }

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

fail() {
  log "FALLA: $1"
  # An alert and not a notification: macOS drops those of osascript unless Script Editor is allowed to show them. It
  # closes itself before the next run, which launchd would skip while this one is still waiting.
  osascript -e 'on run argv' -e 'display alert "TransportAPP: " & (item 2 of argv) message (item 1 of argv) as critical giving up after 18000' \
    -e 'end run' "$1" "$2" >/dev/null || log "No se pudo mostrar el aviso"
  exit 1
}

# The free plan pauses a project with little database activity in 7 days: production lost its
# timetables and reports from 2026-12-13 to 2026-12-23.
supabase() {
  local stop body csp origins origin base
  # The app only queries the database for stops that exist.
  for stop in 205696 204229 20855 207307 6861100616 6861127342; do
    body=$(get "$APP/api/reports?region=amba&stop=amba:colectivos:$stop") || fail "La app no respondió los reportes. Registro: ~/Library/Logs/transito" "Supabase despierto"
    [[ "$body" == *'"enabled":true'* ]] || fail "Los reportes responden, pero sin la base de datos." "Supabase despierto"
  done
  # The app's own policy names where the timetables come from: Supabase, or the files Worker. While
  # both are named, both have to answer.
  csp=$(get --head "$APP/") || fail "La app no responde." "Supabase despierto"
  origins=$(grep -i '^content-security-policy' <<<"$csp" | grep -oE 'connect-src [^;]*' | grep -oE 'https://[^ ]+' | grep -v openfreemap)
  [[ -n "$origins" ]] || fail "La app no dice de dónde salen los horarios." "Supabase despierto"
  for origin in $origins; do
    case "$origin" in
      *.supabase.co) base="$origin/storage/v1/object/public/transito-datos" ;;
      *) base="$origin/data" ;;
    esac
    get --output /dev/null "$base/amba/departures/amba__colectivos__205696.json" || fail "No responden los horarios de $origin" "Supabase despierto"
  done
  log "supabase: ok, reportes y horarios ($(wc -w <<<"$origins" | tr -d ' ') direcciones)"
}

# Compares with the published app and not with the repo, so that it stops by itself once the new file is published.
bocas() {
  local headers modified city published
  headers=$(get --head "$BOCAS") || fail "No responde el archivo de la Ciudad." "Bocas de subte"
  modified=$(tr -d '\r' <<<"$headers" | sed -nE 's/^[Ll]ast-[Mm]odified: //p')
  city=$(date -j -u -f '%a, %d %b %Y %H:%M:%S GMT' "$modified" '+%Y-%m-%d') || fail "El archivo de la Ciudad vino sin fecha." "Bocas de subte"
  published=$(get "$APP/bocas/subte.json" | sed -nE 's/^\{"updated":"([0-9-]+)".*/\1/p')
  [[ -n "$published" ]] || fail "No se pudo leer la fecha de las bocas publicadas." "Bocas de subte"
  [[ "$city" == "$published" ]] || fail "La Ciudad cambió el archivo ($city; el nuestro es del $published). Para sumarlo: npm run bocas:build" "Bocas de subte"
  log "bocas: ok, sin cambios desde el $city"
}

label() { echo "ar.transito.$1"; }

plist() { # name, extra keys
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$(label "$1")</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$COPY</string><string>$1</string></array>
<key>StandardOutPath</key><string>$LOGS/$1.log</string>
<key>StandardErrorPath</key><string>$LOGS/$1.log</string>
$2
</dict></plist>
PLIST
}

# StartCalendarInterval and not StartInterval: only the first one makes up on waking for a time missed while asleep.
at() { echo "<dict><key>Hour</key><integer>$1</integer><key>Minute</key><integer>$2</integer>${3:-}</dict>"; }

unload() {
  local name
  for name in supabase bocas; do
    launchctl bootout "gui/$UID/$(label "$name")" 2>/dev/null
    rm -f "$AGENTS/$(label "$name").plist"
  done
}

instalar() {
  local name
  unload
  mkdir -p "$AGENTS" "$LOGS" "$(dirname "$COPY")"
  cp "$0" "$COPY" || exit 1
  # RunAtLoad: also on login, for a Mac that was turned off at those hours.
  plist supabase "<key>StartCalendarInterval</key><array>$(at 0 23)$(at 6 23)$(at 12 23)$(at 18 23)</array><key>RunAtLoad</key><true/>" >"$AGENTS/$(label supabase).plist"
  plist bocas "<key>StartCalendarInterval</key>$(at 9 17 "<key>Weekday</key><integer>1</integer>")" >"$AGENTS/$(label bocas).plist"
  for name in supabase bocas; do
    plutil -lint -s "$AGENTS/$(label "$name").plist" && launchctl bootstrap "gui/$UID" "$AGENTS/$(label "$name").plist" || exit 1
  done
  echo "Instaladas: Supabase cada 6 horas y bocas los lunes a las 9:17. Registro en $LOGS"
}

quitar() {
  unload
  rm -f "$COPY"
  rmdir "$(dirname "$COPY")" 2>/dev/null
  echo "Quitadas. El registro queda en $LOGS"
}

case "${1:-}" in
  supabase | bocas | instalar | quitar) "$1" ;;
  *) echo "Uso: $0 instalar | quitar | supabase | bocas" >&2; exit 2 ;;
esac

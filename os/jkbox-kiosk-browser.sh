#!/usr/bin/env bash
set -euo pipefail

# Launches Chromium in fullscreen kiosk mode after the local jkbox backend is healthy,
# and supports temporary YouTube TV login (--youtube-login / --youtube-close) using the
# same Chromium profile (~/.config/chromium/Default) without breaking the kiosk session.

MODE="kiosk"
DRY_RUN=0
LOGIN_URL="${JKBOX_YOUTUBE_LOGIN_URL:-https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F}"
LOGIN_PID_FILE="${JKBOX_YOUTUBE_LOGIN_PID_FILE:-/tmp/jkbox-youtube-login.pid}"
PROFILE_DIR="${JKBOX_CHROMIUM_PROFILE_DIR:-${HOME}/.config/chromium/Default}"
CDP_PORT="${JKBOX_YOUTUBE_LOGIN_CDP_PORT:-9223}"
REMOTE_LOGIN=0

usage() {
  cat <<'EOF'
Uso: jkbox-kiosk-browser.sh [--dry-run] [--youtube-login [url]] [--remote-login] [--cdp-port <porta>] [--youtube-close] [--youtube-logout]

Opções:
  --dry-run                Imprime KIOSK_URL / HEALTH_URL (ou comando de login) sem abrir o Chromium
  --youtube-login [url]    Abre janela do YouTube/Google no perfil do kiosk para login
  --remote-login           Inicia o login com CDP local (127.0.0.1) dimensionado para espelhamento no /remote
  --cdp-port <porta>       Porta local (127.0.0.1) do Chrome DevTools Protocol para login remoto (padrão: 9223)
  --youtube-close          Fecha a janela temporária de login no YouTube e devolve o foco ao kiosk
  --youtube-logout         Fecha a janela de login e limpa os cookies do perfil Chromium do kiosk
  -h, --help               Exibe esta ajuda
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --youtube-login)
      MODE="youtube-login"
      if [ "$#" -ge 2 ] && [[ "${2:-}" != --* ]]; then
        LOGIN_URL="$2"
        shift 2
      else
        shift
      fi
      ;;
    --remote-login)
      REMOTE_LOGIN=1
      shift
      ;;
    --cdp-port)
      if [ "$#" -lt 2 ] || ! printf '%s' "${2:-}" | grep -Eq '^[0-9]+$'; then
        printf '[jkbox-kiosk-browser] ERRO: --cdp-port exige uma porta numérica.\n' >&2
        exit 2
      fi
      CDP_PORT="$2"
      shift 2
      ;;
    --youtube-close)
      MODE="youtube-close"
      shift
      ;;
    --youtube-logout)
      MODE="youtube-logout"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf '[jkbox-kiosk-browser] Argumento desconhecido: %s\n' "$1" >&2
      exit 2
      ;;
  esac
done

validate_login_url() {
  local url="$1"
  if printf '%s' "$url" | grep -Eq '^https://([a-z0-9-]+\.)?(google\.com|youtube\.com)(/|$)'; then
    return 0
  fi
  return 1
}

format_local_http_url() {
  local port="$1"
  local suffix="${2:-/}"
  if [ "$port" = "80" ]; then
    printf 'http://127.0.0.1%s' "$suffix"
  else
    printf 'http://127.0.0.1:%s%s' "$port" "$suffix"
  fi
}

load_env_file() {
  local env_file="$1"
  [ -f "$env_file" ] && [ -r "$env_file" ] || return 0
  local line key val
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    [ -z "$line" ] || [[ "$line" == \#* ]] && continue
    if [[ "$line" == export\ * ]]; then
      line="${line#export }"
      line="${line#"${line%%[![:space:]]*}"}"
    fi
    [[ "$line" != *=* ]] && continue
    key="${line%%=*}"
    key="${key%"${key##*[![:space:]]}"}"
    val="${line#*=}"
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"
    if [[ "$val" =~ ^\"(.*)\"$ ]] || [[ "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    case "$key" in
      PORT|LEGACY_REDIRECT_PORT|KIOSK_PREFER_PORT_80|JKBOX_KIOSK_URL)
        if [ -z "${!key:-}" ]; then
          printf -v "$key" '%s' "$val"
        fi
        ;;
    esac
  done < "$env_file"
}

find_browser() {
  if [ -n "${JKBOX_BROWSER_BIN:-}" ] && command -v "$JKBOX_BROWSER_BIN" >/dev/null 2>&1; then
    printf '%s' "$JKBOX_BROWSER_BIN"
    return 0
  fi
  for candidate in chromium chromium-browser google-chrome; do
    if command -v "$candidate" >/dev/null 2>&1; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

ensure_display_env() {
  export DISPLAY="${DISPLAY:-:0}"
  if [ -z "${XAUTHORITY:-}" ] && [ -f "${HOME}/.Xauthority" ]; then
    export XAUTHORITY="${HOME}/.Xauthority"
  fi
}

close_login_window() {
  if [ -f "$LOGIN_PID_FILE" ]; then
    local pid
    pid="$(tr -d '[:space:]' < "$LOGIN_PID_FILE" 2>/dev/null || true)"
    if [ -n "$pid" ] && printf '%s' "$pid" | grep -Eq '^[0-9]+$'; then
      kill "$pid" 2>/dev/null || true
    fi
    rm -f "$LOGIN_PID_FILE"
  fi
  # The login Chromium usually hands its URL to the running kiosk browser and exits, so the PID above
  # is already gone and the YouTube tab would stay on top of the jukebox. Close login tabs via CDP (#171).
  local self_dir node_bin close_helper
  self_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  node_bin="${JKBOX_NODE_BIN:-$(command -v node || true)}"
  close_helper="${self_dir}/lib/kiosk-close-login-tabs.mjs"
  if [ -n "$node_bin" ] && [ -f "$close_helper" ]; then
    "$node_bin" "$close_helper" --cdp-port "$CDP_PORT" || true
  fi
}

if [ "$MODE" = "youtube-close" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    printf 'MODE=youtube-close\nLOGIN_PID_FILE=%s\n' "$LOGIN_PID_FILE"
    exit 0
  fi
  close_login_window
  exit 0
fi

if [ "$MODE" = "youtube-logout" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    printf 'MODE=youtube-logout\nPROFILE_DIR=%s\n' "$PROFILE_DIR"
    exit 0
  fi
  close_login_window
  rm -f \
    "${PROFILE_DIR}/Cookies" \
    "${PROFILE_DIR}/Cookies-journal" \
    "${PROFILE_DIR}/Network/Cookies" \
    "${PROFILE_DIR}/Network/Cookies-journal"
  exit 0
fi

if [ "$MODE" = "youtube-login" ]; then
  if ! validate_login_url "$LOGIN_URL"; then
    printf '[jkbox-kiosk-browser] ERRO: URL de login inválida (permitido apenas google.com/youtube.com): %s\n' "$LOGIN_URL" >&2
    exit 2
  fi
  if ! printf '%s' "$CDP_PORT" | grep -Eq '^[0-9]+$' || [ "$CDP_PORT" -lt 1024 ] || [ "$CDP_PORT" -gt 65535 ]; then
    printf '[jkbox-kiosk-browser] ERRO: porta CDP inválida: %s\n' "$CDP_PORT" >&2
    exit 2
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    printf 'MODE=youtube-login\nLOGIN_URL=%s\nPROFILE_DIR=%s\nREMOTE_LOGIN=%s\nCDP_PORT=%s\nREMOTE_DEBUGGING_ADDRESS=127.0.0.1\n' \
      "$LOGIN_URL" "$PROFILE_DIR" "$REMOTE_LOGIN" "$CDP_PORT"
    exit 0
  fi
  BROWSER_BIN="$(find_browser || true)"
  if [ -z "$BROWSER_BIN" ]; then
    printf '[jkbox-kiosk-browser] ERRO: Chromium não encontrado no PATH.\n' >&2
    exit 1
  fi
  ensure_display_env
  close_login_window
  USER_DATA_DIR="$(dirname "$PROFILE_DIR")"
  PROFILE_NAME="$(basename "$PROFILE_DIR")"
  EXTRA_FLAGS=(
    --user-data-dir="$USER_DATA_DIR"
    --profile-directory="$PROFILE_NAME"
    --remote-debugging-address=127.0.0.1
    --remote-debugging-port="$CDP_PORT"
  )
  if [ "$REMOTE_LOGIN" -eq 1 ]; then
    EXTRA_FLAGS+=(--window-size=480,760)
  else
    EXTRA_FLAGS+=(--start-fullscreen)
  fi
  nohup "$BROWSER_BIN" \
    --new-window \
    "${EXTRA_FLAGS[@]}" \
    --noerrdialogs \
    --disable-infobars \
    --disable-session-crashed-bubble \
    --disable-features=TranslateUI \
    --no-first-run \
    "$LOGIN_URL" >/dev/null 2>&1 &
  printf '%s\n' "$!" > "$LOGIN_PID_FILE"
  exit 0
fi

JKBOX_ENV_FILE="${JKBOX_ENV_FILE:-/etc/jkbox/jkbox.env}"
load_env_file "$JKBOX_ENV_FILE"

PORT="${PORT:-80}"
PRIMARY_PORT="$PORT"
case "${KIOSK_PREFER_PORT_80:-}" in
  1|true|TRUE|yes|YES|on|ON)
    PRIMARY_PORT="80"
    ;;
esac

KIOSK_URL="${JKBOX_KIOSK_URL:-$(format_local_http_url "$PRIMARY_PORT" "/?kiosk=1")}"
HEALTH_URL="$(format_local_http_url "$PRIMARY_PORT" "/api/health")"

if [ "$DRY_RUN" -eq 1 ]; then
  printf 'KIOSK_URL=%s\nHEALTH_URL=%s\n' "$KIOSK_URL" "$HEALTH_URL"
  exit 0
fi

clear_crash_flags() {
  local prefs="${PROFILE_DIR}/Preferences"
  if [ -f "$prefs" ] && command -v sed >/dev/null 2>&1; then
    sed -i 's/"exited_cleanly":false/"exited_cleanly":true/g; s/"exit_type":"Crashed"/"exit_type":"Normal"/g' "$prefs" 2>/dev/null || true
  fi
}

BROWSER_BIN="$(find_browser || true)"
if [ -z "$BROWSER_BIN" ]; then
  printf '[jkbox-kiosk-browser] ERRO: Chromium não encontrado no PATH.\n' >&2
  exit 1
fi

CANDIDATE_PORTS=()
append_candidate_port() {
  local p="$1"
  [ -z "$p" ] || [ "$p" = "0" ] && return 0
  local existing
  for existing in "${CANDIDATE_PORTS[@]:-}"; do
    [ "$existing" = "$p" ] && return 0
  done
  CANDIDATE_PORTS+=("$p")
}

append_candidate_port "80"
append_candidate_port "$PRIMARY_PORT"
append_candidate_port "$PORT"
append_candidate_port "${LEGACY_REDIRECT_PORT:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WATCHDOG_SCRIPT="${SCRIPT_DIR}/lib/kiosk-cdp-watchdog.mjs"
CURL_BIN="${JKBOX_CURL_BIN:-curl}"
NODE_BIN="${JKBOX_NODE_BIN:-$(command -v node || true)}"
HEALTH_POLL_INTERVAL="${JKBOX_KIOSK_HEALTH_INTERVAL_SEC:-1}"
HEALTH_MAX_ATTEMPTS="${JKBOX_KIOSK_HEALTH_MAX_ATTEMPTS:-0}"
KIOSK_MAX_RUNS="${JKBOX_KIOSK_MAX_RUNS:-0}"
ACTIVE_HEALTH_URL="$HEALTH_URL"

check_health_url() {
  local url="$1"
  local body
  body="$("$CURL_BIN" -fsSL --max-time 2 "$url" 2>/dev/null)" || return 1
  printf '%s' "$body" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true'
}

wait_for_healthy_backend() {
  local attempt=0
  local candidate_port candidate_health
  while true; do
    for candidate_port in "${CANDIDATE_PORTS[@]}"; do
      candidate_health="$(format_local_http_url "$candidate_port" "/api/health")"
      if check_health_url "$candidate_health"; then
        ACTIVE_HEALTH_URL="$candidate_health"
        if [ -z "${JKBOX_KIOSK_URL:-}" ]; then
          KIOSK_URL="$(format_local_http_url "$candidate_port" "/?kiosk=1")"
        fi
        return 0
      fi
    done
    attempt=$((attempt + 1))
    if [ "$attempt" -eq 1 ] || [ $((attempt % 15)) -eq 0 ]; then
      printf '[jkbox-kiosk-browser] Aguardando backend saudável em (%s) [tentativa %s]...\n' "${CANDIDATE_PORTS[*]}" "$attempt" >&2
    fi
    if [ "$HEALTH_MAX_ATTEMPTS" -gt 0 ] && [ "$attempt" -ge "$HEALTH_MAX_ATTEMPTS" ]; then
      printf '[jkbox-kiosk-browser] ERRO: backend não respondeu saudável após %s tentativas.\n' "$attempt" >&2
      return 1
    fi
    sleep "$HEALTH_POLL_INTERVAL"
  done
}

BROWSER_PID=""
WATCHDOG_PID=""

stop_pid() {
  local pid="$1"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
}

cleanup_children() {
  stop_pid "$WATCHDOG_PID"
  WATCHDOG_PID=""
  stop_pid "$BROWSER_PID"
  BROWSER_PID=""
}

trap cleanup_children EXIT INT TERM

run_count=0
while true; do
  wait_for_healthy_backend
  clear_crash_flags
  "$BROWSER_BIN" \
    --kiosk \
    --remote-debugging-address=127.0.0.1 \
    --remote-debugging-port="$CDP_PORT" \
    --noerrdialogs \
    --disable-infobars \
    --disable-session-crashed-bubble \
    --disable-features=TranslateUI \
    --no-first-run \
    --check-for-update-interval=31536000 \
    --autoplay-policy=no-user-gesture-required \
    --use-fake-ui-for-media-stream \
    --ignore-gpu-blocklist \
    --enable-webgl \
    "$KIOSK_URL" &
  BROWSER_PID="$!"

  if [ -n "$NODE_BIN" ] && [ -f "$WATCHDOG_SCRIPT" ]; then
    "$NODE_BIN" "$WATCHDOG_SCRIPT" \
      --cdp-port "$CDP_PORT" \
      --kiosk-url "$KIOSK_URL" \
      --health-url "$ACTIVE_HEALTH_URL" &
    WATCHDOG_PID="$!"
  fi

  wait "$BROWSER_PID" || true
  BROWSER_PID=""
  stop_pid "$WATCHDOG_PID"
  WATCHDOG_PID=""

  run_count=$((run_count + 1))
  if [ "$KIOSK_MAX_RUNS" -gt 0 ] && [ "$run_count" -ge "$KIOSK_MAX_RUNS" ]; then
    break
  fi
  sleep 2
done

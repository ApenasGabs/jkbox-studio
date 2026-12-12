#!/usr/bin/env bash
set -euo pipefail

# Controla o desligamento/religamento real do painel do Kiosk (all-in-one HP 220 eDP-1):
#   1. Mecanismo principal: DPMS via xset (xset +dpms && xset dpms force off / xset dpms force on && xset s off -dpms)
#   2. Reforço opcional: backlight ACPI (/sys/class/backlight/acpi_video0/bl_power) quando gravável
#   3. Fallback/detecção opcional: HDMI-CEC (cec-ctl / cec-client) caso exista monitor/TV externa
# Nunca usa xrandr --off para não alterar a geometria do Chromium Kiosk.

ACTION=""
DRY_RUN=0

JKBOX_USER="${JKBOX_USER:-jkbox}"
JKBOX_DEV_DIR="${JKBOX_DEV_DIR:-/dev}"
JKBOX_DRM_DIR="${JKBOX_DRM_DIR:-/sys/class/drm}"
JKBOX_BACKLIGHT_DIR="${JKBOX_BACKLIGHT_DIR:-/sys/class/backlight}"
JKBOX_BACKLIGHT_PATH="${JKBOX_BACKLIGHT_PATH:-}"
JKBOX_BACKLIGHT_OFF_VALUE="${JKBOX_BACKLIGHT_OFF_VALUE:-1}"
JKBOX_BACKLIGHT_ON_VALUE="${JKBOX_BACKLIGHT_ON_VALUE:-0}"
JKBOX_CEC_CTL_BIN="${JKBOX_CEC_CTL_BIN:-cec-ctl}"
JKBOX_CEC_CLIENT_BIN="${JKBOX_CEC_CLIENT_BIN:-cec-client}"
JKBOX_XSET_BIN="${JKBOX_XSET_BIN:-xset}"
JKBOX_TIMEOUT_BIN="${JKBOX_TIMEOUT_BIN:-timeout}"
JKBOX_CEC_TIMEOUT_SEC="${JKBOX_CEC_TIMEOUT_SEC:-8}"
JKBOX_XSET_TIMEOUT_SEC="${JKBOX_XSET_TIMEOUT_SEC:-3}"

usage() {
  cat <<'EOF'
Uso: jkbox-display.sh {off|on|status} [--dry-run]

Controla o painel/tela do Kiosk (DPMS + backlight ACPI opcional + CEC opcional):
  off         Força DPMS off (sem xrandr --off), desliga backlight se gravável e envia standby CEC opcional
  on          Restaura DPMS on sem screensaver, liga backlight se gravável e envia wake CEC opcional
  status      Imprime JSON com backend ("dpms"|"dpms+backlight"|"cec"|"none"), panel ("on"|"off") e drm
  --dry-run   Simula os comandos sem alterar o hardware ou servidor X
  -h, --help  Exibe esta ajuda
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    off|on|status)
      if [ -n "$ACTION" ]; then
        printf '[jkbox-display] ERRO: ação duplicada: %s\n' "$1" >&2
        exit 2
      fi
      ACTION="$1"
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf '[jkbox-display] ERRO: argumento desconhecido: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -z "$ACTION" ]; then
  printf '[jkbox-display] ERRO: informe uma ação: off, on ou status.\n' >&2
  usage >&2
  exit 2
fi

log_warn() {
  printf '[jkbox-display] AVISO: %s\n' "$*" >&2
}

log_dry() {
  printf '[jkbox-display] [dry-run] %s\n' "$*"
}

resolve_user_home() {
  local user_home=""
  if command -v getent >/dev/null 2>&1; then
    user_home="$(getent passwd "$JKBOX_USER" 2>/dev/null | cut -d: -f6 || true)"
  fi
  if [ -z "$user_home" ]; then
    user_home="/home/${JKBOX_USER}"
  fi
  printf '%s' "$user_home"
}

ensure_display_env() {
  export DISPLAY="${DISPLAY:-:0}"
  if [ -z "${XAUTHORITY:-}" ]; then
    if [ -n "${HOME:-}" ] && [ -f "${HOME}/.Xauthority" ]; then
      export XAUTHORITY="${HOME}/.Xauthority"
    else
      local kiosk_home
      kiosk_home="$(resolve_user_home)"
      if [ -f "${kiosk_home}/.Xauthority" ]; then
        export XAUTHORITY="${kiosk_home}/.Xauthority"
      fi
    fi
  fi
}

has_cmd() {
  local bin="$1"
  [ -n "$bin" ] && command -v "$bin" >/dev/null 2>&1
}

run_with_timeout() {
  local sec="$1"
  shift
  if has_cmd "$JKBOX_TIMEOUT_BIN"; then
    "$JKBOX_TIMEOUT_BIN" "$sec" "$@"
  else
    "$@"
  fi
}

find_cec_ctl_device() {
  if [ -n "${JKBOX_CEC_DEV:-}" ]; then
    if [ -e "$JKBOX_CEC_DEV" ]; then
      printf '%s' "$JKBOX_CEC_DEV"
      return 0
    fi
    return 1
  fi

  local dev
  shopt -s nullglob
  for dev in "${JKBOX_DEV_DIR}"/cec*; do
    if [ -e "$dev" ]; then
      shopt -u nullglob
      printf '%s' "$dev"
      return 0
    fi
  done
  shopt -u nullglob
  return 1
}

has_cec_client_adapter() {
  has_cmd "$JKBOX_CEC_CLIENT_BIN" || return 1
  if [ "${JKBOX_CEC_USB_PRESENT:-}" = "1" ]; then
    return 0
  fi
  if [ "${JKBOX_CEC_USB_PRESENT:-}" = "0" ]; then
    return 1
  fi
  local list_out=""
  list_out="$(run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CLIENT_BIN" -l 2>/dev/null || true)"
  if printf '%s' "$list_out" | grep -Eq 'Found devices:[[:space:]]*[1-9]|^[[:space:]]*device:[[:space:]]*[0-9]+'; then
    return 0
  fi
  return 1
}

CEC_MODE="none"
CEC_DEV=""

detect_cec() {
  if has_cmd "$JKBOX_CEC_CTL_BIN"; then
    CEC_DEV="$(find_cec_ctl_device || true)"
    if [ -n "$CEC_DEV" ]; then
      CEC_MODE="cec-ctl"
      return 0
    fi
  fi
  if has_cec_client_adapter; then
    CEC_MODE="cec-client"
    return 0
  fi
  CEC_MODE="none"
  return 1
}

detect_dpms_available() {
  has_cmd "$JKBOX_XSET_BIN" || return 1
  if [ -n "${JKBOX_DPMS_AVAILABLE:-}" ]; then
    [ "$JKBOX_DPMS_AVAILABLE" = "1" ]
    return $?
  fi
  run_with_timeout "$JKBOX_XSET_TIMEOUT_SEC" "$JKBOX_XSET_BIN" q >/dev/null 2>&1
}

find_backlight_power_file() {
  if [ -n "$JKBOX_BACKLIGHT_PATH" ]; then
    if [ -f "$JKBOX_BACKLIGHT_PATH" ]; then
      printf '%s' "$JKBOX_BACKLIGHT_PATH"
      return 0
    fi
    return 1
  fi

  local acpi_path="${JKBOX_BACKLIGHT_DIR}/acpi_video0/bl_power"
  if [ -f "$acpi_path" ]; then
    printf '%s' "$acpi_path"
    return 0
  fi

  local f
  shopt -s nullglob
  for f in "${JKBOX_BACKLIGHT_DIR}"/*/bl_power; do
    if [ -f "$f" ]; then
      shopt -u nullglob
      printf '%s' "$f"
      return 0
    fi
  done
  shopt -u nullglob
  return 1
}

backlight_is_writable() {
  local bl_path="$1"
  [ -n "$bl_path" ] && [ -f "$bl_path" ] && [ -w "$bl_path" ]
}

set_backlight_power() {
  local val="$1"
  local bl_path
  bl_path="$(find_backlight_power_file || true)"
  if ! backlight_is_writable "$bl_path"; then
    return 0
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    log_dry "printf '%s\n' '${val}' > ${bl_path}"
    return 0
  fi
  if ! printf '%s\n' "$val" > "$bl_path" 2>/dev/null; then
    log_warn "falha ao escrever backlight (${bl_path})."
  fi
}

get_cec_ctl_phys_addr() {
  local info=""
  info="$(run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CTL_BIN" -d "$CEC_DEV" 2>/dev/null || true)"
  local addr=""
  addr="$(printf '%s\n' "$info" | sed -nE 's/.*Physical Address[[:space:]]*:[[:space:]]*([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+).*/\1/p' | head -n 1)"
  if [ -n "$addr" ] && [ "$addr" != "f.f.f.f" ]; then
    printf '%s' "$addr"
  else
    printf '1.0.0.0'
  fi
}

cec_off() {
  if [ "$CEC_MODE" = "cec-ctl" ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      log_dry "${JKBOX_CEC_CTL_BIN} -d ${CEC_DEV} --playback --to 0 --standby"
      return 0
    fi
    if ! run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CTL_BIN" -d "$CEC_DEV" --playback --to 0 --standby >/dev/null 2>&1; then
      log_warn "cec-ctl standby falhou ou expirou (${CEC_DEV}); mantendo DPMS."
    fi
  elif [ "$CEC_MODE" = "cec-client" ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      log_dry "printf 'standby 0\n' | ${JKBOX_CEC_CLIENT_BIN} -s -d 1"
      return 0
    fi
    if ! printf 'standby 0\n' | run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CLIENT_BIN" -s -d 1 >/dev/null 2>&1; then
      log_warn "cec-client standby falhou ou expirou; mantendo DPMS."
    fi
  fi
}

cec_on() {
  if [ "$CEC_MODE" = "cec-ctl" ]; then
    local phys_addr
    phys_addr="$(get_cec_ctl_phys_addr)"
    if [ "$DRY_RUN" -eq 1 ]; then
      log_dry "${JKBOX_CEC_CTL_BIN} -d ${CEC_DEV} --playback --to 0 --image-view-on"
      log_dry "${JKBOX_CEC_CTL_BIN} -d ${CEC_DEV} --playback --active-source phys-addr=${phys_addr}"
      return 0
    fi
    if ! run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CTL_BIN" -d "$CEC_DEV" --playback --to 0 --image-view-on >/dev/null 2>&1; then
      log_warn "cec-ctl image-view-on falhou ou expirou (${CEC_DEV})."
    fi
    if ! run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CTL_BIN" -d "$CEC_DEV" --playback --active-source "phys-addr=${phys_addr}" >/dev/null 2>&1; then
      log_warn "cec-ctl active-source falhou ou expirou (${CEC_DEV})."
    fi
  elif [ "$CEC_MODE" = "cec-client" ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      log_dry "printf 'on 0\nas\n' | ${JKBOX_CEC_CLIENT_BIN} -s -d 1"
      return 0
    fi
    if ! printf 'on 0\nas\n' | run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CLIENT_BIN" -s -d 1 >/dev/null 2>&1; then
      log_warn "cec-client on/active-source falhou ou expirou."
    fi
  fi
}

dpms_off() {
  if [ "$DRY_RUN" -eq 1 ]; then
    if has_cmd "$JKBOX_XSET_BIN"; then
      log_dry "${JKBOX_XSET_BIN} +dpms"
      log_dry "${JKBOX_XSET_BIN} dpms force off"
    fi
    return 0
  fi
  has_cmd "$JKBOX_XSET_BIN" || return 0
  if ! run_with_timeout "$JKBOX_XSET_TIMEOUT_SEC" "$JKBOX_XSET_BIN" +dpms >/dev/null 2>&1; then
    log_warn "xset +dpms falhou (DISPLAY=${DISPLAY})."
    return 0
  fi
  if ! run_with_timeout "$JKBOX_XSET_TIMEOUT_SEC" "$JKBOX_XSET_BIN" dpms force off >/dev/null 2>&1; then
    log_warn "xset dpms force off falhou (DISPLAY=${DISPLAY})."
  fi
}

dpms_on() {
  if [ "$DRY_RUN" -eq 1 ]; then
    if has_cmd "$JKBOX_XSET_BIN"; then
      log_dry "${JKBOX_XSET_BIN} dpms force on"
      log_dry "${JKBOX_XSET_BIN} s off -dpms"
    fi
    return 0
  fi
  has_cmd "$JKBOX_XSET_BIN" || return 0
  if ! run_with_timeout "$JKBOX_XSET_TIMEOUT_SEC" "$JKBOX_XSET_BIN" dpms force on >/dev/null 2>&1; then
    log_warn "xset dpms force on falhou (DISPLAY=${DISPLAY})."
  fi
  if ! run_with_timeout "$JKBOX_XSET_TIMEOUT_SEC" "$JKBOX_XSET_BIN" s off -dpms >/dev/null 2>&1; then
    log_warn "xset s off -dpms falhou (DISPLAY=${DISPLAY})."
  fi
}

query_tv_power() {
  local raw=""
  if [ "$CEC_MODE" = "cec-ctl" ]; then
    raw="$(run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CTL_BIN" -d "$CEC_DEV" --playback --to 0 --give-device-power-status 2>/dev/null || true)"
    if printf '%s' "$raw" | grep -Eqi 'Power Status:[[:space:]]*standby|pwr-state:[[:space:]]*standby'; then
      printf 'standby'
      return 0
    fi
    if printf '%s' "$raw" | grep -Eqi 'Power Status:[[:space:]]*on|pwr-state:[[:space:]]*on'; then
      printf 'on'
      return 0
    fi
  elif [ "$CEC_MODE" = "cec-client" ]; then
    raw="$(printf 'pow 0\n' | run_with_timeout "$JKBOX_CEC_TIMEOUT_SEC" "$JKBOX_CEC_CLIENT_BIN" -s -d 1 2>/dev/null || true)"
    if printf '%s' "$raw" | grep -Eqi 'power status:[[:space:]]*standby'; then
      printf 'standby'
      return 0
    fi
    if printf '%s' "$raw" | grep -Eqi 'power status:[[:space:]]*on'; then
      printf 'on'
      return 0
    fi
  fi
  printf 'unknown'
}

find_drm_dpms_file() {
  local f conn_dir
  shopt -s nullglob
  for f in "${JKBOX_DRM_DIR}"/card*-eDP-1/dpms; do
    if [ -f "$f" ]; then
      shopt -u nullglob
      printf '%s' "$f"
      return 0
    fi
  done
  for f in "${JKBOX_DRM_DIR}"/card*-*/dpms; do
    if [ -f "$f" ]; then
      conn_dir="$(dirname "$f")"
      if [ -f "${conn_dir}/status" ] && grep -qi '^connected$' "${conn_dir}/status" 2>/dev/null; then
        shopt -u nullglob
        printf '%s' "$f"
        return 0
      fi
    fi
  done
  for f in "${JKBOX_DRM_DIR}"/card*-*/dpms; do
    if [ -f "$f" ]; then
      shopt -u nullglob
      printf '%s' "$f"
      return 0
    fi
  done
  shopt -u nullglob
  return 1
}

query_drm_state() {
  local drm_file="" val=""
  drm_file="$(find_drm_dpms_file || true)"
  if [ -n "$drm_file" ] && [ -r "$drm_file" ]; then
    val="$(tr -cd 'A-Za-z0-9_-' < "$drm_file" 2>/dev/null || true)"
    if [ -n "$val" ]; then
      printf '%s' "$val"
      return 0
    fi
  fi

  if has_cmd "$JKBOX_XSET_BIN"; then
    local q_out=""
    q_out="$(run_with_timeout "$JKBOX_XSET_TIMEOUT_SEC" "$JKBOX_XSET_BIN" q 2>/dev/null || true)"
    if printf '%s' "$q_out" | grep -Eqi 'Monitor is Off'; then
      printf 'Off'
      return 0
    fi
    if printf '%s' "$q_out" | grep -Eqi 'Monitor is Standby'; then
      printf 'Standby'
      return 0
    fi
    if printf '%s' "$q_out" | grep -Eqi 'Monitor is Suspend'; then
      printf 'Suspend'
      return 0
    fi
    if printf '%s' "$q_out" | grep -Eqi 'Monitor is On'; then
      printf 'On'
      return 0
    fi
  fi

  printf 'unknown'
}

resolve_panel_state() {
  local drm_state="$1"
  local lower=""
  lower="$(printf '%s' "$drm_state" | tr '[:upper:]' '[:lower:]')"
  case "$lower" in
    off|standby|suspend)
      printf 'off'
      return 0
      ;;
    on)
      printf 'on'
      return 0
      ;;
  esac

  if [ "$CEC_MODE" != "none" ]; then
    local tv_power=""
    tv_power="$(query_tv_power)"
    if [ "$tv_power" = "standby" ]; then
      printf 'off'
      return 0
    fi
  fi

  printf 'on'
}

ensure_display_env
detect_cec || true

case "$ACTION" in
  off)
    dpms_off
    set_backlight_power "$JKBOX_BACKLIGHT_OFF_VALUE"
    cec_off
    ;;
  on)
    dpms_on
    set_backlight_power "$JKBOX_BACKLIGHT_ON_VALUE"
    cec_on
    ;;
  status)
    backend="none"
    bl_path="$(find_backlight_power_file || true)"
    if detect_dpms_available; then
      if backlight_is_writable "$bl_path" || [ "${JKBOX_BACKLIGHT_AVAILABLE:-}" = "1" ]; then
        backend="dpms+backlight"
      else
        backend="dpms"
      fi
    elif [ "$CEC_MODE" != "none" ]; then
      backend="cec"
    fi

    drm_state="$(query_drm_state)"
    panel_state="$(resolve_panel_state "$drm_state")"

    printf '{"backend":"%s","panel":"%s","drm":"%s"}\n' "$backend" "$panel_state" "$drm_state"
    ;;
esac

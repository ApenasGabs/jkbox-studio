#!/usr/bin/env bash
set -uo pipefail

# Keeps the native yt-dlp binary fresh (YouTube breaks old releases often). Never fails the caller:
# it runs from jkbox.service ExecStartPre and from jkbox-update.sh, so any problem only logs and exits 0.

DRY_RUN=0

usage() {
  cat <<'EOF'
Uso: jkbox-ytdlp-update.sh [--dry-run]

Atualiza o binário oficial do yt-dlp (instala se não existir). Sempre sai com código 0.

Variáveis de ambiente suportadas:
  JKBOX_YTDLP_AUTO_UPDATE   true|false (padrão: true). false desativa a atualização.
  JKBOX_YTDLP_BIN           Caminho do binário (padrão: /usr/local/bin/yt-dlp)
  JKBOX_YTDLP_URL           URL de download (padrão: release oficial mais recente)
  JKBOX_YTDLP_TIMEOUT       Timeout em segundos (padrão: 60)
  JKBOX_ENV_FILE            Arquivo de ambiente lido se as variáveis não estiverem definidas (padrão: /etc/jkbox/jkbox.env)
EOF
}

log() {
  printf '[jkbox-ytdlp] %s\n' "$*"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) log "Argumento desconhecido ignorado: $1"; shift ;;
  esac
done

ENV_FILE="${JKBOX_ENV_FILE:-/etc/jkbox/jkbox.env}"
if [ -z "${JKBOX_YTDLP_AUTO_UPDATE:-}" ] && [ -r "$ENV_FILE" ]; then
  JKBOX_YTDLP_AUTO_UPDATE="$(sed -n 's/^JKBOX_YTDLP_AUTO_UPDATE=//p' "$ENV_FILE" | tail -n 1 | tr -d '"'"'"'[:space:]')"
fi

AUTO_UPDATE="$(printf '%s' "${JKBOX_YTDLP_AUTO_UPDATE:-true}" | tr '[:upper:]' '[:lower:]')"
BIN="${JKBOX_YTDLP_BIN:-/usr/local/bin/yt-dlp}"
URL="${JKBOX_YTDLP_URL:-https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp}"
TIMEOUT="${JKBOX_YTDLP_TIMEOUT:-60}"

case "$AUTO_UPDATE" in
  0|false|no|off)
    log "Atualização automática desativada (JKBOX_YTDLP_AUTO_UPDATE=${AUTO_UPDATE})."
    exit 0
    ;;
esac

current_version() {
  if [ -x "$BIN" ]; then
    timeout 15 "$BIN" --version 2>/dev/null | head -n 1 || true
  fi
}

BEFORE="$(current_version)"

if [ "$DRY_RUN" -eq 1 ]; then
  if [ -n "$BEFORE" ]; then
    log "[dry-run] Executaria ${BIN} -U (versão atual ${BEFORE})"
  else
    log "[dry-run] Baixaria yt-dlp de ${URL} para ${BIN}"
  fi
  exit 0
fi

if [ -z "$BEFORE" ]; then
  log "yt-dlp ausente em ${BIN}; baixando release oficial..."
  tmp="${BIN}.download.$$"
  if timeout "$TIMEOUT" curl -fsSL -o "$tmp" "$URL" && chmod 0755 "$tmp" && mv -f "$tmp" "$BIN"; then
    log "yt-dlp instalado: $(current_version)"
  else
    rm -f "$tmp"
    log "AVISO: não foi possível baixar o yt-dlp (sem internet?). Seguindo sem atualizar."
  fi
  exit 0
fi

if timeout "$TIMEOUT" "$BIN" -U >/dev/null 2>&1; then
  AFTER="$(current_version)"
  if [ "$AFTER" != "$BEFORE" ]; then
    log "yt-dlp atualizado: ${BEFORE} -> ${AFTER}"
  else
    log "yt-dlp já na versão mais recente (${AFTER})"
  fi
else
  log "AVISO: falha ao atualizar o yt-dlp (${BEFORE} mantido). Sem internet ou binário não oficial."
fi
exit 0

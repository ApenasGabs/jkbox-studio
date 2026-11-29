#!/usr/bin/env bash
set -uo pipefail

# Keeps the native yt-dlp binary and the bgutil PO token provider + plugin fresh.
# Never fails the caller: it runs from jkbox.service ExecStartPre and from jkbox-update.sh,
# so any problem (e.g. offline party startup) only logs and exits 0.

DRY_RUN=0

usage() {
  cat <<'EOF'
Uso: jkbox-ytdlp-update.sh [--dry-run]

Atualiza o binário oficial do yt-dlp e o provedor de PO token bgutil-ytdlp-pot-provider
(plugin do yt-dlp + servidor Node local). Sempre sai com código 0.

Variáveis de ambiente suportadas:
  JKBOX_YTDLP_AUTO_UPDATE   true|false (padrão: true). false desativa a atualização.
  JKBOX_YTDLP_BIN           Caminho do binário (padrão: /usr/local/bin/yt-dlp)
  JKBOX_YTDLP_URL           URL de download (padrão: release oficial mais recente)
  JKBOX_YTDLP_TIMEOUT       Timeout em segundos (padrão: 60)
  JKBOX_POT_AUTO_UPDATE     true|false (padrão: segue JKBOX_YTDLP_AUTO_UPDATE)
  JKBOX_POT_REPO            Repositório GitHub do provedor (padrão: Brainicism/bgutil-ytdlp-pot-provider)
  JKBOX_POT_PLUGIN_DIR      Diretório de plugins do yt-dlp (padrão: /etc/yt-dlp/plugins)
  JKBOX_POT_PLUGIN_URL      URL do plugin zip (override para testes/mirrors)
  JKBOX_POT_TARBALL_URL     URL do tarball do servidor (override para testes/mirrors)
  JKBOX_POT_SERVER_DIR      Diretório de instalação do servidor PO token (padrão: $JKBOX_BASE_DIR/bgutil-pot-provider)
  JKBOX_POT_SERVICE_NAME    Unit systemd do provedor (padrão: jkbox-pot.service)
  JKBOX_POT_SKIP_NPM        1|true pula npm ci/tsc (usado em testes com build pré-compilado)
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
read_env_var() {
  local key="$1"
  if [ -r "$ENV_FILE" ]; then
    sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1 | tr -d "\"'[:space:]"
  fi
}

if [ -z "${JKBOX_YTDLP_AUTO_UPDATE:-}" ]; then
  JKBOX_YTDLP_AUTO_UPDATE="$(read_env_var JKBOX_YTDLP_AUTO_UPDATE)"
fi
if [ -z "${JKBOX_POT_AUTO_UPDATE:-}" ]; then
  JKBOX_POT_AUTO_UPDATE="$(read_env_var JKBOX_POT_AUTO_UPDATE)"
fi
if [ -z "${JKBOX_BASE_DIR:-}" ]; then
  JKBOX_BASE_DIR="$(read_env_var JKBOX_BASE_DIR)"
fi
if [ -z "${JKBOX_USER:-}" ]; then
  JKBOX_USER="$(read_env_var JKBOX_USER)"
fi

AUTO_UPDATE="$(printf '%s' "${JKBOX_YTDLP_AUTO_UPDATE:-true}" | tr '[:upper:]' '[:lower:]')"
POT_AUTO_UPDATE="$(printf '%s' "${JKBOX_POT_AUTO_UPDATE:-${AUTO_UPDATE}}" | tr '[:upper:]' '[:lower:]')"
BIN="${JKBOX_YTDLP_BIN:-/usr/local/bin/yt-dlp}"
URL="${JKBOX_YTDLP_URL:-https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp}"
TIMEOUT="${JKBOX_YTDLP_TIMEOUT:-60}"
BASE_DIR="${JKBOX_BASE_DIR:-/opt/jkbox}"
POT_REPO="${JKBOX_POT_REPO:-Brainicism/bgutil-ytdlp-pot-provider}"
POT_PLUGIN_DIR="${JKBOX_POT_PLUGIN_DIR:-/etc/yt-dlp/plugins}"
POT_PLUGIN_ZIP="${POT_PLUGIN_DIR}/bgutil-ytdlp-pot-provider.zip"
POT_PLUGIN_URL="${JKBOX_POT_PLUGIN_URL:-https://github.com/${POT_REPO}/releases/latest/download/bgutil-ytdlp-pot-provider.zip}"
POT_SERVER_DIR="${JKBOX_POT_SERVER_DIR:-${BASE_DIR}/bgutil-pot-provider}"
POT_SERVICE_NAME="${JKBOX_POT_SERVICE_NAME:-jkbox-pot.service}"
SYSTEMCTL_BIN="${JKBOX_SYSTEMCTL:-systemctl}"
SERVICE_USER="${JKBOX_USER:-jkbox}"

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

update_ytdlp_bin() {
  local before after tmp
  before="$(current_version)"

  if [ "$DRY_RUN" -eq 1 ]; then
    if [ -n "$before" ]; then
      log "[dry-run] Executaria ${BIN} -U (versão atual ${before})"
    else
      log "[dry-run] Baixaria yt-dlp de ${URL} para ${BIN}"
    fi
    return 0
  fi

  if [ -z "$before" ]; then
    log "yt-dlp ausente em ${BIN}; baixando release oficial..."
    mkdir -p "$(dirname "$BIN")" 2>/dev/null || true
    tmp="${BIN}.download.$$"
    if timeout "$TIMEOUT" curl -fsSL -o "$tmp" "$URL" && chmod 0755 "$tmp" && mv -f "$tmp" "$BIN"; then
      log "yt-dlp instalado: $(current_version)"
    else
      rm -f "$tmp"
      log "AVISO: não foi possível baixar o yt-dlp (sem internet?). Seguindo sem atualizar."
    fi
    return 0
  fi

  if timeout "$TIMEOUT" "$BIN" -U >/dev/null 2>&1; then
    after="$(current_version)"
    if [ "$after" != "$before" ]; then
      log "yt-dlp atualizado: ${before} -> ${after}"
    else
      log "yt-dlp já na versão mais recente (${after})"
    fi
  else
    log "AVISO: falha ao atualizar o yt-dlp (${before} mantido). Sem internet ou binário não oficial."
  fi
}

read_plugin_version() {
  local zip_path="$1"
  if [ ! -f "$zip_path" ] || ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  python3 - "$zip_path" <<'PY' 2>/dev/null || true
import re, sys, zipfile
try:
    with zipfile.ZipFile(sys.argv[1]) as z:
        data = z.read('yt_dlp_plugins/extractor/getpot_bgutil.py').decode('utf-8', 'ignore')
    m = re.search(r"__version__\s*=\s*['\"]([^'\"]+)['\"]", data)
    if m:
        print(m.group(1).strip())
except Exception:
    pass
PY
}

update_pot_provider() {
  case "$POT_AUTO_UPDATE" in
    0|false|no|off)
      log "Atualização do provedor de PO token desativada (JKBOX_POT_AUTO_UPDATE=${POT_AUTO_UPDATE})."
      return 0
      ;;
  esac

  if [ "$DRY_RUN" -eq 1 ]; then
    log "[dry-run] Atualizaria plugin PO token em ${POT_PLUGIN_ZIP} e servidor em ${POT_SERVER_DIR}"
    return 0
  fi

  mkdir -p "$POT_PLUGIN_DIR" 2>/dev/null || {
    log "AVISO: sem permissão para criar ${POT_PLUGIN_DIR}; pulando atualização do PO token."
    return 0
  }

  local tmp_zip="${POT_PLUGIN_ZIP}.download.$$"
  local plugin_updated=0
  if timeout "$TIMEOUT" curl -fsSL -o "$tmp_zip" "$POT_PLUGIN_URL" 2>/dev/null && [ -s "$tmp_zip" ]; then
    chmod 0644 "$tmp_zip" 2>/dev/null || true
    mv -f "$tmp_zip" "$POT_PLUGIN_ZIP"
    plugin_updated=1
  else
    rm -f "$tmp_zip"
    if [ -f "$POT_PLUGIN_ZIP" ]; then
      log "AVISO: sem internet para atualizar plugin PO token; mantendo versão local."
    else
      log "AVISO: não foi possível baixar o plugin PO token (${POT_PLUGIN_URL})."
      return 0
    fi
  fi

  local target_ver installed_ver=""
  target_ver="$(read_plugin_version "$POT_PLUGIN_ZIP")"
  if [ -f "${POT_SERVER_DIR}/VERSION" ]; then
    installed_ver="$(tr -d '[:space:]' < "${POT_SERVER_DIR}/VERSION" 2>/dev/null || true)"
  fi

  if [ -f "${POT_SERVER_DIR}/server/build/main.js" ] && [ -n "$target_ver" ] && [ "$installed_ver" = "$target_ver" ]; then
    log "Provedor PO token (bgutil) já atualizado (${target_ver})."
    return 0
  fi

  local tarball_url="${JKBOX_POT_TARBALL_URL:-}"
  if [ -z "$tarball_url" ]; then
    if [ -n "$target_ver" ]; then
      tarball_url="https://github.com/${POT_REPO}/archive/refs/tags/${target_ver}.tar.gz"
    else
      tarball_url="https://api.github.com/repos/${POT_REPO}/tarball"
    fi
  fi

  local tmp_dir
  tmp_dir="$(mktemp -d 2>/dev/null || true)"
  if [ -z "$tmp_dir" ] || [ ! -d "$tmp_dir" ]; then
    log "AVISO: falha ao criar diretório temporário para provedor PO token."
    return 0
  fi

  local tar_file="${tmp_dir}/bgutil.tar.gz"
  local extract_dir="${tmp_dir}/src"
  mkdir -p "$extract_dir"

  if ! timeout "$TIMEOUT" curl -fsSL -o "$tar_file" "$tarball_url" 2>/dev/null || ! tar -xzf "$tar_file" -C "$extract_dir" --strip-components=1 2>/dev/null; then
    rm -rf "$tmp_dir"
    log "AVISO: falha ao baixar/extrair servidor PO token (${tarball_url}); mantendo instalação atual."
    return 0
  fi

  if [ ! -d "${extract_dir}/server" ]; then
    rm -rf "$tmp_dir"
    log "AVISO: pacote do provedor PO token não contém diretório server/."
    return 0
  fi

  local skip_npm="${JKBOX_POT_SKIP_NPM:-0}"
  if [ "$skip_npm" != "1" ] && [ "$skip_npm" != "true" ] && [ ! -f "${extract_dir}/server/build/main.js" ]; then
    if ! command -v npm >/dev/null 2>&1; then
      rm -rf "$tmp_dir"
      log "AVISO: npm ausente; não foi possível compilar o servidor PO token."
      return 0
    fi
    log "Compilando servidor PO token (bgutil ${target_ver:-latest})..."
    if ! (
      cd "${extract_dir}/server" &&
      timeout 180 npm ci --ignore-scripts --no-audit --no-fund >/dev/null 2>&1 &&
      timeout 120 npx tsc >/dev/null 2>&1
    ); then
      rm -rf "$tmp_dir"
      log "AVISO: falha ao compilar servidor PO token; mantendo instalação atual."
      return 0
    fi
  fi

  if [ ! -f "${extract_dir}/server/build/main.js" ]; then
    rm -rf "$tmp_dir"
    log "AVISO: server/build/main.js não gerado para o provedor PO token."
    return 0
  fi

  printf '%s\n' "${target_ver:-installed}" > "${extract_dir}/VERSION"
  chmod -R a+rX "$extract_dir" 2>/dev/null || true

  mkdir -p "$(dirname "$POT_SERVER_DIR")" 2>/dev/null || true
  local stage_dir="${POT_SERVER_DIR}.next.$$"
  local prev_dir="${POT_SERVER_DIR}.prev.$$"
  rm -rf "$stage_dir" "$prev_dir"
  mv "$extract_dir" "$stage_dir"
  rm -rf "$tmp_dir"

  if [ "$(id -u)" -eq 0 ] && id -u "$SERVICE_USER" >/dev/null 2>&1; then
    chown -R "${SERVICE_USER}:${SERVICE_USER}" "$stage_dir" 2>/dev/null || true
  fi

  if [ -d "$POT_SERVER_DIR" ]; then
    mv "$POT_SERVER_DIR" "$prev_dir" 2>/dev/null || rm -rf "$POT_SERVER_DIR"
  fi
  if mv "$stage_dir" "$POT_SERVER_DIR"; then
    rm -rf "$prev_dir"
    log "Provedor PO token (bgutil ${target_ver:-installed}) instalado em ${POT_SERVER_DIR}."
    if [ "$plugin_updated" -eq 1 ] && command -v "$SYSTEMCTL_BIN" >/dev/null 2>&1; then
      "$SYSTEMCTL_BIN" restart "$POT_SERVICE_NAME" >/dev/null 2>&1 || true
    fi
  else
    [ -d "$prev_dir" ] && mv "$prev_dir" "$POT_SERVER_DIR" 2>/dev/null || true
    rm -rf "$stage_dir"
    log "AVISO: falha ao ativar diretório do provedor PO token."
  fi
}

update_ytdlp_bin
update_pot_provider
exit 0

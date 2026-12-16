# jkbox-studio

Jukebox musical moderna, open-source e leve, projetada para festas e uso contínuo tanto via **Docker** quanto em **OS Minimalista Kiosk** (notebooks e mini-PCs antigos com boot direto na TV, controle físico e atualização OTA).

> 📖 **Guia Visual:** Veja o manual ilustrado com screenshots anotados das telas Kiosk (`/`) e Controle Remoto (`/remote`) em **[docs/guide/README.md](docs/guide/README.md)**.

---

## Funcionalidades

### Tela Principal / Kiosk (`/`)
- **Player HTML5 em tempo real:** reprodução direta no navegador com suporte a HTTP `Range`, capa do álbum, barra de progresso e QR Code dinâmico de acesso (`/remote`).
- **Videoclipe sincronizado (`VIDEO_MODE`):** modo `cache` (baixa MP4 local sem anúncios até `720p`), `embed` (iframe YouTube) ou `off` (apenas áudio e capa).
- **Letra sincronizada (LRC / Karaokê):** busca e pré-carregamento em segundo plano via LRCLIB, exibição sincronizada na tela e ajuste fino de offset (`lyrics_offset`) pelo Host.
- **Reações ao vivo:** emojis enviados pelos celulares aparecem animados em tela cheia sobre o player.
- **Modo Standby real:** apaga/liga a saída de vídeo via DPMS/CEC (`os/jkbox-display.sh`) e acorda automaticamente com interação local, comando do Host ou novo pedido na fila.
- **Controle por Gestos via Webcam (MediaPipe offline):** detecção local de gestos sem depender de internet externa, com modo standby de baixo FPS e filtro de proximidade (ver [os/README.md](os/README.md#5-controle-touchless-por-gestos-via-webcam-mediapipe-offline)).
- **Teclado USB e Botões Físicos (`evdev`):** suporte nativo a teclado, encoders arcade Zero Delay e placas RP2040/HID via daemon `jkbox-buttons`.

### Controle Remoto Mobile (`/remote`)
- **Menu hambúrguer unificado (Convidado e Host):** acesso centralizado para editar perfil/nome, alternar modo Host via PIN, abrir configurações e gerenciar a sessão sem precisar instalar app ou criar conta.
- **Meus pedidos:** seção recolhível que mostra os pedidos ativos do convidado com estimativa de tempo de espera (ETA) e opção de cancelar/escolher outra versão quando houver falha.
- **Fila justa com votação:** músicas com mais votos sobem; em empate, a fila alterna entre quem pediu (a 1ª música de cada pessoa antes da 2ª de qualquer um). Pedir uma música já na fila conta como voto.
- **Limpar fila com Desfazer:** o Host pode limpar a fila e restaurá-la imediatamente via toast com ação **Desfazer** (`POST /api/queue/restore`).
- **PWA instalável:** `manifest.webmanifest` e Service Worker para adicionar à tela inicial do celular como aplicativo.

### Áudio, Spotify & Rádio Alexa
- **Busca unificada:** pesquisa simultânea no **YouTube**, **Spotify** e **Acervo Local**, além de resolução direta de links de faixas, álbuns e playlists.
- **Spotify Connect & Modo Acompanhar (`Spotify Follow`):** envie a reprodução para dispositivos Spotify Connect ou acompanhe o que está tocando no Spotify diretamente na TV com capa e letra.
- **Proteção contra Rate Limit (`429`) no Spotify:** requisições com *single-flight*, cache com TTL, *token bucket* no cliente, checagem leve por `snapshot_id` antes de paginar playlists e respeito persistido a janelas `Retry-After` (até 24 h).
- **Rádio Alexa (opcional):** skill própria + stream MP3 contínuo em porta isolada (`ALEXA_PORT`) para tocar a Jukebox ao vivo nas caixas Echo. Guia completo em [docs/alexa/README.md](docs/alexa/README.md).
- **Modo Rádio Local:** silencia a TV e aplica atraso ajustável de vídeo e letra no Kiosk para sincronizar perfeitamente com o buffer das caixas Echo.

### Curadoria, Acervo & Operação
- **Auto-DJ, Mistura IA & Descoberta:** preenchimento automático quando a fila esvazia (por vibe, categoria, playlist ou aleatório), *Smart Shuffle* (Mistura IA) e sugestões de faixas similares (`/api/discovery/*`).
- **Gestão de Acervo, Playlists e Downloads:** importação de playlists/álbuns (até `PLAYLIST_IMPORT_MAX_TRACKS`), priorização de downloads, escolha de outra versão ou remoção definitiva de faixas, edição de metadados, revisão de capas e autocategorização.
- **YouTube anti-bloqueio (`yt-dlp`):** atualização automática do `yt-dlp`, suporte a provedor local de PO token (`bgutil`), espaçamento entre requisições, envio de `cookies.txt` pelo painel do Host e **Login do YouTube na TV ou Remoto** (espelhado via CDP).
- **Atualização OTA atômica (Kiosk OS):** verificação e aplicação de releases via GitHub com validação `SHA256SUMS` e rollback automático se `/api/health` falhar.

---

## Como Executar

### 1. Docker Compose (qualquer máquina Linux/macOS/Windows)

```bash
cp .env.example .env
# Edite PUBLIC_URL com o IP da máquina na rede (ex.: http://192.168.0.10:3000)
docker compose up --build -d
```

1. Abra `http://<ip-da-maquina>:3000/` na tela principal (TV/monitor) e toque para liberar o áudio no navegador.
2. Os convidados escaneiam o **QR Code** (ou abrem `/remote`) para buscar músicas e votar na fila.
3. Os downloads ficam em `./data/music` e o banco SQLite em `./data/jkbox.db`.

> Funciona imediatamente com **YouTube + Acervo Local** sem nenhuma chave externa. Para habilitar catálogo e sincronização no Spotify, preencha `SPOTIFY_CLIENT_ID` e `SPOTIFY_CLIENT_SECRET` no `.env`.

### 2. OS Minimalista Kiosk (notebooks e mini-PCs dedicados)

Em máquinas dedicadas com **Debian Minimal** (`bookworm` 12 ou `trixie` 13), o instalador idempotente `os/install-kiosk.sh` configura Xorg + Openbox + Chromium em Kiosk na porta `80`, mDNS (`http://jkbox.local`), hotspot fallback (`jkbox-setup`), PipeWire, automount de pendrives USB, daemon de botões físicos e auto-updater atômico:

```bash
sudo ./os/install-kiosk.sh
```

Veja o guia completo de instalação, calibração de botões, gestos e serviços `systemd` em **[os/README.md](os/README.md)**.

---

## Arquitetura

```text
 Celulares (/remote, PWA) ──┐  REST + WebSocket (/ws)  ┌────────────── jkbox-studio ──────────────┐
                            ├─────────────────────────►│ Node.js ≥ 22.13 (Express + ws + sqlite)  │
 Tela Kiosk (/) <audio/vid> ┘◄─ /api/tracks/:id/stream │  ├─ yt-dlp + ffmpeg + PO token provider   │
                                                       │  ├─ Spotify Web API (Connect / Follow)   │
 Botões / Teclado (evdev) ───► jkbox-buttons ─────────►│  ├─ MediaPipe (gestos offline)           │
                                                       │  └─ /data (music/, covers/, jkbox.db)    │
 Echo / Alexa (HTTPS Túnel) ◄──────────────────────────┤ RadioService (ALEXA_PORT: /radio, /alexa)│
                                                       └──────────────────────────────────────────┘
```

- **Backend (`server/`):** Express + `ws` + `node:sqlite` nativo, serviços modulares de fila justa, downloads (`yt-dlp` + `ffmpeg`), letras (LRCLIB), capas, playlists, descoberta, Spotify, rádio Alexa, mDNS, atualização OTA e controle de energia/browser do Kiosk.
- **Frontend (`web/`):** React + Vite + Tailwind CSS em tema dark-only (`docs/adr/0001-dark-only-theme.md`), servindo as páginas `/` (Kiosk), `/remote` (Mobile/Host PWA) e assets offline do MediaPipe.
- **Kiosk OS (`os/`):** scripts de provisionamento Debian, units `systemd`, regras `udev` para USB, daemon `evdev` (`jkbox-buttons`) e updater atômico (`jkbox-update.sh`).
- **Docker (`docker/`):** `Dockerfile` multi-stage (`node:24-alpine` + `ffmpeg` + `python3` + `yt-dlp`) e `entrypoint.sh`.

### Estrutura do Repositório

```text
server/   API REST, WebSocket, SQLite, serviços de mídia, Spotify, Alexa e sistema
web/      Interface React (Kiosk "/" e Remote "/remote") + PWA + MediaPipe local
os/       Instalador Debian Kiosk, daemon evdev, units systemd e auto-updater OTA
docker/   Entrypoint e empacotamento containerizado
docs/     ADRs, guia da Rádio Alexa e especificações de UX
```

---

## Variáveis de Ambiente

Valores conferidos diretamente em [`server/src/config.ts`](server/src/config.ts):

| Variável | Padrão | Descrição |
| --- | --- | --- |
| `PORT` | `3000` | Porta HTTP principal do servidor (no Kiosk OS costuma ser `80`). |
| `LEGACY_REDIRECT_PORT` | _(desativado)_ | Porta secundária opcional que redireciona para a principal (ex.: `3000` quando `PORT=80`). |
| `KIOSK_PREFER_PORT_80` | `false` | Prioriza porta `80` na detecção de URL do Kiosk. |
| `PUBLIC_URL` | _(vazio)_ | URL pública para QR Code e callback do Spotify. Se vazia, usa a URL atual / IP LAN detectado. |
| `MDNS_HOSTNAME` | `jkbox` | Nome mDNS anunciado na rede local (`http://jkbox.local`). |
| `MDNS_ENABLED` | `true` | Ativa/desativa anúncio mDNS (`false` desliga). |
| `DATA_DIR` | `./data` (`/data` no Docker) | Diretório raiz de dados persistentes. |
| `MUSIC_DIR` | `${DATA_DIR}/music` | Diretório do acervo e downloads de áudio/vídeo. |
| `COVERS_DIR` | `${DATA_DIR}/covers` | Cache local de capas de álbum. |
| `DB_PATH` | `${DATA_DIR}/jkbox.db` | Caminho do banco SQLite. |
| `AUDIO_FORMAT` | `m4a` | Formato de áudio padronizado: `m4a`, `mp3` ou `opus`. |
| `VIDEO_MODE` | `cache` | Clipe no Kiosk: `cache` (MP4 local), `embed` (iframe YouTube) ou `off`. |
| `VIDEO_MAX_HEIGHT` | `720` | Altura máxima em pixels dos clipes baixados em cache. |
| `DOWNLOAD_CONCURRENCY` | `2` | Quantidade máxima de downloads simultâneos. |
| `PLAYLIST_IMPORT_MAX_TRACKS` | `500` | Limite de faixas por importação de playlist/álbum (máx. `2000`). |
| `COVER_BACKFILL` | `true` | Revisão/cache de capas em segundo plano ao iniciar (`false` desativa). |
| `LYRICS_PREFETCH` | `true` | Pré-carregamento automático de letras LRC (`false` desativa). |
| `LYRICS_PREFETCH_CONCURRENCY` | `2` | Buscas simultâneas de letras no LRCLIB (máx. `8`). |
| `LYRICS_PREFETCH_INTERVAL_MS` | `250` | Intervalo mínimo (ms) entre buscas de letras em segundo plano. |
| `HOST_PIN` | _(vazio)_ | PIN do Controlador Principal (Host). Se definido, nunca é sobrescrito. |
| `HOST_PIN_AUTO` | `true` | Gera e persiste um PIN de 4 dígitos automaticamente quando `HOST_PIN` está vazio. |
| `YTDLP_PATH` | `yt-dlp` | Binário do `yt-dlp`. |
| `YTDLP_AUTO_UPDATE` | `true` | Atualiza o `yt-dlp` ao iniciar o container Docker (no OS nativo use `JKBOX_YTDLP_AUTO_UPDATE`). |
| `YTDLP_COOKIES_FILE` | `${DATA_DIR}/youtube-cookies.txt` | Arquivo `cookies.txt` (Netscape) enviado pelo Host para o `yt-dlp`. |
| `YTDLP_KIOSK_PROFILE_DIR` | `~/.config/chromium/Default` | Perfil Chromium do Kiosk usado para sessão YouTube (`--cookies-from-browser`). |
| `YTDLP_POT_PROVIDER_URL` | `http://127.0.0.1:4416` | URL do provedor local de PO token (`bgutil`). |
| `YTDLP_SLEEP_REQUESTS_SEC` | `0.75` | Atraso mínimo (s) entre sub-requisições HTTP do `yt-dlp`. |
| `DOWNLOAD_MIN_INTERVAL_MS` | `1500` | Espaçamento mínimo (ms) entre inícios de downloads consecutivos do YouTube. |
| `YTDLP_EXTRA_ARGS` | _(vazio)_ | Argumentos extras repassados ao `yt-dlp`. |
| `JKBOX_YOUTUBE_LOGIN_CDP_PORT` | `9223` | Porta CDP local usada para espelhar login do YouTube no `/remote`. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | _(vazio)_ | Credenciais do app no Spotify Developer Dashboard (opcional). |
| `SPOTIFY_REDIRECT_URI` | `${PUBLIC_URL}/api/spotify/callback` | Redirect URI cadastrada no Spotify (fallback `http://127.0.0.1:${PORT}/api/spotify/callback`). |
| `SPOTIFY_PLAYLIST_NAME` | `jkbox-studio` | Nome da playlist compartilhada criada/vinculada no Spotify. |
| `SPOTIFY_IMPORT_INTERVAL` | `900` | Intervalo (segundos) entre importações automáticas da playlist (`0` desativa). |
| `ALEXA_SKILL_ID` / `ALEXA_PUBLIC_URL` / `RADIO_TOKEN` | _(vazio)_ | Habilita a Rádio Alexa quando todas estão preenchidas (`RADIO_TOKEN` ≥ 24 chars e URL `https://`). |
| `ALEXA_PORT` | `3010` | Porta dedicada que expõe apenas `/radio/live.mp3` e `/alexa`. |
| `RADIO_BITRATE_KBPS` | `128` | Bitrate do stream MP3 da rádio (`64` a `320`). |
| `ALEXA_VERIFY_SIGNATURE` | `true` | Verifica assinatura das requisições Alexa (`false` apenas para depuração local). |

---

## Configurando o Spotify (opcional)

1. Acesse o [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) e crie um app (Web API).
2. Em **Redirect URIs**, cadastre exatamente a URL de callback:
   - com `PUBLIC_URL` definido: `http://192.168.0.10:3000/api/spotify/callback` (ou sem `:3000` na porta `80`);
   - acesso local: `http://127.0.0.1:3000/api/spotify/callback` (o Spotify não aceita `localhost`).
3. Preencha `SPOTIFY_CLIENT_ID` e `SPOTIFY_CLIENT_SECRET` no `.env` e reinicie o serviço/container.
4. No Host (`⚙︎ Host` na TV ou menu hambúrguer do `/remote`), clique em **Conectar Spotify** e autorize.

> Apps em _Development Mode_ no Spotify exigem que o usuário esteja listado em **User Management** no dashboard, e a leitura de playlists requer que o usuário seja dono ou colaborador.

---

## API Principal e WebSocket

### Sistema, Kiosk & Host

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/health` | Healthcheck do servidor e versão atual. |
| `GET` | `/api/config` | Configuração pública (`PUBLIC_URL`, status Spotify/Alexa, limites, mDNS). |
| `POST` | `/api/host/verify` | Valida o PIN do Host. |
| `GET` · `PATCH` | `/api/host/pin` | Consulta estado do PIN ou atualiza/desativa (Host). |
| `PATCH` | `/api/host/settings` · `/api/guest-limits` | Configurações do Host e limites de pedidos por convidado. |
| `POST` | `/api/kiosk/control` · `/api/kiosk/standby` | Comandos de player/navegação do Kiosk e controle de standby (Host). |
| `GET` | `/api/kiosk/power` | Estado de energia da tela (DPMS/CEC). |
| `PATCH` | `/api/kiosk/settings` | Configurações visuais do Kiosk (vídeo, letra, gestos, Modo Rádio Local). |
| `GET` · `POST` | `/api/system/update` · `/api/system/update/apply` | Verifica e aplica atualização OTA no Kiosk OS (Host). |
| `GET` · `POST` | `/api/system/media` · `/api/system/media/check` | Diagnóstico de `yt-dlp`, cookies e teste do YouTube (Host). |
| `PUT` · `DELETE` | `/api/system/youtube-cookies` | Envia ou remove `youtube-cookies.txt` (Host). |
| `POST` · `DELETE` | `/api/system/youtube-tv-login/*` | Fluxo de login YouTube na TV/remoto (`start`, `cancel`, `finish`, `DELETE`). |

### Fila, Player, Busca & Mídia

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/state` | Estado completo atual (tocando agora, fila ordenada, modos ativos). |
| `GET` | `/api/search?q=&source=all\|youtube\|spotify\|local` | Busca unificada e resolução de links. |
| `POST` | `/api/queue` | Adiciona faixa à fila (`{ result, clientId, name }`). |
| `POST` | `/api/queue/:id/vote` | Alterna voto em item da fila. |
| `PUT` | `/api/queue/reorder` · `POST` `/api/queue/:id/play-next` | Reordena fila ou move item para tocar em seguida (Host). |
| `DELETE` | `/api/queue/:id` · `/api/queue` · `/api/queue/failed` | Remove item, limpa fila inteira ou remove falhas (Host / autor). |
| `POST` | `/api/queue/restore` | Restaura a última fila limpa (**Desfazer**, Host). |
| `POST` | `/api/player/skip` · `/api/player/ended` | Pula faixa atual (Host) ou sinaliza fim da reprodução (Kiosk). |
| `GET` | `/api/tracks/:id/stream` · `/api/tracks/:id/video` | Streaming de áudio e vídeo com suporte a `Range`. |
| `GET` · `PATCH` · `DELETE` | `/api/tracks/:id/lyrics` · `/lyrics/offset` | Busca letra LRC, ajusta offset ou remove letra em cache. |

### Acervo, Playlists, Downloads & Descoberta

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/library` · `POST` `/api/library/rescan` | Lista acervo local e reescaneia `/data/music`. |
| `GET` | `/api/catalog/categories` · `albums` · `artists` | Navegação por categorias, álbuns e artistas. |
| `GET` · `POST` · `PATCH` · `DELETE` | `/api/playlists` · `/api/playlists/:id` | CRUD de playlists locais, importação (`/import`) e enfileiramento (`/enqueue`). |
| `GET` · `POST` · `PATCH` | `/api/downloads` · `/retry-failed` · `/:trackId/priority` | Status, retentativa e priorização da fila de downloads. |
| `PATCH` · `DELETE` | `/api/tracks/:id/links` · `/metadata` · `/batch-delete` | Trocar versão/fonte, editar metadados ou excluir faixas em lote (Host). |
| `POST` | `/api/config/autodj` · `PUT` `/api/smart-shuffle` | Configura Auto-DJ e Mistura IA (Host). |
| `POST` | `/api/discovery/suggest` · `/api/discovery/populate` | Sugere ou popula faixas similares (Host). |

### Spotify, Rádio Alexa & WebSocket

| Método | Rota | Descrição |
| --- | --- | --- |
| `GET` | `/api/spotify/status` · `/auth` · `/callback` | Status e fluxo OAuth do Spotify. |
| `POST` | `/api/spotify/playlist` · `/sync` · `/import` · `/disconnect` | Vínculo, sincronização, importação e desconexão (Host). |
| `GET` · `POST` | `/api/spotify/devices` · `/device` · `/follow` | Seleção de dispositivo Spotify Connect e Modo Acompanhar (Host). |
| `POST` | `/api/spotify/player/pause` · `/resume` · `/volume` | Controle remoto de reprodução no Spotify Connect (Host). |
| `GET` · `POST` | `/radio/live.mp3` · `/alexa` *(na `ALEXA_PORT`)* | Stream MP3 contínuo (tokenizado) e endpoint da skill Alexa. |
| `WS` | `/ws` | Eventos em tempo real (`state`, `progress`, `download`, `standby`, `spotify_follow`, `reaction`, `lyrics_offset`, `kiosk_control`, `youtube_login`, etc.). |

### Metadados do Acervo Local

Ao importar arquivos de `MUSIC_DIR`, o servidor lê as tags via `ffprobe` (título, artista, álbum, gênero, ano, nº da faixa e duração). Sem tags, infere a partir da estrutura de pastas (`<Categoria>/<Artista>/<Álbum>/01 - Música.mp3`) e, por último, do nome do arquivo (`Artista - Título`).

---

## Desenvolvimento

Requisitos: **Node.js ≥ 22.13** (usa `node:sqlite` nativo), `yt-dlp` e `ffmpeg` no `PATH`.

```bash
npm install
npm run dev        # backend em :3000 (tsx watch) + Vite em :5173 com proxy para /api e /ws
npm run typecheck  # verificação TypeScript em server + web
npm test           # suíte Vitest (unitários e integração)
npm run build      # compila web/dist + server/dist
npm start          # inicia servidor de produção em :3000
```

---

## Segurança e Limitações Conhecidas

- Pensado para rede local/festa: convidados não fazem login (usam um `clientId` aleatório salvo no navegador). Use `HOST_PIN` para proteger ações administrativas.
- A porta da Rádio Alexa (`ALEXA_PORT`) expõe exclusivamente `/radio/live.mp3` e `/alexa` — nunca exponha a porta principal da Jukebox na internet pública.
- Faça download apenas de conteúdo que você tem direito de reproduzir.
- Se o YouTube exigir autenticação ("Sign in to confirm you're not a bot"), mantenha o `yt-dlp` atualizado e configure o login do YouTube (TV/remoto) ou envie um `cookies.txt` de conta secundária em **Config → Acervo & Rede → YouTube**.

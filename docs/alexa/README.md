# Rádio Alexa — JKBox nas caixas Echo (MVP, #157)

A JKBox retransmite a **saída local** (o que toca no Kiosk) como uma **rádio MP3 ao vivo**. Uma skill própria manda as Echo tocarem esse stream:

> *"Alexa, abrir rádio da jukebox"* · *"Alexa, pausar"* · *"Alexa, próxima"* · *"Alexa, pergunte à rádio da jukebox o que está tocando"*

Mesmo modelo do projeto AlexaAudio (stream MP3 + `AudioPlayer.Play` + Tailscale Funnel). Aqui a fonte é a própria Jukebox, então não depende do PC ligado.

## Como funciona

```
Kiosk (relógio da fila) ──progress/ended──▶ Jukebox ──▶ RadioService
                                                         ├─ decoder ffmpeg (faixa atual, -re -ss posição)
                                                         ├─ ou silêncio (ocioso / pausado / saída Spotify)
                                                         └─▶ encoder ffmpeg persistente ─▶ MP3 contínuo
Echo ◀── HTTPS (túnel) ── ALEXA_PORT: GET /radio/live.mp3?token=…  ·  POST /alexa (skill)
```

- **Uma conexão contínua:** troca de faixa, skip, pausa e Auto-DJ aparecem na Echo em poucos segundos (buffer da Echo), sem reconectar.
- **Porta isolada:** `ALEXA_PORT` expõe **apenas** a rádio e a skill. A API da Jukebox (fila, PIN do Host, etc.) nunca passa pelo túnel.
- **Baixo consumo:** o FFmpeg só roda enquanto há uma Echo ouvindo. Ele para 30 s depois que a última desconecta.

## 1. Criar a skill (Alexa Developer Console)

1. [developer.amazon.com/alexa/console/ask](https://developer.amazon.com/alexa/console/ask) → **Create Skill**
   - Nome: `Rádio da JKBox` · Idioma: **Portuguese (BR)** · Modelo: **Custom** · Hosting: **Provision your own**.
2. **Interaction Model → JSON Editor**: cole [`interaction-model.pt-BR.json`](interaction-model.pt-BR.json) e clique em **Save** e depois em **Build**.
3. **Interfaces**: ative **Audio Player** → Save → Build.
4. Copie o **Skill ID** (`amzn1.ask.skill.…`) → `ALEXA_SKILL_ID`.

> O nome de invocação de uma palavra só (ex.: "jukebox") costuma ser recusado pela Amazon. Por isso o padrão é "rádio da jukebox".

## 2. Variáveis de ambiente

```bash
ALEXA_SKILL_ID=amzn1.ask.skill.xxxxxxxx-...
ALEXA_PUBLIC_URL=https://<maquina>.<tailnet>.ts.net   # URL do túnel (passo 3)
RADIO_TOKEN=$(openssl rand -hex 24)                    # segredo do stream (mín. 24 caracteres)
ALEXA_PORT=3010
```

Se faltar alguma, a URL não for `https://` ou o token for curto, **a rádio não sobe** e o log mostra o motivo (`Rádio Alexa DESATIVADA — …`). O resto da Jukebox segue normal.

No Docker, descomente a porta no `docker-compose.yml`. Ela fica ligada só em `127.0.0.1`, porque quem publica é o túnel.

## 3. Túnel HTTPS (Tailscale Funnel, igual ao AlexaAudio)

A Alexa exige HTTPS com certificado válido. Na máquina da Jukebox:

```bash
tailscale funnel --bg --https=443 http://127.0.0.1:3010
tailscale funnel status   # mostra https://<maquina>.<tailnet>.ts.net
```

Publique **somente** a `ALEXA_PORT` (nunca a porta 3000). Cloudflare Tunnel também serve, desde que aponte só para essa porta.

## 4. Endpoint da skill

Console → **Endpoint → HTTPS**:
- Default Region: `https://<maquina>.<tailnet>.ts.net/alexa`
- Certificado: **"My development endpoint has a certificate from a trusted certificate authority"**.

Salve e faça **Build**. Em **Test**, habilite *Development* e diga "abrir rádio da jukebox". A skill em modo de desenvolvimento já funciona nas Echo da mesma conta Amazon.

## 5. Testar sem Alexa

```bash
# deve tocar o que está na TV (atraso de alguns segundos)
vlc "https://<maquina>.<tailnet>.ts.net/radio/live.mp3?token=$RADIO_TOKEN"
curl -sI "https://…/radio/live.mp3"                    # 401 sem token
curl -s  "https://…/api/state"                         # 404: a API não é exposta nesta porta
```

## Segurança

- Todas as requisições em `/alexa` passam por estas verificações: URL da cadeia (`s3.amazonaws.com/echo.api/`), cadeia de certificados até uma CA confiável, SAN `echo-api.amazon.com`, `Signature-256` sobre o corpo, timestamp de até 150 s e `applicationId` igual a `ALEXA_SKILL_ID`.
- O stream exige `RADIO_TOKEN`, comparado em tempo constante. Para trocar o token, edite a variável e reinicie. A skill passa a usar o novo automaticamente.
- `ALEXA_VERIFY_SIGNATURE=false` existe só para depuração local, nunca com o túnel ativo.

## Limitações do MVP

| Situação | Comportamento |
| --- | --- |
| Saída **Spotify Connect / Acompanhar Spotify** | A rádio fica em silêncio (não há arquivo local). |
| Faixa ainda baixando | Silêncio até a faixa ficar pronta. |
| Kiosk desligado | Sem relógio da fila: a rádio fica em silêncio. |
| Atraso | Alguns segundos em relação à TV (buffer da Echo). Abaixe o volume da TV se quiser ouvir só nas Echo. |
| "Alexa, pausar" | Para a Echo, não a Jukebox (é uma rádio). "Alexa, próxima" pula a faixa na Jukebox. |
| Várias Echo | Cada Echo abre sua conexão. Tocar em grupo multi-room depende do suporte da Amazon a skills de áudio. |

## Próximos passos

- #158 — conexão segura por login + Account Linking da skill.
- #159 — fase 2 multimodal (vídeo e letra no Echo Show).
- #160 — comparação com as opções A (faixa a faixa) e C (via PC).

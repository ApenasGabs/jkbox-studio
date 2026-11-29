# Auditoria de UX/UI + plano de validação — jkbox-studio

Data: 2026-11-29 · Alvo: host `192.168.31.58` (`jkbox.local`) · Saída de áudio ativa: Spotify Connect "Home Theater 2"
Escopo testado ao vivo: `/remote` (convidado e host, 375x812), busca (API + UI), adicionar, pular, Spotify Connect, catálogo.
**Não** testado ainda: kiosk `/` interativo, tablet/desktop do `/remote`, modo de saída local, gestos, PWA, OTA, USB.

---

## Resumo

Para uma jukebox, o fluxo principal (achar → escolher → ouvir **a música certa**) hoje tem 3 quebras sérias:

1. **Nenhum download novo funciona**: o YouTube bloqueia o `yt-dlp` ("Sign in to confirm you're not a bot"). Colar link do YouTube também falha.
2. **O casamento YouTube → Spotify toca a música errada**: pega o 1º resultado do Spotify sem validar artista, título nem duração.
3. **A busca mostra 20 itens "crus"** (10 do YouTube + 10 do Spotify, um bloco depois do outro), com duplicatas, vídeos de letra/fã e músicas que nem batem com a busca, sem dizer ao convidado se aquilo vai tocar.

---

## Crítico

### C1. Download do YouTube bloqueado (bot check)
- **Evidência**: adicionei "Evidências" (Spotify). A fila mostra `status=error`: `ERROR: [youtube] ePjtnSPFWK8: Sign in to confirm you're not a bot`. Colar `youtube.com/watch?v=…` na busca devolve o mesmo erro, em texto cru e em inglês, na tela do convidado.
- **Impacto**: com saída local (TV/kiosk), nenhuma música nova toca. Com Spotify Connect ela toca, mas sem vídeo nem cache offline. A busca do YouTube ainda funciona porque usa `--flat-playlist`, então o problema fica mascarado.
- **Onde**: `server/src/services/ytdlp.ts:189` (`getVideo`) e `runDownload`.
- **Correção**: suporte a cookies (`YTDLP_EXTRA_ARGS=--cookies /data/cookies.txt` já existe; falta documentar e oferecer upload no painel do host) e/ou PO token/cliente alternativo. Além disso: detectar esse erro e mostrar ao host "YouTube bloqueou downloads: configure cookies", nunca o stderr do yt-dlp para o convidado.

### C2. YouTube → Spotify toca a faixa errada
- **Evidência ao vivo**: a faixa tocando "Hadouken! - M.A.D. [Official Music Video]" está gravada com `spotify:track:0ZM4bI6LyFlzcJN6poXGr5`, que é **"Fire In the Booth – Nines"**. Na simulação com a busca real:
  - `bbno$ - imma` → "boom"; `bbno$ - moves` → "come to brazil"
  - type beats → músicas aleatórias de outros artistas
  - `Hadouken - M.A.D. HQ` → "Hadouken – Rick Prado"
- **Causa**: `resolveSpotifyUri` (`server/src/services/jukebox.ts:464`) usa `search(title + artist, 1)[0]` sem conferência. O fallback com título limpo (sem `[Official Music Video]`) só roda quando a 1ª busca vem vazia, e o Spotify quase nunca vem vazio (até "asdkjhqwe" retorna 9 itens). O mesmo padrão existe em `syncToSpotify`/`syncBatchToSpotify` (`jukebox.ts:1378`, `:1395`), o que **polui a playlist compartilhada** com faixas erradas.
- **Correção**: limpar o título antes (`stripTitleBrackets`, tirar "Artista - " do começo, "prod.", "ft."), usar `track:"…" artist:"…"`, pegar o top-5 e aceitar só com `artistsMatch` (já existe em `lib/artistMatch.ts`) + similaridade de título + duração ±10s. Sem candidato aceito, retornar `null`. Corrigir também o `spotifyUri` já gravado errado (backfill).

### C3. O convidado não sabe se a música que escolheu vai tocar
- **Evidência**: adicionei um type beat só do YouTube com a saída em Spotify Connect. O servidor não achou equivalente no Spotify e **pulou em silêncio**: o convidado viu "Adicionada!", e no histórico a faixa aparece como tocada.
- **Correção**: com saída Spotify, resolver a correspondência **na busca/ao adicionar** e mostrar no card: "Toca no Spotify ✓" / "Indisponível no Spotify". Bloquear ou avisar antes de enfileirar. O aviso de pulo precisa chegar a quem pediu, e item pulado não deve contar como "já tocou".

## Médio

### M1. Resultados não unificados (a dor "acho no YouTube e não no Spotify")
- Os resultados são concatenados por fonte (`jukebox.ts:983-1001`): acervo → 10 YouTube → 10 Spotify. Não há agrupamento por música, então "Evidências" aparece cerca de 12 vezes. O YouTube vem sempre primeiro (com vídeos de letra, fãs, "ao vivo" de 7min) e a versão canônica do Spotify fica no item 11.
- O Spotify devolve itens que não batem com a busca ("Boate Azul", "Pense em mim" ao buscar "evidencias"; "Beat Her Back Up" ao buscar type beat) e duplicatas ("INEFÁVEL" 2x).
- **Proposta**: um card por **música** (chave: artista + título normalizados), com os badges das fontes disponíveis (Acervo / Spotify / YouTube) e uma única ação "+ Fila". O servidor escolhe a melhor fonte conforme a saída ativa. Ranking: acervo > match exato > oficial; esconder ou rebaixar "letra", "cover", "karaokê" e "1 hora". O filtro por fonte continua disponível como avançado.

### M2. Artista vazio intermitente nos resultados do YouTube
- **Evidência**: na mesma busca "evidencias", a requisição da UI veio com `artist:""` em todos os itens do YouTube (aparecem como "—"); na repetição veio preenchido. Vem do `--flat-playlist` do yt-dlp. O artista vazio piora o C2, porque a busca no Spotify fica só com o título.
- **Correção**: extrair o artista do título ("Artista - Música") quando `channel` vier vazio, e tratar canais como "Lyrical Lemonade", "KondZilla" e "*VEVO" como não-artista.

### M3. Metadados sujos no acervo e classificação
- No acervo aparecem títulos duplicados ("bbno$ - bbno$ - nursery (prod. lentra) [Official Music Video]") e o artista é o canal ("Lyrical Lemonade - Juice WRLD - Lucid Dreams").
- Na classificação, "Rap & Trap" tem 140 de 175 faixas, incluindo Afterclapp (eletrônica / brazilian bass) e Barbatuques. Cerca de 14 faixas estão sem categoria.
- **Correção**: normalizar título/artista ao ingerir faixas do YouTube (mesma regra do M2), reclassificar e revisar a heurística do classificador para artistas de eletrônica.

### M4. "Pular" escondido para o host
- Pular fica em `⚙︎ Config → Player & TV`, dentro de um modal longo. No card "tocando agora" só existe "+ PL".
- O mesmo painel tem dois play/pause: "Pausar Spotify" e "Play / Pause na TV".
- **Correção**: para o host, botões ⏯ e ⏭ direto no card do player; no painel, um único play/pause que age na saída ativa.

### M5. Estado de erro enganoso na fila
- Com Spotify Connect, "Evidências" mostrava **"falha no download · tentar de novo"** enquanto tocava normalmente. "Fila (1)" aparecia com a lista "A fila está vazia".
- **Correção**: com saída Spotify, a falha de download vira um aviso discreto ("sem vídeo/offline"), não um erro. Alinhar a contagem da aba com a lista.

### M6. Acessibilidade
- 46 alvos com menos de 44px no mobile: abas 33px, reações 32px, "+ Fila" 36px, "🔒 Host" 23px, "Atualizar" 24px.
- `Esc` não fecha o painel do host.
- Ícones/emoji como rótulo das abas ("🔎 Buscar"): ok com texto, mas há emoji em quase todo botão.
- Sem tema claro (app só escuro). Para jukebox de festa é aceitável, mas precisa ser uma decisão registrada.
- Placeholder da busca cortado em 375px ("Nome da música ou link do You…").

## Polimento
- Títulos longos truncados em 1 linha escondem o nome da música ("Chitãozinho & Xororó - …"). Usar 2 linhas ou separar artista/título.
- Mensagens de erro técnicas (`youtube: ERROR: …`) aparecem cruas na lista de resultados.
- Busca sem debounce/estado de digitação; não há "nenhum resultado para X" quando só uma fonte falha.
- Estética: muito emoji decorativo (🔎🎶🎤🕘📚🔊…) e roxo #a855f7 como acento em tudo; padronizar ícones.

## O que está bom (não regredir)
- Latência: Spotify ~0,5s, YouTube ~2,5s, buscas em paralelo; sem erros no console.
- O link do Spotify é resolvido direto e cacheado.
- Spotify Connect pula corretamente quando não acha a faixa (só precisa avisar melhor).
- Feedback ao adicionar ("Adicionada! Baixando em segundo plano…"), fila justa, botão de "tentar novamente todas com falha".
- O catálogo por Categorias/Playlists/Álbuns/Artistas é uma boa porta de entrada para quem não sabe o que buscar.
- Sem overflow horizontal em 375px.

---

## Inventário de experiências (o que precisa ser validado)

| # | Experiência | Quem | Onde |
|---|---|---|---|
| E1 | Entrar (QR → /remote), nome, modo convidado vs host (PIN, `?pin=`) | Convidado/Host | `Remote.tsx`, `HostPinPanel` |
| E2 | Buscar por nome (Tudo/YouTube/Spotify/Acervo/Karaokê) | Todos | `Remote.tsx`, `jukebox.search` |
| E3 | Colar link (faixa/álbum/playlist do Spotify; vídeo/playlist do YouTube) | Todos | `parseInput`, `resolveLink` |
| E4 | Explorar acervo (categorias, álbuns, artistas, playlists) | Todos | `CatalogBrowser` |
| E5 | Adicionar à fila, voto, duplicata = voto, remover o próprio pedido | Todos | `QueueList`, `fairQueue` |
| E6 | Reproduzir: saída local (TV) vs Spotify Connect; correspondência entre fontes | Sistema | `jukebox.ts`, `queue.ts` |
| E7 | Controles do host: pular, pausar, reordenar, fixar, limpar falhas, volume | Host | `RemoteHostPanel`, `HostControls` |
| E8 | Auto-DJ / Mistura IA / Smart Shuffle (modos vibe/categoria/playlist) | Host | `autoDj.ts`, `discovery.ts` |
| E9 | Letra (aba Letra, karaokê, legenda sobre clipe, pré-busca offline) | Todos/TV | `LyricsView`, `lyrics.ts` |
| E10 | Palco do kiosk: capa/clipe/letra/cinema, reações, QR, "a seguir" | TV | `Kiosk.tsx` |
| E11 | Navegação do kiosk sem mouse: teclado/controle, botões físicos, gestos webcam | TV | `spatialNav`, `jkbox-buttons`, `gestureEngine` |
| E12 | Playlists internas e import (Spotify/YouTube), playlist compartilhada | Host | `PlaylistManagerPanel`, `playlists.ts` |
| E13 | Metadados e classificação (editar, reclassificar tudo, gêneros) | Host | `TrackMetadataModal`, `classifier.ts` |
| E14 | Rede: mDNS `jkbox.local`, alternar QR .local/IP, Wi-Fi fallback | Host | `MdnsHostnamePanel`, `os/` |
| E15 | PWA do host, offline, atualização OTA, importação via USB | Host | `PwaInstallPanel`, `SystemUpdatePanel` |

## Plano de ação

### Fase 0: desbloquear (antes de qualquer validação)
1. **C1**: configurar cookies do YouTube no host e validar `yt-dlp` baixando 3 vídeos. Adicionar ao painel do host um diagnóstico "YouTube: OK / bloqueado".
2. **Acesso**: liberar SSH por chave (`ssh-copy-id jkbox@192.168.31.58`) para acompanhar o `journalctl -u jkbox` durante os testes.

### Fase 1: corrigir o núcleo (busca → música certa)
3. **C2**: matcher validado (artista + título + duração, top-5, título limpo) usado em `resolveSpotifyUri`, `syncToSpotify`, `syncBatchToSpotify` e `resolveYoutubeId`. Backfill: revalidar `spotifyUri` existentes. Testes com casos reais: Hadouken, bbno$, type beat, ao vivo, feat.
4. **C3 + M1**: busca unificada por música com disponibilidade por fonte ("Toca no Spotify", "Só YouTube", "No acervo"), conforme a saída ativa.
5. **M2 + M3**: normalização de artista/título vindos do YouTube; reclassificação do acervo.

### Fase 2: validação guiada (roteiro por experiência)
Para cada E1–E15: executar nas 2 saídas (local / Spotify Connect), em 375x812, 768x1024 e 1440x900 (kiosk em 1920x1080), registrar estado vazio/carregando/erro/sucesso e console. Casos obrigatórios:

| Caso | Esperado |
|---|---|
| Música existe nas duas fontes ("Evidências") | 1 card, toca a versão original nas duas saídas |
| Só YouTube (type beat, cover, ao vivo raro) | Card marcado "só YouTube"; com Spotify Connect, avisa antes de adicionar |
| Só Spotify (faixa sem clipe) | Toca no Spotify; na saída local, baixa o áudio certo (duração ±10s) |
| Link Spotify faixa/álbum/playlist | Resolve, adiciona em lote, sem duplicar |
| Link YouTube vídeo/playlist | Resolve (após C1) |
| Busca sem sentido ("asdkjhqwe") | "Nenhum resultado", não 9 faixas aleatórias |
| Pedido repetido | Vira voto, com toast |
| Pular / pausar / reordenar (host) | Reflete no player e na TV em menos de 2s |
| Faixa indisponível tocando | Aviso para quem pediu, não entra como "tocada" |
| Auto-DJ com fila vazia | Entra música coerente com a vibe, sem repetir |
| Editar metadados / reclassificar | Categoria atualiza no catálogo sem recarregar |
| Queda de internet | Acervo offline toca, letras pré-buscadas aparecem |

### Fase 3: UX/UI
6. **M4**: ⏯/⏭ no card do player para o host; um único play/pause.
7. **M5**: estados da fila coerentes com a saída ativa.
8. **M6**: alvos ≥44px, `Esc`/foco preso nos modais, placeholder curto ("Música, artista ou link").
9. **Polimento**: títulos em 2 linhas, erros em linguagem humana, revisão de emoji e ícones.
10. Revalidar Fase 2 inteira e registrar screenshots antes/depois.

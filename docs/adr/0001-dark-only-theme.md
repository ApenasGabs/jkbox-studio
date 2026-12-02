# ADR 0001: Tema escuro exclusivo na interface do jkbox-studio

- **Status:** Aceito
- **Data:** 2026-12-02
- **Issue relacionada:** [#99](https://github.com/ApenasGabs/jkbox-studio/issues/99) / Épico [#100](https://github.com/ApenasGabs/jkbox-studio/issues/100)

## Contexto

Durante a auditoria de UX/UI da página `/remote` (mobile `375x812`), foi identificado que o `jkbox-studio` possui apenas tema escuro (`--color-ink: #0b0b12`, `--color-panel: #151522`), sem alternância para tema claro nem suporte a `prefers-color-scheme: light`.

Era necessário decidir se o projeto deveria implementar um tema claro ou formalizar o tema escuro como decisão de produto.

## Decisão

Manter **exclusivamente o tema escuro** tanto no Kiosk da TV (`/`) quanto no controle remoto mobile (`/remote`), sem adicionar seletor de tema claro/escuro.

## Justificativa

1. **Ambiente de uso real (festa e baixa iluminação):** A jukebox é operada principalmente em salas, churrascos e festas noturnas. Telas brancas em celulares ou na TV causam ofuscamento e desconforto visual.
2. **Consumo de bateria em mobile:** O `/remote` permanece aberto por horas nos celulares do Host e dos convidados; fundos escuros reduzem o consumo em telas OLED/AMOLED.
3. **Foco em acessibilidade prática:** Em vez de duplicar tokens e manter dois temas, o esforço fica concentrado em garantir **contraste WCAG AA** (`>= 4,5:1` para texto normal e `>= 3:1` para texto grande/componentes) e **anel de foco visível** (`--color-accent-2: #22d3ee`) em todos os controles interativos.

## Consequências

- A interface não acompanha `prefers-color-scheme: light`.
- Todos os textos secundários sobre `#0b0b12` e `#151522` devem usar cores com contraste AA (ex.: `text-zinc-400` ou mais claro; evitar `text-zinc-500` em textos informativos) e botões sólidos com texto branco devem usar `--color-accent` com luminância adequada (`#9333ea`, contraste ~5,38:1 com branco).
- Caso surja necessidade futura de uso diurno sob sol intenso (ex.: eventos abertos), uma nova ADR poderá introduzir um tema de alto contraste opcional.

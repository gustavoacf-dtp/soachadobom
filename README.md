# Só Achado Bom · Guto e Ka

Painel web que pega links de produtos, converte para link de afiliado, monta o card (foto quadrada com marca d'água + legenda) e publica em canais e grupos do WhatsApp, em horário e intervalo programados.

## Como rodar

Requer Node.js 22.18 ou mais novo (testado no 26): o projeto roda TypeScript direto no Node e usa o SQLite embutido. Não há etapa de build.

```powershell
npm install
copy .env.example .env   # preencha com as suas credenciais
npm run dev              # http://127.0.0.1:3000
```

Na primeira vez, abra a aba **Conexão** e leia o QR Code (ou use o código por número de telefone). A sessão fica em `.wa-auth/` e reconecta sozinha.

Outros comandos: `npm test` (testes), `npm run typecheck`, `npm start` (sem recarga automática), `npm run pc` (supervisor com túnel e atualização automática), `npm run segredos` (cria a senha do painel e o segredo do túnel no `.env`).

## O que o painel faz

| Aba | Função |
| --- | --- |
| Conexão | QR Code ou número de telefone, cartão de status em tempo real, reconexão automática e escolha dos canais/grupos de destino |
| Automação | Horário de início e término, intervalo entre envios, pausar/retomar e seleção das 17 categorias (filtro estrito) |
| Divulgações | Busca automática de ofertas, até 10 links por vez, importação de planilha CSV/XLSX (até 50 links), fila editável com prévia da legenda |
| Configurações | Parâmetros de afiliado dos 7 programas, modelo da legenda, marca d'água e teste de conversão |

A automação **começa pausada**. Nada é enviado até clicar em "Retomar automação".

## Busca automática de ofertas

Na aba Divulgações, "Busca automática de ofertas" procura promoções sozinha, gera o link de afiliado e acrescenta na fila (itens marcados com 🤖 auto). Vem **ligada**: todos os dias, das 07:00 às 20:00 (horário de Brasília), a cada 5 minutos. Só enche a fila; quem envia é a automação de envios (que continua pausada até você retomar).

- **Como busca:** a cada rodada, 2 consultas por loja com termos das categorias marcadas na aba Automação, em rodízio (cada termo avança de página), e até 3 itens novos, um pouco de cada loja. O limite de pendentes na fila (60) segura o resto.
- **Critérios (ajustáveis no painel):** desconto mínimo (20%), nota mínima (4,5), vendas mínimas (100; na Amazon vale "compras no mês" e no Magalu, "avaliações", com mínimo próprio de 20), faixa de preço, palavras a evitar e não repetir o mesmo produto por 30 dias. A categoria vem do nome do produto e só vale com um termo forte, para não entrar blusa de moda na fila.
- **O que não entra:** produto sem foto, sem nota, repetido, de categoria não marcada, anúncio patrocinado ou que o gerador de link da loja recusou. O painel mostra, a cada busca, quantos foram descartados e por quê.
- **Lojas que buscam:**
  - **Shopee:** API oficial de afiliados (a mesma que gera os links).
  - **Mercado Livre:** a busca da própria Central de Afiliados (a caixa "Procurar" de `/afiliados/hub`), com a mesma sessão (cookie `ssid`) que cria o link `meli.la`. É uma API interna, sem documentação: pode mudar. Só entra na fila o item cujo link curto `meli.la` foi criado pela sessão (o link longo, reserva, não foi validado com venda real). **Cada link `meli.la` criado entra na lista pública "Minhas recomendações" do seu perfil de afiliado** (o ML faz isso com todo link gerado), então os produtos que a busca põe na fila aparecem lá.
  - **Magalu:** a vitrine pública da sua loja no Parceiro Magalu (Magazine Você), que traz os produtos no JSON da página. O site principal do Magalu bloqueia leitura automática.
  - **Amazon:** a página de resultados da Amazon Brasil (leitura comum, sem a Creators API). A Amazon às vezes responde com um desafio anti-robô; o app **não tenta resolver nem contornar**: reconhece, põe a Amazon em pausa por 30 minutos (aparece no painel) e tenta de novo depois. Espere que ela entre aos poucos.
- **Não buscam (aparecem no painel como "ainda não dá", com o motivo):** AliExpress e Dafiti (a Awin só entrega produtos em feed, que pede uma chave própria) e Shein (link não validado). As páginas públicas de lista do Mercado Livre mandam leitura automática para um captcha, mesmo logado; por isso o app usa a busca da Central de Afiliados, não essas páginas.
- "Remover pendentes automáticos" limpa da fila o que a busca trouxe e ainda não foi enviado.

## Programas de afiliados

Mercado Livre, Amazon, Shopee, Magalu, Awin, AliExpress (via Awin) e Shein. Os valores iniciais vêm do `.env` e podem ser editados na aba Configurações (ficam em `data/`, fora do git).

Situação de cada conversor:

- **Validados com a API/loja real:** Shopee, Awin/AliExpress e Magalu.
- **Mercado Livre:** com o token da sessão (cookie `ssid`), o app cria o link curto `meli.la` chamando os mesmos endereços internos da barra de afiliados (não há API oficial). Se a sessão expirar ou o Mercado Livre recusar, usa o link longo (`matt_word`/`matt_tool`), que sai com aviso porque não foi validado com venda real. Dá para desligar em Configurações ("Link curto meli.la pela sessão": não).
- **Amazon:** o link usa `?tag=` com a sua tag de associado; a Creators API ainda não está integrada.
- **Shein:** o nome do parâmetro de rastreio ainda não foi validado. O painel mostra um aviso.

## Estrutura

```
src/
  server.ts, app.ts      servidor Fastify, rotas e SSE (tempo real)
  access.ts              senha, segredo do túnel e trava de tentativas
  pc/                    supervisor do PC: app, túnel da Cloudflare e atualização pelo GitHub
  affiliates/            um conversor por programa de afiliados
  products/              leitura do produto, card de imagem e legenda
  whatsapp/gateway.ts    conexão com o WhatsApp (Baileys), atrás de uma interface
  scheduler.ts           janela de horário, intervalo, pausa e fila
  discovery/             busca automática de ofertas (lojas, critérios, motor e agendador)
  categories.ts          as 17 categorias e o classificador
  importer.ts, pipeline.ts, repo.ts, db.ts, settings.ts
public/                  painel (HTML, CSS e JS puro)
worker/, wrangler.jsonc  Worker da Cloudflare (endereço fixo do painel)
scripts/                 iniciar.cmd (liga tudo) e gerar-segredos.mjs
test/                    testes (node --test)
patches/                 correção do Baileys para enviar mídia a canais
spikes/                  scripts de teste da Fase 0
```

## Acesso de qualquer lugar, grátis (o app roda no seu PC)

O app roda no seu computador. Um Worker da Cloudflare dá o endereço fixo (`*.workers.dev`), um túnel `cloudflared` liga o PC a ele, e um supervisor mantém tudo no ar e atualiza o programa a cada push no GitHub. Com o PC desligado, nada é enviado. Passo a passo em [DEPLOY.md](DEPLOY.md); no dia a dia é só abrir `scripts\iniciar.cmd` (ou `npm run pc`).

## Segurança

- O painel escuta só em `127.0.0.1`. Pedidos com outro `Host` só entram trazendo o `TUNNEL_SECRET` (que só o Worker tem), e ainda precisam da `PANEL_PASSWORD`; erro repetido de senha pelo túnel bloqueia o IP por um tempo. Para expor na rede em vez do túnel, defina `HOST` e `PANEL_PASSWORD`.
- Segredos aparecem mascarados no painel (`••••` + últimos 4 caracteres).
- `.env`, `CLAUDE.md`, `.wa-auth/` e `data/` ficam fora do git.

## Observações sobre o WhatsApp

- O Baileys está fixado em 7.0.1 por causa do patch em `patches/` (aplicado pelo `postinstall`). Sem ele, imagens enviadas a **canais** falham.
- Use com moderação: automações em contas pessoais podem ser limitadas pelo WhatsApp.

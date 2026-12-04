# Painel pelo seu computador, com endereço da Cloudflare (grátis)

O programa continua rodando **no seu computador** (é ele que mantém o WhatsApp conectado e envia as ofertas). A Cloudflare só dá um **endereço fixo na internet** para você abrir o painel de qualquer lugar, e o GitHub atualiza o programa sozinho. Custo: R$ 0.

> **O que isso NÃO faz:** com o computador desligado, em repouso ou sem internet, **nada é enviado**. A automação volta sozinha quando o computador volta. Se um dia quiser o envio com o computador desligado, é preciso um servidor 24 h (veja "Alternativa paga" no fim).

## Como as peças se encaixam

```
você (celular ou outro PC)
   │  https://soachadobom.<sua-conta>.workers.dev   (pede a senha do painel)
   ▼
Worker da Cloudflare ── guarda o endereço atual do túnel e repassa o tráfego
   ▼
túnel (cloudflared, no seu PC) ──► app (127.0.0.1:3000) ──► WhatsApp

GitHub (push na main) ──► o supervisor do seu PC confere a cada 10 min, atualiza e reinicia o app
```

- **Worker** (`worker/index.js`, publicado pela Cloudflare a cada push): é o endereço que não muda. Só repassa o que chega com o segredo certo e mostra "Painel fora do ar" quando o computador está desligado.
- **Túnel** (`cloudflared`): liga o seu PC à Cloudflare sem abrir portas no roteador. É o modo "rápido" e grátis, sem domínio: o endereço dele muda a cada reinício, e por isso o PC **avisa o Worker** do endereço novo sozinho.
- **Supervisor** (`scripts\iniciar.cmd`): mantém o app e o túnel no ar (sobem de novo se caírem) e atualiza o programa a partir do GitHub.
- **Duas travas:** o app só aceita pedidos de fora que tragam o `TUNNEL_SECRET` (só o Worker tem), e ainda exige a `PANEL_PASSWORD`. Quem erra a senha 8 vezes em 10 minutos fica bloqueado por um tempo.

## Passo a passo (uma vez só)

### 1. Prepare o computador

1. **Feche o `npm run dev`.** O WhatsApp só pode ficar ativo em um lugar, e o supervisor se recusa a subir se já houver um app na porta 3000.
2. Gere as senhas (não aparecem na tela; ficam no `.env`, que não vai para o GitHub):

   ```powershell
   npm run segredos
   ```

3. Abra o `.env` e anote onde estão `PANEL_PASSWORD` (a senha para abrir o painel; qualquer nome de usuário serve) e `TUNNEL_SECRET` (você vai colar na Cloudflare no passo 3). Não envie esses valores a ninguém.

### 2. Baixe o `cloudflared`

1. Em https://github.com/cloudflare/cloudflared/releases/latest baixe `cloudflared-windows-amd64.exe`.
2. Salve como `C:\Users\gustavo\tools\cloudflared\cloudflared.exe` (crie a pasta). Se preferir outro lugar, defina `CLOUDFLARED_PATH` no `.env`.

### 3. Publique o Worker na Cloudflare

O repositório já traz o `wrangler.jsonc`, então a configuração padrão do Workers Builds (**Comando de implantação:** `npx wrangler deploy`, diretório raiz `/`, comando de build vazio) funciona.

1. Faça o push deste código para a `main` do GitHub e conclua a tela **Configurar seu aplicativo** (nome `soachadobom`) clicando em **Implantar**.
2. Na página do Worker: **Configurações → Variáveis e segredos → Adicionar**. Tipo **Segredo**, nome `TUNNEL_SECRET`, valor igual ao do `.env`. Salve e implante.
3. Ainda em **Configurações**, veja o endereço `https://soachadobom.<sua-conta>.workers.dev` (em **Domínios e rotas**). Se pedir para escolher um subdomínio `workers.dev`, escolha um.
4. No `.env`, acrescente: `TUNNEL_WORKER_URL=https://soachadobom.<sua-conta>.workers.dev` (sem barra no fim).

### 4. Ligue

Dê dois cliques em `scripts\iniciar.cmd` (ou rode `npm run pc`). Deve aparecer algo assim:

```
Supervisor iniciado.
Painel público (com senha): https://soachadobom.<sua-conta>.workers.dev
[app] Só Achado Bom - Guto e Ka: http://127.0.0.1:3000
Túnel da Cloudflare no ar: https://....trycloudflare.com
Endereço do túnel enviado ao Worker.
Pronto: o painel responde em https://soachadobom.<sua-conta>.workers.dev (pede a senha).
```

Abra o endereço do Worker, digite qualquer usuário e a `PANEL_PASSWORD`. Na aba Conexão, o WhatsApp reconecta sozinho (a sessão está em `.wa-auth/`). A automação continua **ligada ou pausada como você deixou**.

Deixe a janela aberta (pode minimizar). Para parar: Ctrl+C ou feche a janela.

## Deixar sempre no ar

- **Ligar com o Windows:** `Win + R`, digite `shell:startup`, crie nessa pasta um atalho para `scripts\iniciar.cmd`.
- **Não deixar o PC dormir** (mudança de configuração do Windows: faça você, se concordar). No PowerShell:

  ```powershell
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
  ```

  Em notebook, também deixe "ao fechar a tampa" como **Não fazer nada** (Painel de Controle → Opções de Energia). Desligar só a tela pode.
- **Atualizações do Windows** reiniciam o computador sozinhas: configure o "horário ativo" para cobrir os horários de envio.
- O app guarda o estado (ligado ou pausado, fila, programação). Depois de um reinício ele segue de onde parou.

## Atualização automática pelo GitHub

A cada 10 minutos (`UPDATE_CHECK_MIN`) o supervisor consulta a `main`. Se houver versão nova **e for seguro**, ele para o app, avança o código (só avanço simples, nunca mistura), roda `npm ci` se as dependências mudaram e sobe o app de novo.

- **Só atualiza** se o PC estiver na branch `main`, sem alterações locais ainda não salvas num commit e sem commits que o GitHub não tenha. Caso contrário, adia e avisa uma vez no log. Se você mexe no código neste mesmo computador, faça o commit e o push e ele acompanha.
- **Desfaz sozinho** se o app novo cair em menos de 60 s, ou se o `npm ci` falhar: volta para a versão anterior e marca a nova como defeituosa (`data\update-bloqueado.json`) para não tentar de novo.
- Mudou o próprio supervisor (`src/pc/`, `scripts/`)? Ele reinicia inteiro. Essa parte **não tem** o desfazer automático; o CI do GitHub (typecheck e testes) existe para barrar erro antes.
- Se uma oferta estiver sendo enviada na hora de reiniciar, ela vira "falhou: confira o canal". Confira o canal antes de reenviar.
- Desligar: `AUTO_UPDATE=nao` no `.env`. O log fica em `data\logs\supervisor.log`.

## O painel pelo túnel

- O painel **consulta o estado a cada 10 s** (só com a aba visível), em vez de tempo real: o túnel rápido não aceita a conexão contínua (SSE) que o painel usa no computador. O painel aberto no próprio PC (`http://127.0.0.1:3000`) continua em tempo real.
- O plano grátis do Worker tem limite de 100 mil pedidos por dia: uma aba aberta o dia todo usa cerca de 8 mil.
- O túnel rápido da Cloudflare **não tem garantia de disponibilidade**. O supervisor confere o caminho completo a cada 4 minutos e reinicia o túnel se ele parar de responder. Se isso virar problema, o passo seguinte é um túnel fixo, que exige um domínio.

## Problemas comuns

| O supervisor ou a página diz | O que fazer |
| --- | --- |
| `o Worker recusou o segredo (401)` | O `TUNNEL_SECRET` do Worker (Cloudflare) é diferente do `.env`. Cadastre de novo, igual. |
| `o app recusou o segredo do Worker (403)` | Mesmo caso, ou o app subiu antes de o `.env` ter o segredo: feche tudo e abra o `iniciar.cmd`. |
| `o Worker respondeu 404` | `TUNNEL_WORKER_URL` errado, ou o Worker ainda não foi publicado. |
| Página "Painel ainda não configurado" | O Worker não tem o segredo `TUNNEL_SECRET`, ou o PC ainda não se registrou. |
| Página "Painel fora do ar" | Computador desligado, sem internet ou `iniciar.cmd` fechado. Volta sozinha. |
| `já existe um app respondendo na porta 3000` | Há um `npm run dev` aberto. Feche-o. |
| `defina PANEL_PASSWORD` | Rode `npm run segredos`. |
| `Muitas tentativas de senha` | Espere uns 10 minutos. |
| `cloudflared: spawn ... ENOENT` | O `cloudflared.exe` não está em `C:\Users\gustavo\tools\cloudflared\`. Veja o passo 2. |

## Cuidados

- **Segurança:** o painel guarda seus tokens de afiliado e controla o WhatsApp. Nunca coloque `PANEL_PASSWORD` nem `TUNNEL_SECRET` no GitHub, em prints ou em mensagens. Se vazar, rode de novo `npm run segredos` depois de apagar a linha do `.env`, e cadastre o novo `TUNNEL_SECRET` na Cloudflare.
- **WhatsApp:** o app usa uma conexão não oficial (Baileys). Mantenha um ritmo moderado e acompanhe o canal.
- **Só um lugar por vez:** a sessão do WhatsApp (`.wa-auth/`) só pode estar ativa em um app. Não rode o `npm run dev` junto com o supervisor.

## Alternativa paga: servidor 24 h

Para enviar com o computador desligado, o app precisa de um servidor com disco fixo (Railway, Fly.io, Render, uma VPS). O `Dockerfile` e o `.dockerignore` deste repositório servem para isso: monte um volume em `/data`, defina `PANEL_PASSWORD`, e use `HOST=0.0.0.0`. O Cloudflare Workers/Pages não mantém o WhatsApp e o Cloudflare Containers apaga o disco ao reiniciar, então não servem sozinhos. A imagem Docker nunca foi construída neste projeto: o primeiro deploy seria o teste.

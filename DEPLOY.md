# Colocar o Só Achado Bom no ar, 24 horas por dia

Objetivo: depois de programar a automação no painel, ela continua enviando as ofertas com o seu computador desligado, e cada push no GitHub atualiza o programa sozinho.

## Como as peças se encaixam

```
GitHub (push na main) ──► Railway: constrói a imagem (Dockerfile) e reinicia o app
                              │ disco fixo montado em /data (fila, programação, sessão do WhatsApp)
                              ▼
                  Cloudflare: seu domínio, HTTPS e proteção ──► você, no painel
```

- **Railway** (ou Fly.io, Render, uma VPS) roda o programa 24 horas e atualiza a cada push. É ele quem faz o "atualizou o GitHub, atualizou o app".
- **Cloudflare** fica na frente: domínio, HTTPS e, se quiser, login extra (Cloudflare Access).
- **Por que não rodar dentro da Cloudflare?** O Workers/Pages não mantém a conexão com o WhatsApp. O Cloudflare Containers apaga o disco ao reiniciar, e a sessão do WhatsApp se perderia a cada atualização.

## Antes de começar

1. **Pare o programa no seu computador** (feche o `npm run dev`). O WhatsApp só aceita uma conexão desta sessão por vez.
2. Tenha o repositório atualizado no GitHub (`gustavoacf-dtp/soachadobom`) com o `Dockerfile` desta pasta.

## Passo a passo no Railway

> Os nomes dos botões podem mudar um pouco. Confira o preço atual do plano: volume de disco exige plano pago.

1. Crie a conta em railway.com e entre com o GitHub.
2. **New Project → Deploy from GitHub repo** → escolha `soachadobom`, branch `main`. O Railway acha o `Dockerfile` sozinho.
3. **Volume:** no serviço, adicione um **Volume** com o caminho de montagem `/data`. É ele que guarda a sessão do WhatsApp, a fila e a programação. **Sem o volume, cada atualização apagaria a sessão.**
4. **Variables (variáveis):**
   - `PANEL_PASSWORD`: **obrigatória**. Use uma senha longa. Sem ela o programa se recusa a subir, porque o painel controla o seu WhatsApp. Ao abrir o painel, digite qualquer nome de usuário e esta senha.
   - As credenciais do seu `.env`: `ML_TRACKING_TAG`, `ML_MATT_TOOL`, `ML_AUTH_TOKEN`, `AMAZON_ASSOCIATE_TAG`, `SHOPEE_APP_ID`, `SHOPEE_APP_SECRET`, `MAGALU_STORE`, `AWIN_PUBLISHER_ID`, `AWIN_OAUTH_TOKEN`, `SHEIN_AFFILIATE_TOKEN` e as demais do `.env.example`. Elas só semeiam a primeira execução. Depois, edite pela aba Configurações do painel.
   - `HOST`, `PORT`, `DATA_DIR`, `WA_AUTH_DIR` e `APP_TZ` já vêm no Dockerfile. Não precisa criar.
5. **Settings → Networking → Generate Domain.** Abra o endereço, digite a senha e o painel aparece. Se aparecer erro, veja os **Logs** do serviço.
6. **Conectar o WhatsApp na nuvem:** aba Conexão, leia o QR Code (ou use o número de telefone). No celular, em Aparelhos conectados, remova o aparelho antigo do seu computador.
7. **Recadastre o que ficou no computador:** canais/grupos de destino (cole o link do canal), horário, intervalo e categorias. O banco local não é copiado para a nuvem.
8. **Ligue a automação:** aba Automação, **Retomar**. Pode fechar o computador. O estado ligado ou pausado fica salvo no volume e sobrevive às atualizações.

## Cloudflare na frente (domínio e proteção)

Precisa de um domínio gerenciado na Cloudflare. Sem domínio, siga só com o endereço do Railway, que já pede senha.

1. No Railway: **Settings → Networking → Custom Domain**, por exemplo `painel.seudominio.com.br`. Ele mostra um registro CNAME.
2. Na Cloudflare, em **DNS**, crie esse CNAME com o **proxy ligado** (nuvem laranja).
3. Em **SSL/TLS**, use o modo **Full**. Não use "Flexible" (cria loop de redirecionamento) nem "Full (strict)" (pode quebrar a emissão do certificado no Railway).
4. Opcional: em **Zero Trust → Access**, crie um aplicativo para `painel.seudominio.com.br` com login por e-mail. É uma segunda trava antes da senha do painel.

## Atualizar o programa

- Faça o push na `main`. O Railway constrói de novo e reinicia o app em cerca de 1 a 2 minutos. O WhatsApp reconecta sozinho, sem novo QR Code, porque a sessão está no volume.
- O GitHub roda os testes a cada push (`.github/workflows/ci.yml`). No Railway, ative **Wait for CI** no serviço: assim uma versão com teste quebrado não vai ao ar.
- Se uma oferta estiver sendo enviada na hora do reinício, ela vira "falhou: confira o canal". Confira o canal antes de reenviar. Prefira atualizar fora do horário de envio.

## Cuidados

- **Segurança:** o painel guarda seus tokens de afiliado e controla o WhatsApp. Nunca coloque `PANEL_PASSWORD` no GitHub e nunca desligue a senha.
- **WhatsApp:** o app usa uma conexão não oficial (Baileys). O WhatsApp pode limitar contas que enviam muito ou de servidores na nuvem. Mantenha um ritmo moderado e acompanhe o canal.
- **Perdeu o volume?** Você só precisa ler o QR Code de novo e recadastrar os destinos.
- **Testar a imagem no seu computador** (precisa do Docker):

  ```powershell
  docker build -t soachadobom .
  docker run --rm -p 3000:3000 -e PANEL_PASSWORD=troque-esta-senha -v soa-dados:/data soachadobom
  ```

  Abra http://localhost:3000 (qualquer usuário, senha igual à de `PANEL_PASSWORD`).
- **Outras hospedagens:** o mesmo `Dockerfile` serve para Fly.io, Render ou uma VPS. Em todas, monte um volume em `/data` e defina `PANEL_PASSWORD`.

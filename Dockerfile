# Imagem do Só Achado Bom. Serve para Railway, Fly.io, Render ou qualquer VPS com Docker.
# O Node 24 roda o TypeScript direto, então não há etapa de build.
FROM node:24-slim

WORKDIR /app

# O patch do Baileys (pasta patches/) precisa estar aqui antes do npm install, porque o
# postinstall roda o patch-package. Sem ele, o envio de imagens para canais falha.
COPY package.json package-lock.json ./
COPY patches ./patches
RUN npm ci --no-audit --no-fund && npm prune --omit=dev

COPY src ./src
COPY public ./public

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    APP_TZ=America/Sao_Paulo \
    DATA_DIR=/data/db \
    WA_AUTH_DIR=/data/wa-auth

# Tudo o que precisa sobreviver a reinícios e atualizações fica em /data: monte um volume ali
# (banco com fila, destinos e programação; sessão do WhatsApp). Sem volume, cada deploy
# apaga a sessão e você teria que ler o QR Code de novo.
# Roda como root de propósito: volumes de Railway e Fly.io montam /data com dono root.

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "src/server.ts"]

// Spike da Fase 0: valida o Baileys (conexão, QR Code, número conectado e envio a canal).
//
// Uso (a partir da pasta do projeto):
//   node spikes/wa-connect.mjs                        conecta e mostra o status (QR se precisar)
//   node spikes/wa-connect.mjs --channel=<codigo>     resolve o JID do canal pelo código do convite
//                                                     (o trecho final de whatsapp.com/channel/<codigo>)
//   node spikes/wa-connect.mjs --send-self            envia uma mensagem de teste ao próprio número
//   node spikes/wa-connect.mjs --send-channel=<jid> [--image=caminho.jpg]
//                                                     envia teste a um canal (PÚBLICO: os seguidores veem)
//   --stay                                            mantém conectado (teste de estabilidade)
//
// A sessão fica em .wa-auth/ (ignorada pelo git). Nada é enviado sem a flag explícita.

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
  jidNormalizedUser,
  MEDIA_PATH_MAP,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import { mkdirSync, readFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const s = a.replace(/^--/, '');
    const i = s.indexOf('=');
    return i === -1 ? [s, true] : [s.slice(0, i), s.slice(i + 1)];
  }),
);

mkdirSync('spikes/out', { recursive: true });
const logger = pino({ level: args.debug ? 'info' : 'silent' });
let tasksDone = false;

// Baileys 7.0.1 envia a mídia de canais para /mms/<tipo>, mas o WhatsApp espera
// /newsletter/newsletter-<tipo> (como faz a referência whatsmeow). Ajuste só para envios a canais;
// desligue com --no-fix para reproduzir o comportamento original.
function patchNewsletterUploadPaths() {
  for (const t of ['image', 'video', 'document', 'audio']) {
    MEDIA_PATH_MAP[t] = `/newsletter/newsletter-${t}`;
  }
}

// Lista as últimas mensagens do canal (atributos dos nós "message") para conferir o que o servidor guardou.
function collectMessageNodes(node, out = []) {
  if (node?.tag === 'message') out.push(node.attrs);
  if (Array.isArray(node?.content)) node.content.forEach((c) => collectMessageNodes(c, out));
  return out;
}
async function listChannel(sock, jid, count = 10) {
  const result = await sock.newsletterFetchMessages(jid, count);
  const msgs = collectMessageNodes(result);
  console.log(`Últimas mensagens do canal (${jid}): ${msgs.length}\n` + JSON.stringify(msgs, null, 2));
  if (!msgs.length) console.log('Estrutura da resposta:\n' + outline(result));
}
function outline(node, depth = 0) {
  if (!node || typeof node !== 'object') return '';
  const attrs = node.attrs ? JSON.stringify(node.attrs) : '';
  const size = node.content instanceof Uint8Array ? ` [${node.content.length} bytes]` : '';
  const kids = Array.isArray(node.content) ? node.content.map((c) => outline(c, depth + 1)).join('') : '';
  return `${'  '.repeat(depth)}<${node.tag}> ${attrs}${size}\n${kids}`;
}

async function runTasks(sock) {
  if (tasksDone) return;
  tasksDone = true;
  try {
    console.log(`\nCONECTADO como ${sock.user?.id} ${sock.user?.name ?? ''}`);

    if (args.channel) {
      const meta = await sock.newsletterMetadata('invite', args.channel);
      console.log('Metadados do canal:\n' + JSON.stringify(meta, null, 2));
    }

    if (args['send-self']) {
      const me = jidNormalizedUser(sock.user.id);
      const r = await sock.sendMessage(me, { text: 'Teste Só Achado Bom (spike da Fase 0)' });
      console.log('Enviado ao próprio número, id:', r?.key?.id);
    }

    if (args['list-channel']) await listChannel(sock, args['list-channel']);

    if (args['send-channel']) {
      const jid = args['send-channel'];
      const caption = 'Teste Só Achado Bom (spike da Fase 0)';
      const content = args.image
        ? { image: readFileSync(args.image), caption }
        : { text: caption };
      if (args.image && !args['no-fix']) patchNewsletterUploadPaths();
      const r = await sock.sendMessage(jid, content);
      console.log('Enviado ao canal, id:', r?.key?.id, '- confira no canal se a mensagem apareceu.');
      if (args.verify) {
        await new Promise((res) => setTimeout(res, 3000));
        await listChannel(sock, jid);
      }
    }
  } catch (err) {
    console.error('ERRO na tarefa:', err?.message ?? err);
  }
  if (!args.stay) setTimeout(() => process.exit(0), 3000);
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('.wa-auth');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: Browsers.macOS('Desktop'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      console.log('\nEscaneie o QR Code (WhatsApp > Aparelhos conectados > Conectar um aparelho):\n');
      console.log(await QRCode.toString(qr, { type: 'terminal', small: true }));
      await QRCode.toFile('spikes/out/qr.png', qr, { width: 400 });
      console.log('QR também salvo em spikes/out/qr.png');
    }
    if (connection === 'open') await runTasks(sock);
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log('Sessão encerrada (logout). Apague a pasta .wa-auth e conecte de novo.');
        process.exit(1);
      }
      console.log(`Conexão fechada (código ${code}). Reconectando...`);
      start();
    }
  });
}

start();

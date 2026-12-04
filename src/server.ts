import { createApp } from './app.ts';
import { DATA_DIR, exposedWithoutPassword, HOST, PANEL_PASSWORD, PORT, TUNNEL_SECRET, WA_AUTH_DIR } from './config.ts';

// O painel controla o WhatsApp. Se ele fica acessível de fora do computador (rede ou túnel da
// Cloudflare), sem senha não sobe.
if (exposedWithoutPassword(HOST, PANEL_PASSWORD, TUNNEL_SECRET)) {
  console.error(
    TUNNEL_SECRET
      ? 'ERRO: TUNNEL_SECRET publica o painel na internet pelo túnel da Cloudflare, mas PANEL_PASSWORD não está definida.'
      : `ERRO: HOST=${HOST} deixa o painel acessível pela rede, mas PANEL_PASSWORD não está definida.`,
  );
  console.error('Defina PANEL_PASSWORD (uma senha longa) no ambiente ou no .env e suba de novo.');
  process.exit(1);
}

const { app, gateway, scheduler, discovery } = await createApp({ logger: { level: 'warn' } });

scheduler.start();
discovery.start();
await app.listen({ host: HOST, port: PORT });

console.log(`Só Achado Bom - Guto e Ka: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
console.log(`Dados em ${DATA_DIR}; sessão do WhatsApp em ${WA_AUTH_DIR}`);
console.log(
  scheduler.getSchedule().running
    ? 'Automação LIGADA, como você deixou: os envios seguem o horário e o intervalo programados.'
    : 'Automação PAUSADA: nada é enviado até você retomar no painel.',
);

console.log(
  discovery.getSettings().enabled
    ? 'Busca automática de ofertas LIGADA: a fila recebe produtos novos no intervalo configurado.'
    : 'Busca automática de ofertas desligada (ligue na aba Divulgações).',
);

// Conecta ao WhatsApp em segundo plano (reaproveita a sessão salva; mostra QR Code se precisar).
void gateway.start();

async function shutdown(): Promise<void> {
  await app.close();
  await gateway.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Quando o supervisor do PC (src/pc) é quem inicia o app, ele pede o desligamento por mensagem (no Windows
// um SIGTERM mataria o processo sem deixar fechar o WhatsApp direito). Se o supervisor sumir, o app também
// encerra: o WhatsApp só pode ficar ativo em um lugar.
if (process.send) {
  process.on('message', (m) => {
    if (m === 'shutdown') void shutdown();
  });
  process.on('disconnect', () => void shutdown());
}

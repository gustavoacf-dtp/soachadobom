import { createApp } from './app.ts';
import { HOST, PANEL_PASSWORD, PORT } from './config.ts';

const { app, gateway, scheduler } = await createApp({ logger: { level: 'warn' } });

scheduler.start();
await app.listen({ host: HOST, port: PORT });

console.log(`Só Achado Bom - Guto e Ka: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
console.log('Automação começa PAUSADA: nada é enviado até você retomar no painel.');
if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !PANEL_PASSWORD) {
  console.warn('ATENÇÃO: o painel está exposto na rede sem senha. Defina PANEL_PASSWORD no .env.');
}

// Conecta ao WhatsApp em segundo plano (reaproveita a sessão salva; mostra QR Code se precisar).
void gateway.start();

async function shutdown(): Promise<void> {
  await app.close();
  await gateway.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

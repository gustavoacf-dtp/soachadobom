// Supervisor do computador: mantém no ar o app, o túnel da Cloudflare e a atualização automática.
// Uso: scripts\iniciar.cmd (ou `npm run pc`). Veja o DEPLOY.md.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP_TZ, DATA_DIR, exposedWithoutPassword, HOST, PANEL_PASSWORD, PORT, ROOT, TUNNEL_SECRET } from '../config.ts';
import { runCommand } from './managed.ts';
import { createSupervisor } from './supervisor.ts';
import { findCloudflared } from './tunnel.ts';

/** Saída para configuração errada: o iniciar.cmd não tenta de novo (não adianta). */
const CONFIG_ERROR = 2;

const logFile = path.join(DATA_DIR, 'logs', 'supervisor.log');
fs.mkdirSync(path.dirname(logFile), { recursive: true });
let writes = 0;
function log(message: string): void {
  const line = `${new Date().toLocaleString('pt-BR', { timeZone: APP_TZ })}  ${message}`;
  console.log(line);
  try {
    if (writes++ % 200 === 0 && fs.existsSync(logFile) && fs.statSync(logFile).size > 2_000_000) fs.renameSync(logFile, `${logFile}.old`);
    fs.appendFileSync(logFile, `${line}\n`);
  } catch {
    // o log em arquivo é só um extra
  }
}

function fail(message: string): never {
  log(`ERRO: ${message}`);
  process.exit(CONFIG_ERROR);
}

const workerUrl = (process.env.TUNNEL_WORKER_URL ?? '').trim().replace(/\/+$/, '');
if (workerUrl && !/^https:\/\/[^/]+$/.test(workerUrl)) fail('TUNNEL_WORKER_URL deve ser só o endereço, como https://soachadobom.sua-conta.workers.dev');
if (workerUrl && !TUNNEL_SECRET) fail('defina TUNNEL_SECRET no .env (o mesmo valor cadastrado como segredo no Worker).');
if (exposedWithoutPassword(HOST, PANEL_PASSWORD, TUNNEL_SECRET)) {
  fail('defina PANEL_PASSWORD (uma senha longa) no .env: o painel vai ficar acessível pela internet.');
}

// O WhatsApp só pode ficar ativo em um lugar: se já há um app nesta porta, não sobe outro por cima.
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/healthz`, { signal: AbortSignal.timeout(2000) });
  if (res.ok) fail(`já existe um app respondendo na porta ${PORT} (um "npm run dev" aberto?). Feche-o e tente de novo.`);
} catch {
  // ninguém na porta: ótimo
}

const minutes = Math.max(2, Number(process.env.UPDATE_CHECK_MIN ?? 10) || 10);
const autoUpdate = !/^(n|não|nao|off|0|false)/i.test(process.env.AUTO_UPDATE ?? 'sim');
const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');

const supervisor = createSupervisor({
  port: PORT,
  workerUrl,
  tunnelSecret: TUNNEL_SECRET,
  autoUpdate,
  updateEveryMs: minutes * 60_000,
  firstUpdateDelayMs: 30_000,
  heartbeatMs: 4 * 60_000,
  stableAfterMs: 60_000,
  retryMs: 15_000,
  spawnApp: () => spawn(process.execPath, ['--env-file-if-exists=.env', 'src/server.ts'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true }),
  spawnTunnel: () => spawn(findCloudflared(process.env), ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${PORT}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }),
  git: { git: process.env.GIT_PATH || 'git', cwd: ROOT, branch: process.env.GIT_BRANCH || 'main' },
  run: runCommand,
  npmInstall: () => (fs.existsSync(npmCli) ? runCommand(process.execPath, [npmCli, 'ci'], { cwd: ROOT, timeoutMs: 15 * 60_000 }) : runCommand('npm', ['ci'], { cwd: ROOT, timeoutMs: 15 * 60_000, shell: true })),
  fetchFn: fetch,
  blockedFile: path.join(DATA_DIR, 'update-bloqueado.json'),
  log,
  exit: (code) => process.exit(code),
});

log('Supervisor iniciado.');
log(workerUrl ? `Painel público (com senha): ${workerUrl}` : 'Sem TUNNEL_WORKER_URL: só o app local (http://127.0.0.1:' + PORT + '), sem acesso de fora.');
log(autoUpdate ? `Atualização automática do GitHub a cada ${minutes} min.` : 'Atualização automática desligada (AUTO_UPDATE=nao).');
supervisor.start();

async function stop(): Promise<void> {
  log('Encerrando...');
  await supervisor.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

import type { ChildProcess } from 'node:child_process';
import { ManagedProcess, type Run, type RunResult } from './managed.ts';
import { checkPanelViaWorker, extractTunnelUrl, registerOrigin, type FetchFn } from './tunnel.ts';
import { applyUpdate, checkForUpdate, loadBlocked, needsInstall, rollback, saveBlocked, touchesSupervisor, type GitOptions, type UpdatePlan } from './updater.ts';

/** Código de saída que pede ao iniciar.cmd para subir o supervisor de novo (ele mesmo foi atualizado). */
export const RESTART_CODE = 75;

export interface SupervisorDeps {
  port: number;
  /** Endereço do Worker (https://soachadobom.<conta>.workers.dev). Vazio: sem túnel, só o app. */
  workerUrl: string;
  tunnelSecret: string;
  autoUpdate: boolean;
  updateEveryMs: number;
  firstUpdateDelayMs: number;
  heartbeatMs: number;
  /** Se o app cair antes disto depois de uma atualização, a atualização é desfeita. */
  stableAfterMs: number;
  /** Espera entre tentativas de registrar o túnel no Worker. */
  retryMs: number;
  spawnApp: () => ChildProcess;
  spawnTunnel: () => ChildProcess;
  git: GitOptions;
  run: Run;
  npmInstall: () => Promise<RunResult>;
  fetchFn: FetchFn;
  blockedFile: string;
  log: (message: string) => void;
  exit: (code: number) => void;
}

const short = (sha: string) => sha.slice(0, 7);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

/**
 * Mantém tudo no ar no computador: o app, o túnel da Cloudflare (e o aviso do endereço ao Worker) e a
 * atualização automática a partir do GitHub, com volta à versão anterior se a nova não subir.
 */
export function createSupervisor(d: SupervisorDeps) {
  const log = d.log;
  let stopped = false;
  let busy = false; // atualização ou volta em andamento
  let intentionalStop = false; // parada de propósito do app: não é falha
  let pending: { plan: UpdatePlan; timer: NodeJS.Timeout } | null = null;
  let tunnelUrl: string | null = null;
  let badChecks = 0;
  let lastNote = '';
  const timers = new Set<NodeJS.Timeout>();

  const app = new ManagedProcess({
    name: 'app',
    spawn: d.spawnApp,
    log,
    onLine: (line) => log(`[app] ${line}`),
    askToStop: (child) => (child.send ? child.send('shutdown') : child.kill()),
    onExit: ({ uptimeMs }) => {
      if (intentionalStop || !pending || uptimeMs >= d.stableAfterMs) return;
      void undoUpdate();
    },
  });

  const tunnel = d.workerUrl
    ? new ManagedProcess({
        name: 'túnel',
        spawn: d.spawnTunnel,
        log,
        onLine: (line) => {
          const url = extractTunnelUrl(line);
          if (url && url !== tunnelUrl) {
            tunnelUrl = url;
            log(`Túnel da Cloudflare no ar: ${url}`);
            void registerLoop(url);
          } else if (/ERR|error|failed/i.test(line)) {
            log(`[túnel] ${line}`);
          }
        },
        onExit: () => {
          tunnelUrl = null;
        },
      })
    : null;

  async function stopApp(): Promise<void> {
    intentionalStop = true;
    try {
      await app.stop();
    } finally {
      intentionalStop = false;
    }
  }

  // ---------- túnel ----------
  async function registerLoop(url: string): Promise<void> {
    for (let attempt = 1; tunnelUrl === url && !stopped; attempt++) {
      try {
        await registerOrigin(d.workerUrl, d.tunnelSecret, url, d.fetchFn);
        log('Endereço do túnel enviado ao Worker.');
        void verifyPanel(12);
        return;
      } catch (e) {
        log(`Não consegui registrar o túnel no Worker: ${(e as Error).message}. Tentando de novo em ${Math.round((d.retryMs * attempt) / 1000)} s.`);
        await sleep(d.retryMs * attempt);
      }
    }
  }

  async function localAppHealthy(): Promise<boolean> {
    try {
      const res = await d.fetchFn(`http://127.0.0.1:${d.port}/healthz`, { signal: AbortSignal.timeout(5000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Confere Worker → túnel → app. `tries` > 1: um túnel recém-criado pode levar mais de um minuto para a
   * Cloudflare enxergá-lo (visto na prática), então a primeira checagem espera até ~2 minutos.
   */
  async function verifyPanel(tries: number): Promise<void> {
    for (let i = 0; i < tries && !stopped; i++) {
      const result = await checkPanelViaWorker(d.workerUrl, d.fetchFn);
      if (result === 'ok') {
        badChecks = 0;
        if (i > 0 || tries > 1) log(`Pronto: o painel responde em ${d.workerUrl} (pede a senha).`);
        return;
      }
      if (result === 'secret-mismatch') {
        log('ERRO: o app recusou o segredo do Worker (403). O TUNNEL_SECRET cadastrado no Worker precisa ser igual ao do .env, e o app precisa ter subido com ele.');
        return;
      }
      if (result === 'not-configured') {
        log('O Worker ainda não tem o segredo TUNNEL_SECRET (cadastre em Variáveis e segredos, na Cloudflare) ou não recebeu o registro.');
        return;
      }
      if (i < tries - 1) await sleep(10_000);
    }
    // Não respondeu: se o app local está bem, o problema é o túnel; reiniciar costuma resolver.
    if (!stopped && tunnel && (await localAppHealthy())) {
      badChecks++;
      log(`O painel ainda não respondeu pelo Worker (${badChecks}/2): um túnel novo às vezes demora a aparecer. Confiro de novo em alguns minutos.`);
      if (badChecks >= 2) {
        badChecks = 0;
        log('Reiniciando o túnel.');
        tunnel.restart();
      }
    }
  }

  async function heartbeat(): Promise<void> {
    if (!tunnelUrl || stopped) return;
    try {
      await registerOrigin(d.workerUrl, d.tunnelSecret, tunnelUrl, d.fetchFn);
    } catch (e) {
      log(`Não consegui renovar o registro do túnel: ${(e as Error).message}`);
    }
    await verifyPanel(1);
  }

  // ---------- atualização ----------
  function note(message: string): void {
    if (message !== lastNote) log(message);
    lastNote = message;
  }

  async function undoUpdate(): Promise<void> {
    const p = pending;
    if (!p || busy) return;
    busy = true;
    pending = null;
    clearTimeout(p.timer);
    try {
      log(`A versão ${short(p.plan.to)} caiu logo ao iniciar. Voltando para a ${short(p.plan.from)}.`);
      saveBlocked(d.blockedFile, [...loadBlocked(d.blockedFile), p.plan.to]);
      await stopApp();
      if (await rollback(d.run, d.git, p.plan.from)) {
        if (needsInstall(p.plan.files)) await d.npmInstall();
        log('Voltei para a versão anterior. A versão nova ficou marcada como defeituosa e não será tentada de novo.');
      } else {
        log('ERRO: não consegui voltar para a versão anterior. Veja o git neste computador.');
      }
    } finally {
      busy = false;
      if (!stopped) app.start();
    }
  }

  async function updateCycle(): Promise<void> {
    if (busy || stopped) return;
    busy = true;
    let restartApp = false;
    try {
      const found = await checkForUpdate(d.run, { ...d.git, blocked: loadBlocked(d.blockedFile) });
      if (found.status === 'error') return note(`Atualização: ${found.message}.`);
      if (found.status === 'skipped') return note(`Atualização adiada: ${found.reason}.`);
      lastNote = '';
      if (found.status === 'current') return;

      const plan = found.plan;
      log(`Versão nova no GitHub: ${short(plan.from)} → ${short(plan.to)} (${plan.files.length} arquivo(s)). Atualizando.`);
      restartApp = true;
      await stopApp();
      const applied = await applyUpdate(d.run, d.git, plan);
      if (!applied.ok) return log(`Não consegui atualizar: ${applied.message}`);

      if (needsInstall(plan.files)) {
        log('Dependências mudaram: rodando npm ci (pode levar alguns minutos).');
        const installed = await d.npmInstall();
        if (installed.code !== 0) {
          log('npm ci falhou. Voltando para a versão anterior.');
          saveBlocked(d.blockedFile, [...loadBlocked(d.blockedFile), plan.to]);
          await rollback(d.run, d.git, plan.from);
          await d.npmInstall();
          return;
        }
      }
      if (touchesSupervisor(plan.files)) {
        log('O próprio supervisor foi atualizado. Reiniciando tudo.');
        restartApp = false;
        await shutdown();
        d.exit(RESTART_CODE);
        return;
      }
      const timer = setTimeout(() => {
        if (pending?.plan.to === plan.to) {
          pending = null;
          log(`Versão ${short(plan.to)} estável.`);
        }
      }, d.stableAfterMs);
      timer.unref();
      pending = { plan, timer };
    } finally {
      busy = false;
      if (restartApp && !stopped) app.start();
    }
  }

  function every(ms: number, first: number, fn: () => Promise<void>): void {
    const tick = () => {
      if (stopped) return;
      void fn().finally(() => {
        if (stopped) return;
        const t = setTimeout(tick, ms);
        t.unref();
        timers.add(t);
      });
    };
    const t = setTimeout(tick, first);
    t.unref();
    timers.add(t);
  }

  async function shutdown(): Promise<void> {
    stopped = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (pending) clearTimeout(pending.timer);
    await stopApp();
    await tunnel?.stop(5000);
  }

  return {
    start(): void {
      app.start();
      tunnel?.start();
      if (tunnel) every(d.heartbeatMs, d.heartbeatMs, heartbeat);
      if (d.autoUpdate) every(d.updateEveryMs, d.firstUpdateDelayMs, updateCycle);
    },
    stop: shutdown,
    /** Para os testes e para o aviso de início. */
    updateNow: updateCycle,
    get tunnelUrl() {
      return tunnelUrl;
    },
  };
}

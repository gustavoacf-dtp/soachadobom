import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { ManagedProcess, runCommand, type Run, type RunResult } from '../src/pc/managed.ts';
import { createSupervisor, RESTART_CODE, type SupervisorDeps } from '../src/pc/supervisor.ts';
import { checkPanelViaWorker, extractTunnelUrl, findCloudflared, registerOrigin } from '../src/pc/tunnel.ts';
import { applyUpdate, checkForUpdate, loadBlocked, needsInstall, rollback, saveBlocked, touchesSupervisor } from '../src/pc/updater.ts';

// ---------- apoio ----------
/** Processo de mentira: tem pid, saída e eventos como um ChildProcess. */
function fakeChild() {
  const c: any = new EventEmitter();
  c.pid = 4242;
  c.stdout = new PassThrough();
  c.stderr = new PassThrough();
  c.die = (code = 0) => c.emit('exit', code, null);
  c.say = (text: string) => c.stdout.write(`${text}\n`);
  c.kill = () => {
    queueMicrotask(() => c.die(0));
    return true;
  };
  c.send = (m: unknown) => {
    if (m === 'shutdown') queueMicrotask(() => c.die(0));
    return true;
  };
  return c;
}

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('tempo esgotado esperando a condição');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function fakeRun(handler: (args: string[]) => Partial<RunResult> | undefined) {
  const calls: string[][] = [];
  const run: Run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { code: 0, stdout: '', stderr: '', ...(handler(args) ?? {}) };
  };
  return { run, calls };
}

const gitScript = (over: Record<string, Partial<RunResult>> = {}) => (args: string[]) => {
  const base: Record<string, Partial<RunResult>> = {
    'rev-parse HEAD': { stdout: 'aaaaaaa1111\n' },
    'rev-parse origin/main': { stdout: 'bbbbbbb2222\n' },
    'rev-parse --abbrev-ref HEAD': { stdout: 'main\n' },
    'diff --name-only HEAD origin/main': { stdout: 'src/app.ts\npublic/app.js\n' },
    ...over,
  };
  return base[args.join(' ')];
};
const GIT = { git: 'git', cwd: '/repo' };

// ---------- túnel ----------
test('extractTunnelUrl acha o endereço do painel e ignora o api.trycloudflare.com', () => {
  assert.equal(extractTunnelUrl('2026-12-04T10:00:00Z INF |  https://Funny-Cat-123.trycloudflare.com  |'), 'https://funny-cat-123.trycloudflare.com');
  assert.equal(extractTunnelUrl('Post "https://api.trycloudflare.com/tunnel": EOF'), null);
  assert.equal(extractTunnelUrl('falhou em https://api.trycloudflare.com e abriu https://abc-def.trycloudflare.com'), 'https://abc-def.trycloudflare.com');
  assert.equal(extractTunnelUrl('nada de endereço aqui'), null);
  assert.equal(extractTunnelUrl('https://evil.com/x.trycloudflare.com'), null);
});

test('findCloudflared: variável, pasta de ferramentas do usuário, depois o PATH', () => {
  assert.equal(findCloudflared({ CLOUDFLARED_PATH: 'D:\\x\\cf.exe' }, () => false), 'D:\\x\\cf.exe');
  const doUsuario = path.join('C:\\Users\\g', 'tools', 'cloudflared', 'cloudflared.exe');
  assert.equal(findCloudflared({ USERPROFILE: 'C:\\Users\\g' }, (p) => p === doUsuario), doUsuario);
  assert.equal(findCloudflared({ USERPROFILE: 'C:\\Users\\g' }, () => false), 'cloudflared');
  assert.equal(findCloudflared({}, () => true), 'cloudflared');
});

test('registerOrigin envia o segredo e traduz os erros mais comuns', async () => {
  const seen: { url: string; init: any }[] = [];
  const answer = (status: number) => async (url: string, init?: RequestInit) => {
    seen.push({ url, init });
    return new Response('', { status });
  };
  await registerOrigin('https://w.workers.dev/', 'segredo', 'https://a.trycloudflare.com', answer(200));
  assert.equal(seen[0].url, 'https://w.workers.dev/__register');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.authorization, 'Bearer segredo');
  assert.deepEqual(JSON.parse(seen[0].init.body), { url: 'https://a.trycloudflare.com' });

  await assert.rejects(registerOrigin('https://w.workers.dev', 's', 'https://a.trycloudflare.com', answer(401)), /TUNNEL_SECRET/);
  await assert.rejects(registerOrigin('https://w.workers.dev', 's', 'https://a.trycloudflare.com', answer(404)), /TUNNEL_WORKER_URL/);
  await assert.rejects(registerOrigin('https://w.workers.dev', 's', 'https://a.trycloudflare.com', answer(500)), /500/);
});

test('checkPanelViaWorker: 401 é o resultado certo; os demais viram diagnósticos', async () => {
  const res = (status: number, body = '') => async () => new Response(body, { status });
  assert.equal(await checkPanelViaWorker('https://w.workers.dev', res(401)), 'ok');
  assert.equal(await checkPanelViaWorker('https://w.workers.dev', res(403)), 'secret-mismatch');
  assert.equal(await checkPanelViaWorker('https://w.workers.dev', res(503, JSON.stringify({ error: 'O computador está desligado.' }))), 'offline');
  assert.equal(await checkPanelViaWorker('https://w.workers.dev', res(503, JSON.stringify({ error: 'falta o TUNNEL_SECRET' }))), 'not-configured');
  assert.equal(await checkPanelViaWorker('https://w.workers.dev', res(500)), 'unreachable');
  assert.equal(await checkPanelViaWorker('https://w.workers.dev', async () => Promise.reject(new Error('sem rede'))), 'unreachable');
});

// ---------- atualização ----------
test('checkForUpdate: sem novidade, com novidade e a lista de arquivos', async () => {
  const igual = fakeRun(gitScript({ 'rev-parse origin/main': { stdout: 'aaaaaaa1111\n' } }));
  assert.deepEqual(await checkForUpdate(igual.run, GIT), { status: 'current' });

  const nova = fakeRun(gitScript());
  const r = await checkForUpdate(nova.run, GIT);
  assert.equal(r.status, 'available');
  if (r.status === 'available') assert.deepEqual(r.plan, { from: 'aaaaaaa1111', to: 'bbbbbbb2222', files: ['src/app.ts', 'public/app.js'] });
  assert.deepEqual(nova.calls[0], ['git', 'fetch', '--quiet', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  assert.ok(!nova.calls.some((c) => c[1] === 'merge' || c[1] === 'reset'), 'checar não muda nada');
});

test('checkForUpdate: adia quando não é seguro avançar, e erra com clareza se o GitHub não responde', async () => {
  const skip = async (over: Record<string, Partial<RunResult>>, blocked?: string[]) => (await checkForUpdate(fakeRun(gitScript(over)).run, { ...GIT, blocked })) as any;

  assert.match((await skip({ 'status --porcelain --untracked-files=no': { stdout: ' M src/app.ts\n' } })).reason, /alterações locais/);
  assert.match((await skip({ 'merge-base --is-ancestor HEAD origin/main': { code: 1 } })).reason, /commits/);
  assert.match((await skip({ 'rev-parse --abbrev-ref HEAD': { stdout: 'minha-branch\n' } })).reason, /minha-branch/);
  assert.match((await skip({}, ['bbbbbbb2222'])).reason, /já falhou/);

  const sem = await checkForUpdate(fakeRun((a) => (a[0] === 'fetch' ? { code: 128, stderr: 'fatal: sem rede\n' } : undefined)).run, GIT);
  assert.equal(sem.status, 'error');
  assert.match((sem as any).message, /sem rede/);
});

test('applyUpdate só avança (fast-forward) e rollback volta ao commit anterior', async () => {
  const plan = { from: 'aaa', to: 'bbb', files: [] };
  const a = fakeRun(() => undefined);
  assert.deepEqual(await applyUpdate(a.run, GIT, plan), { ok: true });
  assert.deepEqual(a.calls[0], ['git', 'merge', '--ff-only', 'bbb']);

  const ruim = fakeRun(() => ({ code: 1, stderr: 'fatal: Not possible to fast-forward\n' }));
  const r = await applyUpdate(ruim.run, GIT, plan);
  assert.equal(r.ok, false);

  const b = fakeRun(() => undefined);
  assert.equal(await rollback(b.run, GIT, 'aaa'), true);
  assert.deepEqual(b.calls[0], ['git', 'reset', '--hard', 'aaa']);
});

test('needsInstall e touchesSupervisor olham os arquivos certos', () => {
  assert.equal(needsInstall(['src/app.ts']), false);
  assert.equal(needsInstall(['src/app.ts', 'package-lock.json']), true);
  assert.equal(needsInstall(['patches/baileys.patch']), true);
  assert.equal(touchesSupervisor(['public/app.js', 'worker/index.js']), false);
  assert.equal(touchesSupervisor(['src/pc/updater.ts']), true);
  assert.equal(touchesSupervisor(['scripts/iniciar.cmd']), true);
  assert.equal(touchesSupervisor(['src/config.ts']), true);
});

test('lista de versões defeituosas: guarda, lê e tolera arquivo ausente ou estragado', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sab-'));
  const file = path.join(dir, 'bloqueado.json');
  assert.deepEqual(loadBlocked(file), []);
  saveBlocked(file, ['a', 'b']);
  assert.deepEqual(loadBlocked(file), ['a', 'b']);
  fs.writeFileSync(file, '{estragado');
  assert.deepEqual(loadBlocked(file), []);
  fs.rmSync(dir, { recursive: true });
});

// ---------- processos ----------
test('runCommand: devolve código e saída, e nunca lança', async () => {
  const ok = await runCommand(process.execPath, ['-e', 'console.log("oi"); console.error("aviso")']);
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /oi/);
  assert.match(ok.stderr, /aviso/);
  assert.equal((await runCommand(process.execPath, ['-e', 'process.exit(3)'])).code, 3);
  assert.equal((await runCommand('programa-que-nao-existe-xyz', [])).code, -1);
});

test('ManagedProcess: entrega linhas inteiras, sobe de novo ao cair e para de vez no stop', async () => {
  const children: any[] = [];
  const lines: string[] = [];
  const exits: number[] = [];
  const m = new ManagedProcess({
    name: 'teste',
    spawn: () => {
      const c = fakeChild();
      children.push(c);
      return c;
    },
    log: () => {},
    onLine: (l) => lines.push(l),
    onExit: ({ code }) => exits.push(code ?? -1),
    minBackoffMs: 20,
    maxBackoffMs: 40,
  });
  m.start();
  assert.equal(children.length, 1);
  children[0].stdout.write('primeira linha\nsegunda ');
  children[0].stderr.write('erro inteiro\n');
  children[0].stdout.write('metade\n');
  await waitFor(() => lines.length === 3);
  assert.deepEqual([...lines].sort(), ['erro inteiro', 'primeira linha', 'segunda metade']);

  children[0].die(1);
  await waitFor(() => children.length === 2);
  assert.deepEqual(exits, [1]);
  assert.equal(m.running, true);

  await m.stop();
  assert.equal(m.running, false);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(children.length, 2, 'depois do stop não sobe mais');
});

test('ManagedProcess: programa que nem inicia é tentado de novo com espera', async () => {
  let tries = 0;
  const m = new ManagedProcess({
    name: 'ausente',
    spawn: () => {
      tries++;
      const c = fakeChild();
      c.pid = undefined;
      queueMicrotask(() => c.emit('error', new Error('spawn ENOENT')));
      return c;
    },
    log: () => {},
    minBackoffMs: 10,
    maxBackoffMs: 20,
  });
  m.start();
  await waitFor(() => tries >= 3);
  await m.stop();
});

// ---------- supervisor ----------
function setup(overrides: Partial<SupervisorDeps> = {}, git: Record<string, Partial<RunResult>> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sab-sup-'));
  const apps: any[] = [];
  const tunnels: any[] = [];
  const registered: { url: string; auth: string }[] = [];
  const logs: string[] = [];
  const exits: number[] = [];
  const installs: number[] = [];
  const g = fakeRun(gitScript(git));
  const deps: SupervisorDeps = {
    port: 3000,
    workerUrl: 'https://painel.workers.dev',
    tunnelSecret: 'segredo',
    autoUpdate: true,
    updateEveryMs: 3_600_000,
    firstUpdateDelayMs: 3_600_000,
    heartbeatMs: 3_600_000,
    stableAfterMs: 60_000,
    retryMs: 10,
    spawnApp: () => {
      const c = fakeChild();
      apps.push(c);
      return c;
    },
    spawnTunnel: () => {
      const c = fakeChild();
      tunnels.push(c);
      return c;
    },
    git: GIT,
    run: g.run,
    npmInstall: async () => {
      installs.push(Date.now());
      return { code: 0, stdout: '', stderr: '' };
    },
    fetchFn: (async (url: string, init?: RequestInit) => {
      if (url.endsWith('/__register')) {
        registered.push({ url: JSON.parse(String(init?.body)).url, auth: (init?.headers as any).authorization });
        return new Response('{}', { status: 200 });
      }
      if (url.endsWith('/api/state')) return new Response('', { status: 401 });
      return new Response('{"ok":true}', { status: 200 }); // /healthz local
    }) as any,
    blockedFile: path.join(dir, 'bloqueado.json'),
    log: (m) => logs.push(m),
    exit: (code) => exits.push(code),
    ...overrides,
  };
  return { sup: createSupervisor(deps), deps, apps, tunnels, registered, logs, exits, installs, git: g, dir };
}

test('supervisor: sobe o app e o túnel e registra o endereço do túnel no Worker', async () => {
  const t = setup();
  t.sup.start();
  assert.equal(t.apps.length, 1);
  assert.equal(t.tunnels.length, 1);

  t.tunnels[0].say('INF Requesting new quick Tunnel on https://api.trycloudflare.com ...');
  t.tunnels[0].say('INF |  https://um-dois-tres.trycloudflare.com  |');
  await waitFor(() => t.registered.length === 1);
  assert.deepEqual(t.registered[0], { url: 'https://um-dois-tres.trycloudflare.com', auth: 'Bearer segredo' });
  assert.equal(t.sup.tunnelUrl, 'https://um-dois-tres.trycloudflare.com');
  await waitFor(() => t.logs.some((l) => /Pronto: o painel responde/.test(l)));

  // O túnel caiu e voltou com outro endereço: registra o novo.
  t.tunnels[0].die(1);
  await waitFor(() => t.tunnels.length === 2, 3000);
  t.tunnels[1].say('INF |  https://quatro-cinco.trycloudflare.com  |');
  await waitFor(() => t.registered.length === 2);
  assert.equal(t.registered[1].url, 'https://quatro-cinco.trycloudflare.com');

  await t.sup.stop();
  assert.equal(t.apps.length, 1, 'depois do stop, nada sobe de novo');
});

test('supervisor: sem TUNNEL_WORKER_URL roda só o app', async () => {
  const t = setup({ workerUrl: '' });
  t.sup.start();
  assert.equal(t.apps.length, 1);
  assert.equal(t.tunnels.length, 0);
  await t.sup.stop();
});

test('supervisor: registro que falha é repetido até o Worker aceitar', async () => {
  let n = 0;
  const t = setup({
    fetchFn: (async (url: string) => {
      if (url.endsWith('/__register')) return new Response('', { status: ++n < 3 ? 500 : 200 });
      return new Response('', { status: 401 });
    }) as any,
  });
  t.sup.start();
  t.tunnels[0].say('|  https://a-b.trycloudflare.com  |');
  await waitFor(() => t.logs.some((l) => /enviado ao Worker/.test(l)), 3000);
  assert.equal(n, 3);
  assert.ok(t.logs.some((l) => /respondeu 500/.test(l)));
  await t.sup.stop();
});

test('supervisor: atualização — para o app, avança o git, sobe o app de novo', async () => {
  const t = setup({ workerUrl: '' });
  t.sup.start();
  await t.sup.updateNow();
  assert.equal(t.apps.length, 2, 'o app subiu de novo');
  assert.ok(t.git.calls.some((c) => c.join(' ') === 'git merge --ff-only bbbbbbb2222'));
  assert.equal(t.installs.length, 0, 'sem mudança de dependências, sem npm ci');
  assert.deepEqual(t.exits, []);
  await t.sup.stop();
});

test('supervisor: mudou package-lock.json → roda npm ci com o app parado', async () => {
  const t = setup({ workerUrl: '' }, { 'diff --name-only HEAD origin/main': { stdout: 'package-lock.json\nsrc/app.ts\n' } });
  t.sup.start();
  const first = t.apps[0];
  let appStoppedWhenInstalling = false;
  t.deps.npmInstall = async () => {
    appStoppedWhenInstalling = first.listenerCount('exit') > 0 && t.apps.length === 1;
    t.installs.push(1);
    return { code: 0, stdout: '', stderr: '' };
  };
  await t.sup.updateNow();
  assert.equal(t.installs.length, 1);
  assert.equal(appStoppedWhenInstalling, true, 'o app novo só sobe depois do npm ci');
  assert.equal(t.apps.length, 2);
  await t.sup.stop();
});

test('supervisor: se o app novo cai logo ao iniciar, volta para a versão anterior e marca a nova como ruim', async () => {
  const t = setup({ workerUrl: '' }, { 'diff --name-only HEAD origin/main': { stdout: 'package-lock.json\n' } });
  t.sup.start();
  await t.sup.updateNow();
  assert.equal(t.apps.length, 2);
  assert.equal(t.installs.length, 1);

  t.apps[1].die(1); // a versão nova não subiu
  await waitFor(() => t.apps.length === 3);
  assert.ok(t.git.calls.some((c) => c.join(' ') === 'git reset --hard aaaaaaa1111'), 'voltou ao commit anterior');
  assert.equal(t.installs.length, 2, 'reinstalou as dependências da versão antiga');
  assert.deepEqual(loadBlocked(t.deps.blockedFile), ['bbbbbbb2222']);
  assert.ok(t.logs.some((l) => /caiu logo ao iniciar/.test(l)));

  // A versão marcada como ruim não é tentada de novo.
  const antes = t.git.calls.length;
  await t.sup.updateNow();
  assert.equal(t.apps.length, 3);
  assert.ok(t.logs.some((l) => /já falhou/.test(l)));
  assert.ok(!t.git.calls.slice(antes).some((c) => c[1] === 'merge'));
  await t.sup.stop();
});

test('supervisor: app que cai depois de estável não desfaz a atualização', async () => {
  const t = setup({ workerUrl: '', stableAfterMs: 30 }, {});
  t.sup.start();
  await t.sup.updateNow();
  await new Promise((r) => setTimeout(r, 80));
  t.apps[1].die(1);
  await waitFor(() => t.apps.length === 3, 3000);
  assert.ok(!t.git.calls.some((c) => c[1] === 'reset'), 'queda comum não desfaz a atualização');
  await t.sup.stop();
});

test('supervisor: npm ci que falha desfaz a atualização', async () => {
  const t = setup(
    { workerUrl: '', npmInstall: async () => ({ code: 1, stdout: '', stderr: 'erro' }) },
    { 'diff --name-only HEAD origin/main': { stdout: 'package.json\n' } },
  );
  t.sup.start();
  await t.sup.updateNow();
  assert.ok(t.git.calls.some((c) => c.join(' ') === 'git reset --hard aaaaaaa1111'));
  assert.deepEqual(loadBlocked(t.deps.blockedFile), ['bbbbbbb2222']);
  assert.equal(t.apps.length, 2, 'o app volta a subir (na versão antiga)');
  await t.sup.stop();
});

test('supervisor: atualização do próprio supervisor para tudo e sai com o código de reinício', async () => {
  const t = setup({}, { 'diff --name-only HEAD origin/main': { stdout: 'src/pc/supervisor.ts\n' } });
  t.sup.start();
  await t.sup.updateNow();
  assert.deepEqual(t.exits, [RESTART_CODE]);
  assert.equal(t.apps.length, 1, 'o app não sobe de novo aqui: quem reinicia é o iniciar.cmd');
});

test('supervisor: alterações locais não salvas adiam a atualização sem derrubar o app', async () => {
  const t = setup({ workerUrl: '' }, { 'status --porcelain --untracked-files=no': { stdout: ' M src/app.ts\n' } });
  t.sup.start();
  await t.sup.updateNow();
  assert.equal(t.apps.length, 1, 'o app seguiu rodando');
  assert.ok(!t.git.calls.some((c) => c[1] === 'merge'));
  assert.ok(t.logs.some((l) => /adiada.*alterações locais/.test(l)));
  await t.sup.updateNow();
  assert.equal(t.logs.filter((l) => /adiada/.test(l)).length, 1, 'o aviso não se repete a cada checagem');
  await t.sup.stop();
});

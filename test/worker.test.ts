import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorker, Registry, sameSecret } from '../worker/index.js';

const SEGREDO = 'segredo-do-tunel-de-teste';
const TUNEL_A = 'https://aaa-bbb-ccc.trycloudflare.com';
const TUNEL_B = 'https://ddd-eee-fff.trycloudflare.com';

/** Cloudflare de mentira: um Durable Object "Registry" com disco em memória e contagem de leituras. */
function fakeEnv(secret: string | undefined = SEGREDO) {
  const storage = new Map<string, unknown>();
  const registry = new Registry({ storage: { get: async (k: string) => storage.get(k), put: async (k: string, v: unknown) => void storage.set(k, v) } });
  const calls = { reads: 0 };
  const env: any = {
    TUNNEL_SECRET: secret,
    REGISTRY: {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: (url: string, init?: RequestInit) => {
          if (!init?.method || init.method === 'GET') calls.reads++;
          return registry.fetch(new Request(url, init));
        },
      }),
    },
  };
  return { env, calls, storage };
}

type Seen = { url: string; method: string; headers: Headers; body: string };

/** fetch de mentira para o túnel: guarda o que recebeu e responde com `answer`. */
function fakeTunnel(answer: (url: string) => Response | Error) {
  const seen: Seen[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    const body = init.body ? await new Response(init.body as BodyInit).text() : '';
    seen.push({ url, method: String(init.method), headers: new Headers(init.headers), body });
    const r = answer(url);
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetchFn, seen };
}

const register = (worker: any, env: any, url: string, token = SEGREDO) =>
  worker.fetch(new Request('https://painel.workers.dev/__register', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ url }) }), env);

test('sameSecret: igual confere; vazio, ausente ou diferente não', async () => {
  assert.equal(await sameSecret('abc', 'abc'), true);
  assert.equal(await sameSecret('abd', 'abc'), false);
  assert.equal(await sameSecret('abc', ''), false);
  assert.equal(await sameSecret('', ''), false);
  assert.equal(await sameSecret(undefined, 'abc'), false);
});

test('registro: só com o segredo, só endereço trycloudflare.com, só POST', async () => {
  const { env, storage } = fakeEnv();
  const worker = createWorker({ fetchFn: async () => new Response('x') });

  assert.equal((await register(worker, env, TUNEL_A, 'errado')).status, 401);
  assert.equal((await worker.fetch(new Request('https://painel.workers.dev/__register', { method: 'POST', body: JSON.stringify({ url: TUNEL_A }) }), env)).status, 401, 'sem cabeçalho');
  assert.equal((await worker.fetch(new Request('https://painel.workers.dev/__register'), env)).status, 405);
  assert.equal(storage.size, 0);

  for (const ruim of ['http://aaa.trycloudflare.com', 'https://evil.com', 'https://aaa.trycloudflare.com.evil.com', 'https://evil.com/.trycloudflare.com', 'https://aaa.trycloudflare.com/caminho', '']) {
    assert.equal((await register(worker, env, ruim)).status, 400, `recusa ${ruim}`);
  }
  assert.equal(storage.size, 0);

  const ok = await register(worker, env, TUNEL_A + '/');
  assert.equal(ok.status, 200);
  assert.deepEqual((storage.get('origin') as any).url, TUNEL_A, 'guarda sem a barra final');
});

test('sem TUNNEL_SECRET no Worker ou sem registro do PC: página de "não configurado", nunca o painel', async () => {
  const { fetchFn, seen } = fakeTunnel(() => new Response('painel'));
  const worker = createWorker({ fetchFn });

  const semRegistro = await worker.fetch(new Request('https://painel.workers.dev/'), fakeEnv().env);
  assert.equal(semRegistro.status, 503);
  assert.match(await semRegistro.text(), /ainda não configurado/);

  const semSegredo = fakeEnv(undefined);
  const r = await worker.fetch(new Request('https://painel.workers.dev/api/state'), semSegredo.env);
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /TUNNEL_SECRET/);
  assert.equal(seen.length, 0, 'nada foi repassado');
});

test('proxy: repassa caminho, consulta, método e corpo, e troca os cabeçalhos de confiança', async () => {
  const { env } = fakeEnv();
  const { fetchFn, seen } = fakeTunnel(() => new Response('{"ok":true}', { status: 201, headers: { 'content-type': 'application/json', 'www-authenticate': 'Basic realm="x"' } }));
  const worker = createWorker({ fetchFn });
  await register(worker, env, TUNEL_A);

  const res = await worker.fetch(
    new Request('https://painel.workers.dev/api/queue?status=pending', {
      method: 'POST',
      body: '{"a":1}',
      headers: {
        authorization: 'Basic abc',
        'content-type': 'application/json',
        'cf-connecting-ip': '203.0.113.7',
        // tentativas de forjar o que só o Worker pode dizer:
        'x-tunnel-secret': 'forjado',
        'x-client-ip': '6.6.6.6',
        'x-forwarded-for': '6.6.6.6',
      },
    }),
    env,
  );

  assert.equal(res.status, 201);
  assert.equal(res.headers.get('www-authenticate'), 'Basic realm="x"', 'o login do painel chega ao navegador');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.deepEqual(await res.json(), { ok: true });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `${TUNEL_A}/api/queue?status=pending`);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].body, '{"a":1}');
  assert.equal(seen[0].headers.get('x-tunnel-secret'), SEGREDO, 'o segredo do visitante é descartado');
  assert.equal(seen[0].headers.get('x-client-ip'), '203.0.113.7', 'o IP vem da Cloudflare, não do visitante');
  assert.equal(seen[0].headers.get('x-forwarded-for'), null);
  assert.equal(seen[0].headers.get('cf-connecting-ip'), null);
  assert.equal(seen[0].headers.get('authorization'), 'Basic abc');
  assert.equal(seen[0].headers.get('content-type'), 'application/json');
});

test('/api/events responde 204 sem tocar no túnel (o SSE não passa por ele)', async () => {
  const { env } = fakeEnv();
  const { fetchFn, seen } = fakeTunnel(() => new Response('x'));
  const worker = createWorker({ fetchFn });
  await register(worker, env, TUNEL_A);
  const res = await worker.fetch(new Request('https://painel.workers.dev/api/events'), env);
  assert.equal(res.status, 204);
  assert.equal(seen.length, 0);
});

test('computador desligado: página amigável para o navegador, JSON com "error" para /api', async () => {
  for (const falha of [new Error('rede'), new Response('', { status: 530 }), new Response('', { status: 502 })]) {
    const { env } = fakeEnv();
    const { fetchFn } = fakeTunnel(() => falha);
    const worker = createWorker({ fetchFn });
    await register(worker, env, TUNEL_A);

    const pagina = await worker.fetch(new Request('https://painel.workers.dev/'), env);
    assert.equal(pagina.status, 503);
    assert.match(pagina.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await pagina.text(), /desligado/);

    const api = await worker.fetch(new Request('https://painel.workers.dev/api/state'), env);
    assert.equal(api.status, 503);
    assert.match((await api.json()).error, /desligado/);
  }
});

test('o túnel reiniciou: um GET tenta de novo no endereço novo; um POST não repete', async () => {
  const { env } = fakeEnv();
  const { fetchFn, seen } = fakeTunnel((url) => (url.startsWith(TUNEL_A) ? new Response('', { status: 530 }) : new Response('painel novo')));
  const worker = createWorker({ fetchFn });
  await register(worker, env, TUNEL_A);

  // O PC registra o endereço novo por outro caminho (outra instância do Worker): o cache desta ainda guarda o A.
  const outro = createWorker({ fetchFn });
  await register(outro, env, TUNEL_B);

  const get = await worker.fetch(new Request('https://painel.workers.dev/api/state'), env);
  assert.equal(get.status, 200);
  assert.equal(await get.text(), 'painel novo');
  assert.deepEqual(seen.map((s) => s.url), [`${TUNEL_A}/api/state`, `${TUNEL_B}/api/state`]);

  // Agora o cache aponta para o B; derrubamos o B e o POST falha sem tentar de novo.
  seen.length = 0;
  const { fetchFn: f2, seen: seen2 } = fakeTunnel(() => new Response('', { status: 530 }));
  const w2 = createWorker({ fetchFn: f2 });
  const post = await w2.fetch(new Request('https://painel.workers.dev/api/queue', { method: 'POST', body: '{}' }), env);
  assert.equal(post.status, 503);
  assert.equal(seen2.length, 1, 'um POST não é repetido');
});

test('o endereço do túnel fica em cache por 15 s e depois é lido de novo', async () => {
  const { env, calls } = fakeEnv();
  let agora = 1_000_000;
  const { fetchFn } = fakeTunnel(() => new Response('ok'));
  const worker = createWorker({ fetchFn, now: () => agora });
  await register(worker, env, TUNEL_A);

  const base = calls.reads;
  await worker.fetch(new Request('https://painel.workers.dev/a'), env);
  await worker.fetch(new Request('https://painel.workers.dev/b'), env);
  assert.equal(calls.reads, base, 'dentro dos 15 s não consulta o registro');
  agora += 16_000;
  await worker.fetch(new Request('https://painel.workers.dev/c'), env);
  assert.equal(calls.reads, base + 1, 'passados os 15 s, consulta de novo');
});

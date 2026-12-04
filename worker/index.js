// Porta de entrada do painel na Cloudflare (plano grátis, endereço *.workers.dev).
//
// O app roda no computador do Gustavo. O `cloudflared` abre um túnel "rápido" para ele, cujo endereço
// (https://algo.trycloudflare.com) muda a cada vez que o túnel reinicia. Este Worker:
//   1. guarda o endereço atual do túnel (o PC avisa em POST /__register, com o segredo combinado);
//   2. repassa todo o resto do tráfego para esse endereço, acrescentando o segredo (x-tunnel-secret) e o
//      IP de quem chegou (x-client-ip). O app só aceita Host de fora com o segredo certo, e ainda
//      exige a senha do painel;
//   3. mostra uma página amigável quando o computador está desligado ou o app fechado.
//
// Variável secreta (cadastre no painel da Cloudflare, "Variáveis e segredos", tipo Segredo):
//   TUNNEL_SECRET  o mesmo valor do TUNNEL_SECRET do .env do PC.

const ORIGIN_RE = /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/;
const ORIGIN_TTL_MS = 15_000;

/** Guarda o endereço do túnel. Uma instância só (idFromName('main')), com disco próprio da Cloudflare. */
export class Registry {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    if (request.method === 'PUT') {
      await this.state.storage.put('origin', await request.json());
      return new Response('ok');
    }
    return Response.json((await this.state.storage.get('origin')) ?? null);
  }
}

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** Compara segredos em tempo constante (compara os resumos SHA-256, que têm sempre o mesmo tamanho). */
export async function sameSecret(given, expected) {
  if (!expected || typeof given !== 'string') return false;
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const NOINDEX = { 'x-robots-tag': 'noindex, nofollow' };

function page(title, text, status) {
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="20"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;background:#f6f7f9;color:#1d2433;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:30rem;padding:2rem;background:#fff;border-radius:12px;box-shadow:0 2px 12px #0001}h1{font-size:1.25rem;margin:0 0 .75rem}p{margin:.5rem 0;line-height:1.5}</style></head>
<body><main><h1>${title}</h1><p>${text}</p><p><small>Esta página tenta de novo sozinha a cada 20 segundos.</small></p></main></body></html>`;
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '30', ...NOINDEX } });
}

function failure(request, status, title, text) {
  if (new URL(request.url).pathname.startsWith('/api/')) {
    return Response.json({ error: text }, { status, headers: { 'cache-control': 'no-store', ...NOINDEX } });
  }
  return page(title, text, status);
}

const OFFLINE = ['Painel fora do ar', 'O computador do painel está desligado, sem internet ou o aplicativo está fechado. Quando ele voltar, o painel volta sozinho.'];
const NOT_SET = ['Painel ainda não configurado', 'O Worker não recebeu o segredo do túnel (TUNNEL_SECRET) ou o computador ainda não se registrou.'];

/**
 * Cria o Worker. `fetchFn` e `now` existem para os testes; na Cloudflare valem os padrões.
 */
export function createWorker({ fetchFn = (...args) => fetch(...args), now = () => Date.now() } = {}) {
  let cached = null; // { url, at }: guarda o endereço por alguns segundos para não consultar o disco a cada pedido

  const stub = (env) => env.REGISTRY.get(env.REGISTRY.idFromName('main'));

  async function readOrigin(env, fresh = false) {
    if (!fresh && cached && now() - cached.at < ORIGIN_TTL_MS) return cached.url;
    const res = await stub(env).fetch('https://registry/');
    const saved = await res.json();
    const url = saved?.url ?? null;
    cached = url ? { url, at: now() } : null;
    return url;
  }

  async function register(request, env) {
    const header = request.headers.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!(await sameSecret(token, env.TUNNEL_SECRET ?? ''))) return new Response('Não autorizado', { status: 401 });
    let url = '';
    try {
      url = String((await request.json())?.url ?? '').replace(/\/+$/, '');
    } catch {
      /* corpo inválido */
    }
    if (!ORIGIN_RE.test(url)) return Response.json({ error: 'Endereço do túnel inválido.' }, { status: 400 });
    await stub(env).fetch('https://registry/', { method: 'PUT', body: JSON.stringify({ url, at: now() }) });
    cached = { url, at: now() };
    return Response.json({ ok: true });
  }

  function forward(request, origin, env, clientIp, body) {
    const incoming = new URL(request.url);
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (name.startsWith('cf-') || name.startsWith('x-forwarded-') || name === 'host') headers.delete(name);
    }
    // Estes dois são sempre nossos: o que o visitante mandar com esses nomes é descartado.
    headers.set('x-tunnel-secret', env.TUNNEL_SECRET);
    headers.set('x-client-ip', clientIp);
    return fetchFn(origin + incoming.pathname + incoming.search, { method: request.method, headers, body, redirect: 'manual' });
  }

  /** O túnel respondeu como "ninguém em casa": a Cloudflare dá 530; o cloudflared dá 502 se o app caiu. */
  const isOffline = (res) => res.status === 530 || res.status === 502;

  async function proxy(request, env) {
    const [offlineTitle, offlineText] = OFFLINE;
    if (!env.TUNNEL_SECRET) return failure(request, 503, NOT_SET[0], NOT_SET[1]);
    let origin = await readOrigin(env);
    if (!origin) return failure(request, 503, NOT_SET[0], NOT_SET[1]);

    const clientIp = request.headers.get('cf-connecting-ip') ?? 'desconhecido';
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    // Só dá para tentar de novo quando não há corpo (o corpo de um pedido só pode ser lido uma vez).
    const body = hasBody ? request.body : undefined;

    let res = null;
    try {
      res = await forward(request, origin, env, clientIp, body);
    } catch {
      res = null;
    }
    if ((res === null || isOffline(res)) && !hasBody) {
      // Talvez o túnel tenha reiniciado e o PC já tenha avisado o endereço novo.
      const fresh = await readOrigin(env, true);
      if (fresh && fresh !== origin) {
        origin = fresh;
        try {
          res = await forward(request, origin, env, clientIp, undefined);
        } catch {
          res = null;
        }
      }
    }
    if (res === null || isOffline(res)) {
      cached = null; // da próxima vez, confere o endereço de novo
      return failure(request, 503, offlineTitle, offlineText);
    }
    const out = new Response(res.body, res);
    out.headers.set('x-robots-tag', NOINDEX['x-robots-tag']);
    return out;
  }

  return {
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (pathname === '/__register') {
        return request.method === 'POST' ? register(request, env) : new Response('Método não permitido', { status: 405 });
      }
      // O SSE não passa pelo túnel rápido: respondendo 204, o navegador desiste e o painel consulta de tempos em tempos.
      if (pathname === '/api/events') return new Response(null, { status: 204, headers: NOINDEX });
      return proxy(request, env);
    },
  };
}

export default createWorker();

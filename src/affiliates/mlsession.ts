import { hostIs } from './shared.ts';
import { AffiliateError, type ConvertContext } from './types.ts';

/**
 * Link curto (meli.la) criado pela sua sessão de afiliado, igual à barra "Afiliados" do Mercado Livre.
 *
 * Não existe API oficial para isso. A barra chama dois endereços internos, que aqui são repetidos:
 *   GET  /affiliate-program/api/v2/stripe/user/tags   -> etiquetas da conta (e entrega o cookie _csrf)
 *   POST /affiliate-program/api/v2/stripe/user/links  -> { url, tag } => { short_url, long_url, title, ... }
 * A autenticação é o cookie `ssid` (o "token" das configurações). Se o Mercado Livre mudar esses
 * endereços ou a sessão expirar, o conversor volta sozinho para o link longo (matt_word/matt_tool).
 */

const BASE = 'https://www.mercadolivre.com.br';
const API = `${BASE}/affiliate-program/api/v2/stripe/user`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const SESSION_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_GAP_MS = 1200;

export type MlFailure = 'expired' | 'rejected' | 'unavailable';

/** Falha ao criar o link pela sessão. O conversor trata como "use o link longo". */
export class MlSessionError extends AffiliateError {
  kind: MlFailure;
  constructor(kind: MlFailure, message: string) {
    super(message);
    this.name = 'MlSessionError';
    this.kind = kind;
  }
}

export interface MlLink {
  id: string;
  shortUrl: string;
  longUrl: string | null;
  title: string | null;
}

interface Session {
  jar: Map<string, string>;
  csrf: string;
  tags: string[];
  at: number;
}

interface State {
  session: Session | null;
  /** Fila: só um pedido por vez, para não martelar o servidor durante um lote. */
  queue: Promise<unknown>;
  lastPostAt: number;
}

/** O "token" pode ser o cookie em base64, o cookie inteiro (`ssid=...`) ou só o valor do ssid. */
export function parseSessionCookie(token: string): Map<string, string> {
  const raw = (token ?? '').trim();
  const jar = new Map<string, string>();
  if (!raw) return jar;
  let text = raw;
  if (!raw.includes(';')) {
    const decoded = Buffer.from(raw, 'base64').toString('utf8');
    if (/^[\w.-]+=[\x21-\x7e]+$/.test(decoded)) text = decoded;
  }
  if (!/^[\w.-]+=/.test(text)) {
    // só o valor do ssid
    jar.set('ssid', raw);
    return jar;
  }
  for (const part of text.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return jar;
}

function absorbCookies(jar: Map<string, string>, res: Response): void {
  for (const line of res.headers.getSetCookie?.() ?? []) {
    const pair = line.split(';')[0];
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}

const cookieHeader = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/** O endereço que a barra manda: o do produto, sem parâmetros de busca nem fragmento. */
export function normalizeProductUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new MlSessionError('rejected', 'link inválido');
  }
  if (!hostIs(u.hostname, 'mercadolivre.com.br', 'mercadolivre.com')) throw new MlSessionError('rejected', 'não é um endereço do Mercado Livre');
  if (u.pathname.startsWith('/social/') || hostIs(u.hostname, 'meli.la')) throw new MlSessionError('rejected', 'o link já é de afiliado');
  u.search = '';
  u.hash = '';
  return u.toString();
}

function getState(ctx: ConvertContext): State {
  let state = ctx.cache.get('ml-session') as State | undefined;
  if (!state) {
    state = { session: null, queue: Promise.resolve(), lastPostAt: 0 };
    ctx.cache.set('ml-session', state);
  }
  return state;
}

async function startSession(ctx: ConvertContext, seed: Map<string, string>): Promise<Session> {
  const jar = new Map(seed);
  let res: Response;
  try {
    res = await ctx.fetchFn(`${API}/tags`, {
      redirect: 'manual',
      headers: { cookie: cookieHeader(jar), accept: 'application/json, text/plain, */*', 'user-agent': UA, referer: `${BASE}/` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw new MlSessionError('unavailable', `sem resposta do Mercado Livre (${(e as Error).message})`);
  }
  absorbCookies(jar, res);
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
    throw new MlSessionError('expired', 'a sessão do Mercado Livre expirou: atualize o token nas configurações');
  }
  if (!res.ok) throw new MlSessionError('unavailable', `o Mercado Livre respondeu HTTP ${res.status}`);

  const body: any = await res.json().catch(() => null);
  if (!Array.isArray(body?.tags)) throw new MlSessionError('unavailable', 'resposta inesperada do Mercado Livre (lista de etiquetas)');
  const tags: string[] = body.tags.map((t: any) => String(t?.tag ?? '')).filter(Boolean);
  if (!tags.length) throw new MlSessionError('expired', 'a conta não devolveu etiquetas: a sessão deve ter expirado');

  const csrfCookie = jar.get('_csrf');
  if (!csrfCookie) throw new MlSessionError('unavailable', 'o Mercado Livre não entregou o token CSRF');
  let csrf = csrfCookie;
  try {
    csrf = decodeURIComponent(csrfCookie);
  } catch {
    // mantém como veio
  }
  return { jar, csrf, tags, at: Date.now() };
}

async function enqueue<T>(state: State, job: () => Promise<T>): Promise<T> {
  const run = state.queue.then(job, job);
  state.queue = run.catch(() => {});
  return run;
}

/**
 * Busca de produtos da Central de Afiliados (a caixa "Procurar" de /afiliados/hub), com a mesma sessão do link:
 *   POST /affiliate-program/api/hub/search  { search, sort, filters, offset }  => { polycard_client_model: { polycards }, next_offset }
 * Diferente das páginas públicas de lista do Mercado Livre (que mandam leituras automáticas para um captcha),
 * esta é a API da própria área de afiliado, aberta a quem tem a sessão. É interna e sem documentação: pode mudar.
 * Passa pela mesma fila do link (um pedido por vez, com pausa).
 */
export async function mlHubSearch(ctx: ConvertContext, term: string, offset: number): Promise<any> {
  const seed = parseSessionCookie(ctx.settings.ml.token);
  if (!seed.size) throw new MlSessionError('expired', 'token da sessão não configurado');
  const state = getState(ctx);

  return enqueue(state, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!state.session || attempt > 0 || Date.now() - state.session.at > SESSION_TTL_MS) {
        state.session = await startSession(ctx, seed);
      }
      const session = state.session;
      const wait = state.lastPostAt + (ctx.mlGapMs ?? DEFAULT_GAP_MS) - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));

      let res: Response;
      try {
        res = await ctx.fetchFn(`${BASE}/affiliate-program/api/hub/search?is_affiliate=true&device=desktop`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            cookie: cookieHeader(session.jar),
            accept: 'application/json, text/plain, */*',
            'content-type': 'application/json',
            'x-csrf-token': session.csrf,
            'x-custom-origin': BASE,
            'user-agent': UA,
            referer: `${BASE}/afiliados/hub`,
            origin: BASE,
          },
          body: JSON.stringify({ search: term, sort: 'relevance', filters: [], offset }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (e) {
        throw new MlSessionError('unavailable', `sem resposta do Mercado Livre (${(e as Error).message})`);
      }
      state.lastPostAt = Date.now();
      absorbCookies(session.jar, res);

      if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
        state.session = null;
        if (attempt === 0) continue;
        throw new MlSessionError('expired', 'a sessão do Mercado Livre expirou ou a conta pediu verificação: atualize o token nas configurações');
      }
      const body: any = await res.json().catch(() => null);
      if (!res.ok) throw new MlSessionError(res.status >= 500 ? 'unavailable' : 'rejected', `o Mercado Livre recusou a busca: ${body?.error?.message ?? body?.message ?? `HTTP ${res.status}`}`);
      // Busca sem resultado vem como { polycard_client_model: {} }, sem a lista: é resposta válida, só vazia.
      const model = body?.polycard_client_model;
      if (!model || typeof model !== 'object' || (model.polycards !== undefined && !Array.isArray(model.polycards))) {
        throw new MlSessionError('unavailable', 'resposta inesperada do Mercado Livre (lista de produtos)');
      }
      return body;
    }
    throw new MlSessionError('expired', 'não consegui renovar a sessão do Mercado Livre');
  });
}

/** Cria (ou recupera: o pedido é idempotente por produto e etiqueta) o link meli.la do produto. */
export async function createMeliLaLink(rawUrl: string, ctx: ConvertContext): Promise<MlLink> {
  const { token, tag } = ctx.settings.ml;
  const seed = parseSessionCookie(token);
  if (!seed.size) throw new MlSessionError('expired', 'token da sessão não configurado');
  const url = normalizeProductUrl(rawUrl);
  const state = getState(ctx);

  return enqueue(state, async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!state.session || attempt > 0 || Date.now() - state.session.at > SESSION_TTL_MS) {
        state.session = await startSession(ctx, seed);
      }
      const session = state.session;
      if (!session.tags.includes(tag)) {
        throw new MlSessionError('rejected', `a etiqueta "${tag}" não existe nesta conta (disponíveis: ${session.tags.join(', ')})`);
      }

      const wait = state.lastPostAt + (ctx.mlGapMs ?? DEFAULT_GAP_MS) - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));

      let res: Response;
      try {
        res = await ctx.fetchFn(`${API}/links`, {
          method: 'POST',
          redirect: 'manual',
          headers: {
            cookie: cookieHeader(session.jar),
            accept: 'application/json, text/plain, */*',
            'content-type': 'application/json',
            'x-csrf-token': session.csrf,
            'user-agent': UA,
            referer: `${BASE}/`,
            origin: BASE,
          },
          body: JSON.stringify({ url, tag }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (e) {
        throw new MlSessionError('unavailable', `sem resposta do Mercado Livre (${(e as Error).message})`);
      }
      state.lastPostAt = Date.now();
      absorbCookies(session.jar, res);

      if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
        state.session = null; // pode ser só o CSRF velho: refaz a sessão e tenta mais uma vez
        if (attempt === 0) continue;
        throw new MlSessionError('expired', 'a sessão do Mercado Livre expirou: atualize o token nas configurações');
      }

      const body: any = await res.json().catch(() => null);
      if (!res.ok) {
        const why = body?.error?.message ?? body?.message ?? `HTTP ${res.status}`;
        throw new MlSessionError(res.status >= 500 ? 'unavailable' : 'rejected', `o Mercado Livre recusou o link: ${why}`);
      }
      if (!body?.short_url) throw new MlSessionError('unavailable', 'resposta do Mercado Livre sem o link curto');
      return {
        id: String(body.id ?? ''),
        shortUrl: String(body.short_url),
        longUrl: body.long_url ? String(body.long_url) : null,
        title: body.title ? String(body.title) : null,
      };
    }
    throw new MlSessionError('expired', 'não consegui renovar a sessão do Mercado Livre');
  });
}

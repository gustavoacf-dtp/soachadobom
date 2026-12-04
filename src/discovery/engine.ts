import { convertLink, type ConvertContext } from '../affiliates/index.ts';
import { ALL_ID } from '../categories.ts';
import type { Db } from '../db.ts';
import { defaultHeadline } from '../products/caption.ts';
import { countsByStatus, insertItem, wasQueuedSince } from '../repo.ts';
import { APP_TZ } from '../config.ts';
import { StoreBlockedError } from './http.ts';
import { buildExclude, judge, score, type Rejection } from './judge.ts';
import { withRetry } from './shopee.ts';
import { SOURCES } from './sources.ts';
import { SEARCH_TERMS } from './terms.ts';
import type { Candidate, DiscoveryReport, DiscoverySettings, QueryReport, Source } from './types.ts';

/** Onde a busca parou: ela percorre as categorias e os termos aos poucos, e cada termo página por página. */
export interface Cursor {
  rot: number;
  pages: Record<string, number>;
  /** Lojas em pausa porque recusaram a leitura automática: id -> até quando (ms). */
  blocked?: Record<string, number>;
}

export const EMPTY_CURSOR: Cursor = { rot: 0, pages: {} };

/** Quanto tempo uma loja que pediu verificação de robô ou recusou a leitura fica em paz antes da próxima tentativa. */
export const BLOCK_PAUSE_MS = 30 * 60_000;

/** Resultados por consulta (a Shopee aceita mais, mas 20 é o que foi conferido na prática). */
export const PAGE_SIZE = 20;
/** Páginas por termo antes de recomeçar: o que está mais fundo já não é "achado bom". */
export const MAX_PAGE = 5;
const QUERY_GAP_MS = 800;
const CONVERT_GAP_MS = 400;
const MAX_LINK_FAILURES = 3;

export interface Query {
  category: string;
  term: string;
}

/** Os pares (categoria, termo) da automação, intercalados para que consultas seguidas caiam em categorias diferentes. */
export function queryList(selection: string[]): Query[] {
  const cats = selection.includes(ALL_ID) || !selection.length ? Object.keys(SEARCH_TERMS) : Object.keys(SEARCH_TERMS).filter((c) => selection.includes(c));
  const out: Query[] = [];
  const depth = Math.max(0, ...cats.map((c) => SEARCH_TERMS[c].length));
  for (let i = 0; i < depth; i++) {
    for (const category of cats) if (SEARCH_TERMS[category][i]) out.push({ category, term: SEARCH_TERMS[category][i] });
  }
  return out;
}

/** Escolhe até `limit` produtos, os melhores de cada categoria em rodadas, para a fila não virar só suplemento. */
export function diversify<T extends { category: string; candidate: Candidate }>(list: T[], limit: number): T[] {
  const groups = new Map<string, T[]>();
  for (const x of list) groups.set(x.category, [...(groups.get(x.category) ?? []), x]);
  const ordered = [...groups.values()]
    .map((g) => g.sort((a, b) => score(b.candidate) - score(a.candidate)))
    .sort((a, b) => score(b[0].candidate) - score(a[0].candidate));
  const out: T[] = [];
  for (let round = 0; out.length < limit; round++) {
    let any = false;
    for (const g of ordered) {
      if (g[round] && out.length < limit) {
        out.push(g[round]);
        any = true;
      }
    }
    if (!any) break;
  }
  return out;
}

/** Uma de cada lista por vez: [a1,a2],[b1] -> a1,b1,a2. */
export function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  for (let round = 0; lists.some((l) => l[round]); round++) for (const l of lists) if (l[round]) out.push(l[round]);
  return out;
}

/** "+27 mil vendidos · nota 4,9": o que a loja informa e vale como argumento na legenda. */
export function highlightsFor(c: Pick<Candidate, 'sales' | 'rating' | 'salesKind' | 'note'>): string | null {
  const parts: string[] = [];
  const sales = c.sales ?? 0;
  const kind = c.salesKind ?? 'vendidos';
  if (sales >= 1000) parts.push(`+${Math.floor(sales / 1000)} mil ${kind}`);
  else if (sales >= 100) parts.push(`+${Math.floor(sales / 100) * 100} ${kind}`);
  if (c.rating != null && c.rating > 0) parts.push(`nota ${c.rating.toFixed(1).replace('.', ',')}`);
  if (c.note) parts.push(c.note);
  return parts.length ? parts.join(' · ') : null;
}

export interface RunDeps {
  db: Db;
  ctx: ConvertContext;
  settings: DiscoverySettings;
  /** Categorias marcadas na aba Automação. */
  selection: string[];
  cursor: Cursor;
  trigger: 'auto' | 'manual';
  sources?: Source[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Uma rodada de busca: consulta as lojas, aplica os critérios e põe os melhores na fila. Devolve também onde parou. */
export async function runDiscovery(deps: RunDeps): Promise<{ report: DiscoveryReport; cursor: Cursor }> {
  const { db, ctx, settings: s, selection } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const started = now();
  const cursor: Cursor = { rot: deps.cursor.rot, pages: { ...deps.cursor.pages }, blocked: { ...deps.cursor.blocked } };
  const report: DiscoveryReport = {
    at: started,
    durationMs: 0,
    trigger: deps.trigger,
    skipped: null,
    queries: [],
    fetched: 0,
    accepted: 0,
    added: 0,
    rejected: {},
    items: [],
    errors: [],
  };
  const finish = (): { report: DiscoveryReport; cursor: Cursor } => {
    report.durationMs = Math.max(0, now() - started);
    return { report, cursor };
  };
  const reject = (reason: Rejection | string) => {
    report.rejected[reason] = (report.rejected[reason] ?? 0) + 1;
  };

  const marked = (deps.sources ?? SOURCES).filter((x) => !x.unavailable && x.search && s.stores.includes(x.id));
  if (!marked.length) {
    report.skipped = 'Nenhuma loja marcada que possa ser buscada.';
    return finish();
  }
  // Loja que recusou a leitura (captcha, desafio anti-robô, 403) fica em pausa: insistir só piora.
  const hhmm = (t: number) => new Date(t).toLocaleTimeString('pt-BR', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit' });
  const sources = marked.filter((x) => (cursor.blocked?.[x.id] ?? 0) <= started);
  for (const x of marked) {
    const until = cursor.blocked?.[x.id] ?? 0;
    if (until > started) report.errors.push(`${x.label}: em pausa até ${hhmm(until)}, porque a loja recusou a leitura automática.`);
    else if (cursor.blocked?.[x.id]) delete cursor.blocked[x.id];
  }
  if (!sources.length) {
    report.skipped = 'Todas as lojas marcadas estão em pausa por terem recusado a leitura automática.';
    return finish();
  }
  const pending = countsByStatus(db).pending ?? 0;
  const room = Math.min(s.perRun, s.maxPending - pending);
  if (room <= 0) {
    report.skipped = `A fila já tem ${pending} pendentes (limite ${s.maxPending}); nada novo foi buscado.`;
    return finish();
  }
  const queries = queryList(selection);
  if (!queries.length) {
    report.skipped = 'Nenhuma das categorias marcadas na automação tem termos de busca.';
    return finish();
  }

  const exclude = buildExclude(s.excludeWords);
  const since = started - s.repeatDays * 86_400_000;
  const seen = new Set<string>();
  const accepted: Array<{ category: string; candidate: Candidate }> = [];

  // Consultas: cada loja percorre a lista em rodízio, a partir de onde a rodada anterior parou.
  const total = queries.length;
  const perStore = Math.min(s.maxQueries, total);
  for (const source of sources) {
    // Cada loja para de consultar quando já achou o bastante para as vagas, sem tirar a vez das outras.
    const enough = room * 2;
    let found = 0;
    let errorsInRow = 0;
    for (let i = 0; i < perStore; i++) {
      // Duas falhas seguidas (a loja recusou, caiu...): não insiste nesta rodada.
      if (found >= enough || errorsInRow >= 2) break;
      const q = queries[(cursor.rot + i) % total];
      const key = `${source.id}|${q.category}|${q.term}`;
      const page = cursor.pages[key] ?? 1;
      const qr: QueryReport = { store: source.id, term: q.term, category: q.category, page, fetched: 0 };
      report.queries.push(qr);
      try {
        const res = await withRetry(() => (source.search as NonNullable<Source['search']>)(ctx, { term: q.term, page, limit: PAGE_SIZE }), sleep);
        qr.fetched = res.candidates.length;
        report.fetched += res.candidates.length;
        cursor.pages[key] = res.hasNext && page < MAX_PAGE ? page + 1 : 1;
        for (const c of res.candidates) {
          if (seen.has(c.productUrl)) continue;
          seen.add(c.productUrl);
          const v = judge(c, s, selection, exclude, q.category);
          if (!v.ok) {
            reject(v.reason);
            continue;
          }
          if (wasQueuedSince(db, c.dedupe, since)) {
            reject('ja-divulgado');
            continue;
          }
          accepted.push({ category: v.category, candidate: c });
          found++;
        }
        errorsInRow = 0;
      } catch (e) {
        qr.error = (e as Error).message;
        errorsInRow++;
        if (report.errors.length < 8 && !report.errors.includes(qr.error)) report.errors.push(qr.error);
        if (e instanceof StoreBlockedError) {
          // A loja disse "não": para já e só volta depois da pausa. (Não há o que contornar.)
          const until = now() + BLOCK_PAUSE_MS;
          (cursor.blocked ??= {})[source.id] = until;
          report.errors.push(`${source.label}: em pausa até ${hhmm(until)}.`);
          break;
        }
      }
      await sleep(source.gapMs ?? QUERY_GAP_MS);
    }
  }
  cursor.rot = (cursor.rot + perStore) % total;
  report.accepted = accepted.length;

  // Fila: os melhores, um pouco de cada categoria e de cada loja, com o link de afiliado já gerado.
  const linkFailures = new Map<string, number>();
  for (const pick of interleave(sources.map((x) => diversify(accepted.filter((a) => a.candidate.store === x.id), accepted.length)))) {
    if (report.added >= room) break;
    const c = pick.candidate;
    // Se o gerador de link de uma loja está fora do ar, não adianta tentar todos os candidatos dela.
    if ((linkFailures.get(c.store) ?? 0) >= MAX_LINK_FAILURES) continue;
    try {
      const conv = await withRetry(() => convertLink(c.productUrl, ctx), sleep);
      // Ninguém vê os avisos de um item que entra sozinho: no Mercado Livre só vale o link curto criado pela sessão
      // (o link longo, que é a reserva, ainda não foi validado com venda real).
      if (conv.store === 'mercadolivre' && conv.method !== 'session') {
        throw new Error(`Mercado Livre: o link curto (meli.la) não foi criado (${conv.warnings[0] ?? 'sem detalhe'}); o item não entrou na fila.`);
      }
      const item = insertItem(db, {
        sourceUrl: c.productUrl,
        finalUrl: c.productUrl,
        store: conv.store,
        category: pick.category,
        affiliateUrl: conv.affiliateUrl,
        name: c.name,
        headline: defaultHeadline(c.discount),
        highlights: highlightsFor(c),
        priceFrom: c.priceFrom,
        priceTo: c.priceTo,
        imageUrl: c.imageUrl,
        origin: 'auto',
      });
      report.added++;
      report.items.push({ id: item.id, name: item.name ?? c.name, store: c.store, category: pick.category, discount: item.discount });
    } catch (e) {
      reject('falha-link');
      linkFailures.set(c.store, (linkFailures.get(c.store) ?? 0) + 1);
      const msg = (e as Error).message;
      if (report.errors.length < 8 && !report.errors.includes(msg)) report.errors.push(msg);
    }
    await sleep(CONVERT_GAP_MS);
  }
  return finish();
}

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApp } from '../src/app.ts';
import { classify, classifyStrict } from '../src/categories.ts';
import { openDb } from '../src/db.ts';
import { amazonSource, bigImage, parseAmazonPage, parseMonthlyPurchases } from '../src/discovery/amazon.ts';
import { diversify, highlightsFor, interleave, queryList, runDiscovery, EMPTY_CURSOR, type Cursor } from '../src/discovery/engine.ts';
import { fetchHtml, StoreBlockedError } from '../src/discovery/http.ts';
import { magaluSource, parseMagaluPage } from '../src/discovery/magalu.ts';
import { ML_PAGE, mercadoLivreSource, parseMlPolycards, parseMlSales } from '../src/discovery/mercadolivre.ts';
import { mlHubSearch, MlSessionError } from '../src/affiliates/mlsession.ts';
import { buildExclude, judge, parseWords, score } from '../src/discovery/judge.ts';
import { DEFAULT_DISCOVERY, DiscoveryRunner, validateDiscovery } from '../src/discovery/runner.ts';
import { parseShopeeNode, shopeeSource, withRetry } from '../src/discovery/shopee.ts';
import { SOURCES } from '../src/discovery/sources.ts';
import { SEARCH_TERMS } from '../src/discovery/terms.ts';
import type { Candidate, DiscoverySettings, Source } from '../src/discovery/types.ts';
import { deleteAutoPending, getItem, insertItem, listItems, setStatus, wasQueuedSince } from '../src/repo.ts';
import { bodyOf, FAKE, fakeFetch, headerOf, makeCtx } from './helpers.ts';

const noSleep = async () => {};

function cand(over: Partial<Candidate> = {}): Candidate {
  return {
    store: 'shopee',
    productUrl: 'https://shopee.com.br/product/1/2',
    dedupe: ['%/product/1/2%', '%-i.1.2%'],
    name: 'Whey Protein 900g Baunilha',
    imageUrl: 'https://img.example/x.jpg',
    priceTo: 50,
    priceFrom: 100,
    discount: 50,
    rating: 4.8,
    sales: 2000,
    ...over,
  };
}

const settings = (over: Partial<DiscoverySettings> = {}): DiscoverySettings => ({ ...DEFAULT_DISCOVERY, enabled: true, ...over });

/** Cada produto com endereço próprio (a busca descarta repetidos pelo endereço). */
function product(n: number, name: string, over: Partial<Candidate> = {}): Candidate {
  return cand({ productUrl: `https://shopee.com.br/product/9/${n}`, dedupe: [`%/product/9/${n}%`, `%-i.9.${n}%`], name, ...over });
}

const FIVE = [
  product(1, 'Whey Protein 900g Baunilha'),
  product(2, 'Kit Elástico de Resistência Mini Band'),
  product(3, 'Tênis de Corrida Running Masculino'),
  product(4, 'Garrafa Térmica Academia Inox'),
  product(5, 'Corda de Pular Crossfit Rolamento'),
];

function fakeSource(candidates: (term: string, page: number) => Candidate[], calls: string[] = [], hasNext = (page: number) => page < 2): Source {
  return {
    id: 'shopee',
    label: 'Shopee',
    unavailable: null,
    async search(_ctx, { term, page }) {
      calls.push(`${term}:${page}`);
      return { candidates: candidates(term, page), hasNext: hasNext(page) };
    },
  };
}

/** ctx cujo gerador de link da Shopee responde certo; `fail` faz ele errar. */
function linkCtx(fail = false) {
  let n = 0;
  return makeCtx(() => (fail ? { errors: [{ message: 'boom' }] } : { data: { generateShortLink: { shortLink: `https://s.shopee.com.br/L${++n}` } } }));
}

// ---------- categorias ----------

test('classifyStrict: exige termo forte e a categoria buscada desempata', () => {
  assert.equal(classify('Tênis Masculino Casual'), 'tenis-academia-treino', 'o classificador comum aceita palavra fraca');
  assert.equal(classifyStrict('Tênis Masculino Casual'), null, 'o estrito não');
  assert.equal(classifyStrict('Luva de academia musculação crossfit'), 'acessorios-musculacao');
  assert.equal(classifyStrict('Luva de academia musculação crossfit', 'treino-funcional-cross'), 'treino-funcional-cross', 'a categoria buscada vence quando o nome também a confirma');
  assert.equal(classifyStrict('Luva de academia musculação', 'treino-funcional-cross'), 'acessorios-musculacao', 'sem confirmação, a dica não vale');
});

// ---------- critérios ----------

test('judge: cada critério recusa pelo motivo certo', () => {
  const s = settings({ minPrice: 10, maxPrice: 200 });
  const ex = buildExclude('');
  const reason = (c: Candidate, sel = ['all'], st = s) => {
    const v = judge(c, st, sel, ex);
    return v.ok ? 'ok' : v.reason;
  };
  assert.equal(reason(cand()), 'ok');
  assert.equal(reason(cand({ imageUrl: '' })), 'sem-foto');
  assert.equal(reason(cand({ priceTo: 5 })), 'preco-fora');
  assert.equal(reason(cand({ priceTo: 500 })), 'preco-fora');
  assert.equal(reason(cand({ discount: 10 })), 'desconto-baixo');
  assert.equal(reason(cand({ discount: null })), 'desconto-baixo');
  assert.equal(reason(cand({ rating: 4.0 })), 'nota-baixa');
  assert.equal(reason(cand({ rating: null })), 'nota-baixa');
  assert.equal(reason(cand({ sales: 20 })), 'poucas-vendas');
  assert.equal(reason(cand({ name: 'Shampoo Whey Protein Capilar' })), 'palavra-excluida');
  assert.equal(reason(cand({ name: 'Cadeira de Escritório Ergonômica' })), 'sem-categoria');
  assert.equal(reason(cand(), ['tenis-corrida']), 'categoria-fora');
  assert.equal(reason(cand({ priceTo: 5 }), ['all'], settings()), 'ok', 'sem faixa de preço, qualquer preço serve');
  assert.equal(reason(cand({ rating: null }), ['all'], settings({ minRating: 0 })), 'ok', 'nota mínima 0 aceita sem avaliação');
  const v = judge(cand(), s, ['all'], ex);
  assert.deepEqual(v, { ok: true, category: 'suplementos-esportivos' });
});

test('palavras a evitar: palavra inteira, sem acento, com plural, e as do usuário somam', () => {
  const s = settings();
  const ok = (name: string, extra = '') => judge(cand({ name }), s, ['all'], buildExclude(extra)).ok;
  assert.equal(ok('Whey Protein Pet Suplemento'), false, '"pet" é palavra padrão');
  assert.equal(ok('Kit Elástico Exercício Carpete Antiderrapante'), true, '"pet" não pode pegar "carpete"');
  assert.equal(ok('Whey Protein 900g Infantil'), true);
  assert.equal(ok('Whey Protein 900g Infantil', 'Infantil'), false, 'palavra do usuário, com ou sem maiúscula');
  assert.equal(ok('Whey Protein Gatos', ''), false, 'plural');
  assert.deepEqual(parseWords(' Infantil, Kit Festa;  ;a\nCapinha '), ['infantil', 'kit festa', 'capinha']);
});

test('score: mais desconto, venda e nota pontuam mais', () => {
  assert.ok(score(cand({ discount: 70 })) > score(cand({ discount: 40 })));
  assert.ok(score(cand({ sales: 20000 })) > score(cand({ sales: 200 })));
  assert.ok(score(cand({ rating: 5 })) > score(cand({ rating: 4.5 })));
});

// ---------- Shopee ----------

test('parseShopeeNode: endereço, padrões de repetição, desconto e preço original', () => {
  const c = parseShopeeNode({ itemId: 22, shopId: 11, productName: '  Short   Fitness  Feminino ', price: '19.99', priceDiscountRate: 80, imageUrl: 'https://i/x', ratingStar: '4.7', sales: 1500 });
  assert.ok(c);
  assert.equal(c.productUrl, 'https://shopee.com.br/product/11/22');
  assert.deepEqual(c.dedupe, ['%/product/11/22%', '%-i.11.22%']);
  assert.equal(c.name, 'Short Fitness Feminino');
  assert.equal(c.priceTo, 19.99);
  assert.equal(c.priceFrom, 99.95);
  assert.equal(c.discount, 80);
  assert.equal(c.rating, 4.7);
  assert.equal(c.sales, 1500);

  const semDesconto = parseShopeeNode({ itemId: 1, shopId: 2, productName: 'X', price: '10', priceDiscountRate: 0 });
  assert.equal(semDesconto?.discount, null);
  assert.equal(semDesconto?.priceFrom, null);
  assert.equal(parseShopeeNode({ itemId: 1, shopId: 2, productName: 'X', price: '10', priceDiscountRate: 100 })?.discount, null, '100% é dado quebrado');
  assert.equal(parseShopeeNode({ shopId: 2, productName: 'X', price: '10' }), null);
  assert.equal(parseShopeeNode({ itemId: 1, shopId: 2, productName: 'X', price: '' }), null);
  assert.equal(parseShopeeNode({ itemId: 'abc', shopId: 2, productName: 'X', price: '10' }), null, 'id que não é número não vira endereço');
});

test('shopeeSource.search: pede ordenado por vendas, com o termo escapado, e devolve candidatos e a próxima página', async () => {
  const { ctx, calls } = makeCtx(() => ({
    data: { productOfferV2: { nodes: [{ itemId: 5, shopId: 6, productName: 'Halteres 2kg', price: '40', priceDiscountRate: 30, imageUrl: 'https://i/h', ratingStar: '4.9', sales: 800 }, { itemId: 'x' }], pageInfo: { hasNextPage: true } } },
  }));
  const r = await shopeeSource.search!(ctx, { term: 'tênis "de" corrida', page: 3, limit: 20 });
  assert.equal(r.candidates.length, 1, 'o item quebrado é ignorado');
  assert.equal(r.hasNext, true);
  const q: string = bodyOf(calls[0]).query;
  assert.match(q, /keyword: "tênis \\"de\\" corrida"/);
  assert.match(q, /sortType: 2/);
  assert.match(q, /limit: 20/);
  assert.match(q, /page: 3/);
});

test('withRetry: repete erro passageiro com espera crescente, e desiste do que não é passageiro', async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  let n = 0;
  const v = await withRetry(async () => {
    if (++n < 3) throw new Error('Shopee: error [10000]: System Error');
    return 'ok';
  }, sleep);
  assert.equal(v, 'ok');
  assert.deepEqual(waits, [1200, 2400]);

  let calls = 0;
  await assert.rejects(() => withRetry(async () => { calls++; throw new Error('Shopee: credencial inválida'); }, sleep), /credencial inválida/);
  assert.equal(calls, 1, 'erro que não é passageiro não repete');

  calls = 0;
  await assert.rejects(() => withRetry(async () => { calls++; throw new Error('HTTP 503'); }, sleep), /503/);
  assert.equal(calls, 4, 'passageiro, mas persistente: 4 tentativas');
});

// ---------- motor ----------

test('queryList: um termo por categoria por vez e respeita as categorias marcadas', () => {
  const all = queryList(['all']);
  assert.equal(all.length, Object.values(SEARCH_TERMS).reduce((n, t) => n + t.length, 0));
  assert.equal(new Set(all.slice(0, 16).map((q) => q.category)).size, 16, 'as 16 primeiras consultas caem em categorias diferentes');
  assert.deepEqual(queryList(['tenis-corrida']).map((q) => q.category), ['tenis-corrida', 'tenis-corrida', 'tenis-corrida']);
  assert.equal(queryList(['tenis-corrida', 'yoga-pilates-alongamento']).length, SEARCH_TERMS['tenis-corrida'].length + SEARCH_TERMS['yoga-pilates-alongamento'].length);
  assert.equal(queryList([]).length, all.length, 'seleção vazia = todas');
  for (const id of Object.keys(SEARCH_TERMS)) assert.ok(SEARCH_TERMS[id].length >= 2);
});

test('diversify: os melhores de cada categoria, em rodadas', () => {
  const a = (n: number, d: number) => ({ category: 'A', candidate: cand({ productUrl: `a${n}`, discount: d }) });
  const b = (n: number, d: number) => ({ category: 'B', candidate: cand({ productUrl: `b${n}`, discount: d }) });
  const out = diversify([a(1, 80), a(2, 75), a(3, 70), b(1, 30)], 3);
  assert.deepEqual(out.map((x) => x.candidate.productUrl), ['a1', 'b1', 'a2']);
  assert.equal(diversify([a(1, 80)], 5).length, 1);
});

test('highlightsFor: vendas e nota em texto curto', () => {
  assert.equal(highlightsFor({ sales: 27400, rating: 4.86 }), '+27 mil vendidos · nota 4,9');
  assert.equal(highlightsFor({ sales: 350, rating: 4.5 }), '+300 vendidos · nota 4,5');
  assert.equal(highlightsFor({ sales: 50, rating: null }), null);
  assert.equal(highlightsFor({ sales: null, rating: 4.2 }), 'nota 4,2');
});

test('busca: põe os melhores na fila (origem auto, com link de afiliado) e conta o resto', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const junk = [product(6, 'Shampoo Whey Protein', { discount: 60 }), product(7, 'Whey Protein Barato', { discount: 5 }), product(8, 'Cadeira de Escritório', { discount: 60 })];
  const { report } = await runDiscovery({
    db, ctx, settings: settings({ perRun: 3, maxQueries: 1 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'manual',
    sources: [fakeSource(() => [...FIVE, ...junk])], sleep: noSleep,
  });
  assert.equal(report.skipped, null);
  assert.equal(report.fetched, 8);
  assert.equal(report.accepted, 5);
  assert.equal(report.added, 3, 'respeita itens por busca');
  assert.deepEqual(report.rejected, { 'palavra-excluida': 1, 'desconto-baixo': 1, 'sem-categoria': 1 });
  assert.equal(report.queries.length, 1);

  const items = listItems(db, 'pending');
  assert.equal(items.length, 3);
  for (const i of items) {
    assert.equal(i.origin, 'auto');
    assert.equal(i.store, 'shopee');
    assert.match(i.affiliateUrl ?? '', /^https:\/\/s\.shopee\.com\.br\/L\d+$/);
    assert.match(i.sourceUrl, /^https:\/\/shopee\.com\.br\/product\/9\/\d$/);
    assert.equal(i.finalUrl, i.sourceUrl);
    assert.equal(i.imageUrl, 'https://img.example/x.jpg');
    assert.ok(i.category && i.headline && i.highlights, 'categoria, chamada e destaques preenchidos');
    assert.equal(i.discount, 50);
  }
  assert.equal(new Set(items.map((i) => i.category)).size, 3, 'categorias diferentes, não três do mesmo tipo');
  assert.deepEqual(report.items.map((x) => x.id), items.map((i) => i.id));
});

test('busca: não repete o que já passou pela fila no período (qualquer status e qualquer forma de endereço)', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  // o mesmo produto 1 entrou antes, colado à mão com o outro formato de endereço e já enviado
  const old = insertItem(db, { sourceUrl: 'x', finalUrl: 'https://shopee.com.br/Whey-Protein-i.9.1?sp=1', affiliateUrl: 'https://s/1', name: 'Whey', imageUrl: 'https://i' });
  setStatus(db, old.id, 'sent');
  const run = (now: () => number) =>
    runDiscovery({
      db, ctx, settings: settings({ repeatDays: 30, maxQueries: 1, perRun: 10 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto',
      sources: [fakeSource(() => [FIVE[0]])], sleep: noSleep, now,
    });
  const first = await run(() => Date.now());
  assert.equal(first.report.rejected['ja-divulgado'], 1);
  assert.equal(first.report.added, 0);
  const later = await run(() => Date.now() + 40 * 86_400_000);
  assert.equal(later.report.added, 1, 'passados os 30 dias, pode voltar');
  assert.equal(later.report.rejected['ja-divulgado'], undefined);
});

test('busca: com a fila cheia, ou sem loja que possa ser buscada, não consulta nada', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const calls: string[] = [];
  const src = fakeSource(() => FIVE, calls);
  for (let i = 0; i < 5; i++) insertItem(db, { sourceUrl: `https://x/${i}` });

  const full = await runDiscovery({ db, ctx, settings: settings({ maxPending: 5 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [src], sleep: noSleep });
  assert.match(full.report.skipped ?? '', /5 pendentes \(limite 5\)/);
  assert.equal(calls.length, 0);

  const room = await runDiscovery({ db, ctx, settings: settings({ maxPending: 6, perRun: 30, maxQueries: 1 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [src], sleep: noSleep });
  assert.equal(room.report.added, 1, 'só cabe o que falta para o limite');

  const none = await runDiscovery({ db: openDb(':memory:'), ctx, settings: settings({ stores: [] }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [src], sleep: noSleep });
  assert.match(none.report.skipped ?? '', /Nenhuma loja/);
  const blocked: Source = { id: 'shopee', label: 'Shopee', unavailable: 'bloqueada' };
  const off = await runDiscovery({ db: openDb(':memory:'), ctx, settings: settings(), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [blocked], sleep: noSleep });
  assert.match(off.report.skipped ?? '', /Nenhuma loja/);
  assert.equal(calls.length, 1, 'só a consulta da rodada com vaga');
});

test('busca: rodízio das consultas e páginas, que volta ao começo quando as páginas acabam', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const calls: string[] = [];
  const src = fakeSource(() => [], calls, (page) => page < 2);
  const base = { db, ctx, settings: settings({ maxQueries: 2 }), selection: ['tenis-corrida'], trigger: 'auto' as const, sources: [src], sleep: noSleep };
  const terms = SEARCH_TERMS['tenis-corrida'];

  let cursor: Cursor = EMPTY_CURSOR;
  cursor = (await runDiscovery({ ...base, cursor })).cursor;
  assert.deepEqual(calls, [`${terms[0]}:1`, `${terms[1]}:1`]);
  assert.equal(cursor.rot, 2);
  assert.equal(cursor.pages[`shopee|tenis-corrida|${terms[0]}`], 2, 'tinha próxima página: da próxima vez, a 2');

  calls.length = 0;
  cursor = (await runDiscovery({ ...base, cursor })).cursor;
  assert.deepEqual(calls, [`${terms[2]}:1`, `${terms[0]}:2`], 'continua de onde parou e dá a volta');
  assert.equal(cursor.rot, 1);
  assert.equal(cursor.pages[`shopee|tenis-corrida|${terms[0]}`], 1, 'sem próxima página: recomeça na 1');
  assert.deepEqual(EMPTY_CURSOR, { rot: 0, pages: {} }, 'o cursor inicial não é alterado');
});

test('busca: para de consultar quando já achou o bastante, e um erro de consulta não derruba a rodada', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const calls: string[] = [];
  let n = 0;
  const many = fakeSource((term, page) => Array.from({ length: 5 }, (_, i) => product(1000 + ++n + i, 'Whey Protein 900g Baunilha')), calls);
  const a = await runDiscovery({ db, ctx, settings: settings({ perRun: 1, maxQueries: 6 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [many], sleep: noSleep });
  assert.equal(a.report.queries.length, 1, 'perRun 1 pede no máximo 3 candidatos: a primeira consulta já basta');
  assert.equal(a.report.added, 1);

  const flaky: Source = {
    id: 'shopee', label: 'Shopee', unavailable: null,
    async search(_c, { term }) {
      if (term === SEARCH_TERMS['conjuntos-fitness'][0]) throw new Error('Shopee: credencial inválida');
      return { candidates: [FIVE[2]], hasNext: false };
    },
  };
  const b = await runDiscovery({ db: openDb(':memory:'), ctx, settings: settings({ maxQueries: 2 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [flaky], sleep: noSleep });
  assert.deepEqual(b.report.errors, ['Shopee: credencial inválida']);
  assert.equal(b.report.queries[0].error, 'Shopee: credencial inválida');
  assert.equal(b.report.added, 1, 'a segunda consulta funcionou');
});

test('busca: se o gerador de link falha, desiste depois de poucas tentativas e conta como falha de link', async () => {
  const db = openDb(':memory:');
  const { ctx, calls } = linkCtx(true);
  const six = Array.from({ length: 6 }, (_, i) => product(20 + i, 'Whey Protein 900g Baunilha'));
  const { report } = await runDiscovery({ db, ctx, settings: settings({ maxQueries: 1, perRun: 6 }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [fakeSource(() => six)], sleep: noSleep });
  assert.equal(report.added, 0);
  assert.equal(report.rejected['falha-link'], 3);
  assert.deepEqual(report.errors, ['Shopee: boom']);
  assert.equal(calls.length, 3, 'não tenta todos os candidatos');
  assert.equal(listItems(db).length, 0, 'nada entra na fila sem link de afiliado');
});

// ---------- configuração ----------

test('validateDiscovery: converte, limita e recusa lojas que ainda não dá para buscar', () => {
  const cur = DEFAULT_DISCOVERY;
  assert.deepEqual(validateDiscovery({}, cur), cur, 'vazio mantém tudo');
  const v = validateDiscovery({ enabled: true, minRating: '4,5', minDiscount: '30', minPrice: '', maxPrice: '199,90', excludeWords: ' infantil ' }, cur);
  assert.equal(v.enabled, true);
  assert.equal(v.minRating, 4.5);
  assert.equal(v.minDiscount, 30);
  assert.equal(v.minPrice, null);
  assert.equal(v.maxPrice, 199.9);
  assert.equal(v.excludeWords, 'infantil');
  assert.equal(validateDiscovery({ enabled: 'true' }, cur).enabled, true);
  assert.equal(validateDiscovery({ enabled: 'false' }, { ...cur, enabled: true }).enabled, false);
  assert.deepEqual(validateDiscovery({ stores: ['shopee', 'shopee'] }, cur).stores, ['shopee']);
  assert.deepEqual(validateDiscovery({ stores: [] }, cur).stores, []);

  assert.throws(() => validateDiscovery({ stores: ['aliexpress'] }, cur), /AliExpress \(Awin\) ainda não pode ser buscada/);
  assert.deepEqual(validateDiscovery({ stores: ['mercadolivre'] }, cur).stores, ['mercadolivre']);
  assert.throws(() => validateDiscovery({ stores: ['lojinha'] }, cur), /Loja desconhecida/);
  assert.equal(validateDiscovery({ intervalMin: 5 }, cur).intervalMin, 5, '5 minutos é o menor intervalo');
  assert.throws(() => validateDiscovery({ intervalMin: 4 }, cur), /Intervalo/);
  assert.deepEqual(
    [validateDiscovery({ windowStart: '6:30', windowEnd: '21:05' }, cur).windowStart, validateDiscovery({ windowStart: '6:30', windowEnd: '21:05' }, cur).windowEnd],
    ['06:30', '21:05'],
  );
  assert.throws(() => validateDiscovery({ windowStart: '25:00' }, cur), /Horário de início da busca/);
  assert.throws(() => validateDiscovery({ windowEnd: 'tarde' }, cur), /Horário de término da busca/);
  assert.throws(() => validateDiscovery({ windowStart: '08:00', windowEnd: '08:00' }, cur), /diferente/);
  assert.equal(validateDiscovery({ minReviews: '10' }, cur).minReviews, 10);
  assert.throws(() => validateDiscovery({ minReviews: -1 }, cur), /Avaliações mínimas/);
  assert.throws(() => validateDiscovery({ perRun: 0 }, cur), /Itens por busca/);
  assert.throws(() => validateDiscovery({ perRun: 2.5 }, cur), /inteiro/);
  assert.throws(() => validateDiscovery({ minRating: 6 }, cur), /Nota mínima/);
  assert.throws(() => validateDiscovery({ minDiscount: 'abc' }, cur), /Desconto/);
  assert.throws(() => validateDiscovery({ minPrice: 50, maxPrice: 10 }, cur), /preço mínimo/);
  assert.throws(() => validateDiscovery({ excludeWords: 'x'.repeat(501) }, cur), /500 caracteres/);
  const { enabled, stores, intervalMin, windowStart, windowEnd } = DEFAULT_DISCOVERY;
  assert.deepEqual({ enabled, intervalMin, windowStart, windowEnd }, { enabled: true, intervalMin: 5, windowStart: '07:00', windowEnd: '20:00' }, 'padrão: ligada, a cada 5 min, das 07:00 às 20:00');
  assert.deepEqual([...stores].sort(), ['amazon', 'magalu', 'mercadolivre', 'shopee'], 'padrão: todas as lojas que dá para buscar');
});

test('lojas: Shopee, Mercado Livre, Amazon e Magalu buscam; as outras trazem o motivo', () => {
  assert.deepEqual(SOURCES.filter((s) => !s.unavailable).map((s) => s.id).sort(), ['amazon', 'magalu', 'mercadolivre', 'shopee']);
  for (const s of SOURCES.filter((x) => x.unavailable)) assert.ok(s.unavailable!.length > 20, `${s.id} explica o motivo`);
  assert.match(SOURCES.find((s) => s.id === 'aliexpress')!.unavailable!, /feed/);
  for (const s of SOURCES.filter((x) => !x.unavailable)) assert.equal(typeof s.search, 'function', `${s.id} tem busca`);
});

// ---------- agendador ----------

const TZ = 'America/Sao_Paulo';
const at = (hhmm: string, day = '2026-12-04') => Date.parse(`${day}T${hhmm}:00-03:00`);

function runnerFor(db = openDb(':memory:'), calls: string[] = [], clock = { t: at('10:00') }) {
  const { ctx } = linkCtx();
  const runner = new DiscoveryRunner({ db, ctx, getSelection: () => ['all'], sources: [fakeSource(() => [product(clock.t % 997, 'Whey Protein 900g Baunilha')], calls)], now: () => clock.t, sleep: noSleep, tz: TZ });
  return { runner, db, clock, calls };
}

test('agendador: desligada não busca; ligada busca na hora e depois só a cada intervalo', async () => {
  const { runner, clock, calls } = runnerFor();
  runner.saveSettings({ enabled: false });
  await runner.tick();
  assert.equal(calls.length, 0, 'desligada');
  assert.equal(runner.snapshot().nextAt, null);

  runner.saveSettings({ enabled: true, intervalMin: 30, maxQueries: 1 });
  await runner.tick();
  assert.equal(calls.length, 1, 'nunca rodou: busca logo');
  assert.equal(runner.snapshot().lastRunAt, clock.t);
  assert.equal(runner.snapshot().nextAt, clock.t + 30 * 60_000);

  clock.t += 29 * 60_000;
  await runner.tick();
  assert.equal(calls.length, 1, 'ainda no intervalo');
  clock.t += 2 * 60_000;
  await runner.tick();
  assert.equal(calls.length, 2, 'passou o intervalo');

  runner.saveSettings({ enabled: false });
  clock.t += 120 * 60_000;
  await runner.tick();
  assert.equal(calls.length, 2, 'desligar para a busca');
});

test('agendador: guarda o relatório e o ponto onde parou, mesmo reabrindo o banco', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sab-disc-'));
  const file = path.join(dir, 'app.db');
  try {
    const db = openDb(file);
    const { runner } = runnerFor(db);
    runner.saveSettings({ enabled: false, maxQueries: 3, perRun: 5 });
    const report = await runner.run('manual');
    assert.equal(report.trigger, 'manual');
    assert.equal(report.added, 1);
    db.close();

    const db2 = openDb(file);
    const again = runnerFor(db2).runner.snapshot();
    db2.close();
    assert.equal(again.report?.added, 1);
    assert.equal(again.settings.maxQueries, 3);
    assert.ok(again.lastRunAt);
    assert.equal(again.settings.enabled, false, 'rodar à mão não liga a busca automática');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('agendador: uma busca por vez, avisa as mudanças e nunca lança por erro da loja', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow: Source = { id: 'shopee', label: 'Shopee', unavailable: null, async search() { await gate; return { candidates: [], hasNext: false }; } };
  const runner = new DiscoveryRunner({ db, ctx, getSelection: () => ['all'], sources: [slow], sleep: noSleep });
  runner.saveSettings({ maxQueries: 1 });
  let changes = 0;
  runner.on('change', () => changes++);

  const first = runner.run('manual');
  assert.equal(runner.busy, true);
  assert.equal(runner.snapshot().busy, true);
  await assert.rejects(() => runner.run('auto'), /em andamento/);
  assert.throws(() => runner.runNow(), /em andamento/);
  release();
  await first;
  assert.equal(runner.busy, false);
  assert.ok(changes >= 2, 'avisou ao começar e ao terminar');

  const broken: Source = { id: 'shopee', label: 'Shopee', unavailable: null, async search() { throw new Error('Shopee: fora do ar'); } };
  const r2 = new DiscoveryRunner({ db: openDb(':memory:'), ctx, getSelection: () => ['all'], sources: [broken], sleep: noSleep });
  r2.saveSettings({ maxQueries: 1 });
  const rep = await r2.run('auto');
  assert.deepEqual(rep.errors, ['Shopee: fora do ar']);
  assert.equal(r2.busy, false);
});

test('agendador: as categorias da automação decidem o que se procura', async () => {
  const { ctx } = linkCtx();
  const calls: string[] = [];
  let selection = ['tenis-corrida'];
  const runner = new DiscoveryRunner({ db: openDb(':memory:'), ctx, getSelection: () => selection, sources: [fakeSource(() => [], calls)], sleep: noSleep });
  runner.saveSettings({ maxQueries: 12 });
  assert.equal(runner.snapshot().queryCount, 3);
  await runner.run('manual');
  assert.equal(calls.length, 3, 'só os termos de tênis de corrida');
  selection = ['all'];
  assert.equal(runner.snapshot().queryCount, queryList(['all']).length);
  assert.deepEqual(runner.snapshot().selection, ['all']);
});

// ---------- banco e fila ----------

test('banco antigo ganha a coluna de origem sem perder itens, e abrir de novo não quebra', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sab-mig-'));
  const file = path.join(dir, 'old.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE queue (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, source_url TEXT NOT NULL, final_url TEXT, store TEXT, category TEXT,
      status TEXT NOT NULL DEFAULT 'pending', affiliate_url TEXT, name TEXT, headline TEXT, highlights TEXT, price_from REAL, price_to REAL, discount INTEGER, image_url TEXT, error TEXT, sent_at INTEGER)`);
    old.prepare("INSERT INTO queue (created_at, source_url, name) VALUES (1, 'https://x', 'Item antigo')").run();
    old.close();

    const db = openDb(file);
    assert.equal(getItem(db, 1)?.origin, 'manual', 'o que já existia é manual');
    assert.equal(getItem(db, 1)?.name, 'Item antigo');
    assert.equal(insertItem(db, { sourceUrl: 'https://y', origin: 'auto' }).origin, 'auto');
    assert.equal(insertItem(db, { sourceUrl: 'https://z' }).origin, 'manual');
    db.close();
    openDb(file).close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wasQueuedSince e deleteAutoPending', () => {
  const db = openDb(':memory:');
  const a = insertItem(db, { sourceUrl: 'a', finalUrl: 'https://shopee.com.br/product/1/2', origin: 'auto' });
  const b = insertItem(db, { sourceUrl: 'b', finalUrl: 'https://shopee.com.br/product/3/4', origin: 'auto' });
  const c = insertItem(db, { sourceUrl: 'c', finalUrl: 'https://shopee.com.br/Nome-i.5.6?x=1' });
  const d = insertItem(db, { sourceUrl: 'd', finalUrl: 'https://shopee.com.br/product/7/8', origin: 'auto' });
  setStatus(db, b.id, 'sent');
  setStatus(db, d.id, 'failed', 'erro');
  const long = Date.now() - 10_000;
  assert.equal(wasQueuedSince(db, ['%/product/1/2%'], long), true);
  assert.equal(wasQueuedSince(db, ['%/product/3/4%'], long), true, 'enviado também conta');
  assert.equal(wasQueuedSince(db, ['%/product/9/9%', '%-i.5.6%'], long), true, 'qualquer um dos padrões');
  assert.equal(wasQueuedSince(db, ['%/product/1/2%'], Date.now() + 1000), false, 'fora do período');
  assert.equal(wasQueuedSince(db, ['%/product/1/22%'], long), false);
  assert.equal(wasQueuedSince(db, [], long), false);

  assert.equal(deleteAutoPending(db), 1, 'só o automático pendente');
  assert.equal(getItem(db, a.id), null);
  assert.ok(getItem(db, b.id), 'enviado fica');
  assert.ok(getItem(db, c.id), 'manual fica');
  assert.ok(getItem(db, d.id), 'com falha fica');
});

// ---------- rotas ----------

function fakeGateway() {
  const g: any = new EventEmitter();
  g.status = { state: 'disconnected' };
  Object.assign(g, { isConnected: () => false, start: async () => {}, stop: async () => {}, logout: async () => {} });
  return g;
}

async function boot(source?: Source) {
  process.env.SHOPEE_APP_ID = FAKE.shopee.appId;
  process.env.SHOPEE_APP_SECRET = 'segredo-super-secreto-xyz9';
  let n = 0;
  const { fetchFn } = fakeFetch(() => ({ data: { generateShortLink: { shortLink: `https://s.shopee.com.br/R${++n}` } } }));
  const made = await createApp({ db: openDb(':memory:'), gateway: fakeGateway(), fetchFn, discovery: { sources: source ? [source] : undefined, sleep: noSleep } });
  return made;
}

async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), 'a condição não aconteceu a tempo');
}

test('rotas: GET e PUT /api/discovery', async () => {
  const { app } = await boot();
  const g = (await app.inject({ url: '/api/discovery' })).json();
  assert.equal(g.settings.enabled, true, 'vem ligada');
  assert.deepEqual([g.settings.windowStart, g.settings.windowEnd, g.settings.intervalMin], ['07:00', '20:00', 5]);
  assert.equal(typeof g.windowOpen, 'boolean');
  assert.equal(g.busy, false);
  assert.deepEqual(g.selection, ['all']);
  for (const id of ['shopee', 'mercadolivre', 'amazon', 'magalu']) assert.equal(g.stores.find((s: any) => s.id === id).available, true, id);
  const shein = g.stores.find((s: any) => s.id === 'shein');
  assert.equal(shein.available, false);
  assert.match(shein.reason, /não foi validado/);
  assert.ok(g.rejectionLabels['desconto-baixo']);
  assert.ok(g.queryCount > 30);

  const ok = await app.inject({ method: 'PUT', url: '/api/discovery', payload: { enabled: true, minDiscount: 35, stores: ['shopee'] } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().settings.enabled, true);
  assert.equal((await app.inject({ url: '/api/discovery' })).json().settings.minDiscount, 35, 'ficou salvo');

  const bad = await app.inject({ method: 'PUT', url: '/api/discovery', payload: { perRun: 0 } });
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /Itens por busca/);
  const blocked = await app.inject({ method: 'PUT', url: '/api/discovery', payload: { stores: ['shein'] } });
  assert.equal(blocked.statusCode, 400);
  assert.match(blocked.json().error, /Shein ainda não pode ser buscada/);
  const badWindow = await app.inject({ method: 'PUT', url: '/api/discovery', payload: { windowStart: '07:00', windowEnd: '07:00' } });
  assert.equal(badWindow.statusCode, 400);
  const win = await app.inject({ method: 'PUT', url: '/api/discovery', payload: { windowStart: '08:00', windowEnd: '19:30' } });
  assert.deepEqual([win.json().settings.windowStart, win.json().settings.windowEnd], ['08:00', '19:30']);
  assert.equal((await app.inject({ url: '/api/discovery' })).json().settings.minDiscount, 35, 'pedido recusado não mexe em nada');
  await app.close();
});

test('rotas: "Buscar agora" devolve na hora, enche a fila e recusa uma segunda busca simultânea', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const src: Source = { id: 'shopee', label: 'Shopee', unavailable: null, async search() { await gate; return { candidates: FIVE.slice(0, 2), hasNext: false }; } };
  const { app, discovery } = await boot(src);
  await app.inject({ method: 'PUT', url: '/api/discovery', payload: { maxQueries: 1 } });
  const sig0 = (await app.inject({ url: '/api/state' })).json().discSig;
  assert.equal(typeof sig0, 'string');

  const first = await app.inject({ method: 'POST', url: '/api/discovery/run' });
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().busy, true);
  const second = await app.inject({ method: 'POST', url: '/api/discovery/run' });
  assert.equal(second.statusCode, 409);
  assert.match(second.json().error, /em andamento/);

  release();
  await until(() => !discovery.busy);
  const q = (await app.inject({ url: '/api/queue' })).json();
  assert.equal(q.items.length, 2);
  assert.ok(q.items.every((i: any) => i.origin === 'auto' && /^https:\/\/s\.shopee\.com\.br\/R\d+$/.test(i.affiliateUrl)));
  assert.equal(q.counts.pending, 2);
  const after = (await app.inject({ url: '/api/discovery' })).json();
  assert.equal(after.report.added, 2);
  assert.equal(after.report.trigger, 'manual');
  assert.notEqual((await app.inject({ url: '/api/state' })).json().discSig, sig0, 'o painel percebe que algo mudou');
  await app.close();
});

test('rotas: remover pendentes automáticos deixa o que é manual e o que já foi enviado', async () => {
  const { app, db } = await boot();
  const auto1 = insertItem(db, { sourceUrl: 'a', name: 'A', origin: 'auto' });
  insertItem(db, { sourceUrl: 'b', name: 'B', origin: 'auto' });
  const manual = insertItem(db, { sourceUrl: 'c', name: 'C' });
  const sent = insertItem(db, { sourceUrl: 'd', name: 'D', origin: 'auto' });
  setStatus(db, sent.id, 'sent');

  const r = await app.inject({ method: 'POST', url: '/api/queue/clear-auto' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().removed, 2);
  assert.equal(getItem(db, auto1.id), null);
  assert.ok(getItem(db, manual.id));
  assert.ok(getItem(db, sent.id));
  assert.equal((await app.inject({ method: 'POST', url: '/api/queue/clear-auto' })).json().removed, 0);
  await app.close();
});

test('painel: tem o card da busca automática e marca os itens automáticos na fila', async () => {
  const { app } = await boot();
  const html = (await app.inject({ url: '/' })).body;
  for (const id of ['discCard', 'btnDiscToggle', 'btnDiscRun', 'btnDiscSave', 'btnDiscClear', 'discStores', 'discReport', 'dMinDiscount', 'dMinReviews', 'dWinStart', 'dWinEnd', 'dInterval', 'dExclude']) {
    assert.ok(html.includes(`id="${id}"`), `falta #${id}`);
  }
  const js = (await app.inject({ url: '/app.js' })).body;
  assert.match(js, /\/api\/discovery/);
  assert.match(js, /discSig/);
  assert.match(js, /i\.origin === 'auto'/);
  await app.close();
});

// ---------- Magalu e Amazon ----------

function magaluHtml(products: any[], pagination: any = { page: 1, pages: 3 }) {
  const data = { props: { pageProps: { data: { search: { products, pagination } } } } };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}
const mp = (over: any = {}) => ({
  id: '230921000',
  title: '  Whey  Protein 900g ',
  path: '/magazinegkrecomenda/whey-protein-900g/p/230921000/sa/wpcc/',
  image: 'https://a-static.mlcdn.com.br/{w}x{h}/whey/x.jpg',
  available: true,
  ads: null,
  price: { price: '250.00', fullPrice: '171.71', bestPrice: '169.99' },
  rating: { count: 1395, score: 4.7 },
  ...over,
});

test('parseMagaluPage: produto, preço de lista e de venda, avaliações e próxima página', () => {
  const r = parseMagaluPage(magaluHtml([mp()]));
  assert.equal(r.hasNext, true);
  assert.equal(r.candidates.length, 1);
  const c = r.candidates[0];
  assert.equal(c.store, 'magalu');
  assert.equal(c.productUrl, 'https://www.magazinevoce.com.br/magazinegkrecomenda/whey-protein-900g/p/230921000/sa/wpcc/');
  assert.deepEqual(c.dedupe, ['%/p/230921000/%']);
  assert.equal(c.name, 'Whey Protein 900g');
  assert.equal(c.imageUrl, 'https://a-static.mlcdn.com.br/800x800/whey/x.jpg');
  assert.equal(c.priceTo, 171.71, 'o preço de venda, não o do Pix');
  assert.equal(c.priceFrom, 250);
  assert.equal(c.discount, Math.round((1 - 171.71 / 250) * 100));
  assert.equal(c.rating, 4.7);
  assert.equal(c.sales, 1395);
  assert.equal(c.salesKind, 'avaliações');

  assert.equal(parseMagaluPage(magaluHtml([mp()], { page: 3, pages: 3 })).hasNext, false);
  const semLista = parseMagaluPage(magaluHtml([mp({ price: { price: '100.00', fullPrice: '120.00', bestPrice: '110.00' } })]));
  assert.equal(semLista.candidates[0].priceFrom, null, 'preço de lista menor que o de venda não é desconto');
  assert.equal(semLista.candidates[0].discount, null);
});

test('parseMagaluPage: ignora anúncio, indisponível e dado quebrado; avisa quando o site mudou', () => {
  const html = magaluHtml([
    mp({ id: '1', path: '/magazinegkrecomenda/a/p/aaa1/sa/x/' }),
    mp({ ads: { id: 'x' }, path: '/magazinegkrecomenda/b/p/bbb2/sa/x/' }),
    mp({ available: false, path: '/magazinegkrecomenda/c/p/ccc3/sa/x/' }),
    mp({ path: '/magazinegkrecomenda/sem-id/' }),
    mp({ price: {}, path: '/magazinegkrecomenda/d/p/ddd4/sa/x/' }),
    mp({ title: '', path: '/magazinegkrecomenda/e/p/eee5/sa/x/' }),
    mp({ rating: null, path: '/magazinegkrecomenda/f/p/fff6/sa/x/' }),
  ]);
  const r = parseMagaluPage(html);
  assert.deepEqual(r.candidates.map((c) => c.dedupe[0]), ['%/p/aaa1/%', '%/p/fff6/%']);
  assert.equal(r.candidates[1].rating, null);
  assert.equal(parseMagaluPage(magaluHtml([])).candidates.length, 0, 'busca sem resultado não é erro');
  assert.throws(() => parseMagaluPage('<html>nada</html>'), /sem a lista de produtos/);
  assert.throws(() => parseMagaluPage('<script id="__NEXT_DATA__" type="application/json">{quebrado</script>'), /sem a lista de produtos/);
});

function amazonCard(o: { asin?: string; title?: string; price?: string; strike?: string; rating?: string; bought?: string; ad?: string; img?: string } = {}) {
  const { asin = 'B0AAAAAAAA', title = 'Whey Protein 900g Baunilha', price = 'R$ 162,08', strike = 'R$ 229,90', rating = '4,8', bought = 'Mais de 3 mil compras no mês passado', ad = '', img = 'https://m.media-amazon.com/images/I/51IlS9YkBvL._AC_UL320_.jpg' } = o;
  return `<div role="listitem" data-asin="${asin}" data-component-type="s-search-result" class="sg-col s-result-item ${ad}"><h2 aria-label="${title}"><span>${title}</span></h2>
    <img class="s-image" src="${img}"><span class="a-price" data-a-size="xl"><span class="a-offscreen">${price}</span></span>
    ${strike ? `<span class="a-price a-text-price" data-a-strike="true"><span class="a-offscreen">${strike}</span></span>` : ''}
    <span class="a-icon-alt">${rating} de 5 estrelas</span><span>${bought}</span>${ad === 'sspa' ? '<a href="/sspa/click?ie=UTF8&url=x">x</a>' : ''}</div>`;
}

test('parseAmazonPage: título, foto grande, preço, preço de lista, nota e compras no mês', () => {
  const html = `<html>${amazonCard()}${amazonCard({ asin: 'B0BBBBBBBB', strike: '', bought: '', price: 'R$ 1.299,90', rating: '4,1' })}
    <a class="s-pagination-item s-pagination-next s-pagination-button" href="/s?page=2">Próxima</a></html>`;
  const r = parseAmazonPage(html);
  assert.equal(r.hasNext, true);
  assert.equal(r.candidates.length, 2);
  const [a, b] = r.candidates;
  assert.equal(a.store, 'amazon');
  assert.equal(a.productUrl, 'https://www.amazon.com.br/dp/B0AAAAAAAA');
  assert.deepEqual(a.dedupe, ['%/dp/B0AAAAAAAA%', '%/gp/product/B0AAAAAAAA%']);
  assert.equal(a.name, 'Whey Protein 900g Baunilha');
  assert.equal(a.imageUrl, 'https://m.media-amazon.com/images/I/51IlS9YkBvL._AC_SL1000_.jpg');
  assert.equal(a.priceTo, 162.08);
  assert.equal(a.priceFrom, 229.9);
  assert.equal(a.discount, Math.round((1 - 162.08 / 229.9) * 100));
  assert.equal(a.rating, 4.8);
  assert.equal(a.sales, 3000);
  assert.equal(a.salesKind, 'compras no mês');
  assert.equal(b.priceTo, 1299.9, 'milhar com ponto');
  assert.equal(b.priceFrom, null);
  assert.equal(b.discount, null);
  assert.equal(b.sales, null, 'sem o texto de compras, sem número inventado');
});

test('parseAmazonPage: anúncios patrocinados ficam de fora; captcha e página estranha viram erro claro', () => {
  const html = amazonCard({ asin: 'B0ORGANICO' }) + amazonCard({ asin: 'B0ANUNCIO1', ad: 'AdHolder' }) + amazonCard({ asin: 'B0ANUNCIO2', ad: 'sspa' }) + amazonCard({ asin: 'B0SEMFOTO1', img: '' });
  assert.deepEqual(parseAmazonPage(html).candidates.map((c) => c.productUrl.slice(-10)), ['B0ORGANICO']);
  assert.equal(parseAmazonPage('<span class="a-disabled">Nenhum resultado para "xyz"</span>').candidates.length, 0);
  assert.equal(parseAmazonPage(amazonCard({ asin: 'B0ORGANICO' })).hasNext, false);
  assert.equal(parseAmazonPage(amazonCard() + '<span class="s-pagination-item s-pagination-next s-pagination-disabled">Próxima</span>').hasNext, false, 'botão desabilitado é a última página');
  assert.throws(() => parseAmazonPage('<form action="/errors/validateCaptcha">Digite os caracteres que você vê abaixo</form>'), /captcha/);
  assert.throws(() => parseAmazonPage('<html>outra coisa</html>'), /sem a lista de produtos/);
});

test('amazon: compras no mês e foto grande', () => {
  assert.equal(parseMonthlyPurchases('Mais de 3 mil compras no mês passado'), 3000);
  assert.equal(parseMonthlyPurchases('Mais de 500 compras no mês passado'), 500);
  assert.equal(parseMonthlyPurchases('Mais de 1,5 mil compras'), 1500);
  assert.equal(parseMonthlyPurchases('Mais de 10 mil compras'), 10000);
  assert.equal(parseMonthlyPurchases('nada'), null);
  assert.equal(bigImage('https://m.media-amazon.com/images/I/51Vd2RuEZKL._AC_UL320_.jpg'), 'https://m.media-amazon.com/images/I/51Vd2RuEZKL._AC_SL1000_.jpg');
  assert.equal(bigImage('https://m.media-amazon.com/images/I/sem-padrao.jpg'), 'https://m.media-amazon.com/images/I/sem-padrao.jpg');
});

test('fetchHtml: lê como navegador e, se a loja recusa, para com erro que não manda repetir', async () => {
  const ok = makeCtx(() => '<html>ok</html>');
  assert.equal(await fetchHtml(ok.ctx, 'https://x.example/', 'Loja'), '<html>ok</html>');
  const h = ok.calls[0].init?.headers as Record<string, string>;
  assert.match(h['User-Agent'], /Mozilla/);
  assert.match(h['Accept-Language'], /pt-BR/);

  for (const status of [403, 429, 503]) {
    const { ctx, calls } = makeCtx(() => new Response('bloqueado', { status }));
    await assert.rejects(() => withRetry(() => fetchHtml(ctx, 'https://x.example/', 'Loja'), noSleep), new RegExp(`Loja: a loja recusou a leitura automática \\(resposta ${status}\\)`));
    assert.equal(calls.length, 1, `${status}: não insiste contra quem recusou`);
  }
  const nf = makeCtx(() => new Response('', { status: 404 }));
  await assert.rejects(() => fetchHtml(nf.ctx, 'https://x.example/', 'Loja'), /Loja: a loja respondeu 404/);
});

test('magaluSource e amazonSource: montam o endereço de busca e leem a página', async () => {
  const m = makeCtx(() => magaluHtml([mp()]), { ...FAKE, magalu: { store: 'MagazineGKRecomenda' } });
  const mr = await magaluSource.search!(m.ctx, { term: 'tênis de corrida', page: 2, limit: 20 });
  assert.equal(m.calls[0].url, 'https://www.magazinevoce.com.br/magazinegkrecomenda/busca/t%C3%AAnis+de+corrida/?page=2');
  assert.equal(mr.candidates.length, 1);
  const vazio = makeCtx(() => magaluHtml([]), { ...FAKE, magalu: { store: '' } });
  await assert.rejects(() => magaluSource.search!(vazio.ctx, { term: 'x', page: 1, limit: 20 }), /configure o nome da loja/);

  const a = makeCtx(() => amazonCard());
  const ar = await amazonSource.search!(a.ctx, { term: 'whey protein', page: 3, limit: 20 });
  assert.equal(a.calls[0].url, 'https://www.amazon.com.br/s?k=whey+protein&s=exact-aware-popularity-rank&page=3');
  assert.equal(ar.candidates.length, 1);
  assert.ok((magaluSource.gapMs ?? 0) > 800 && (amazonSource.gapMs ?? 0) >= (magaluSource.gapMs ?? 0), 'lojas de página pedem mais calma que a API');
});

// ---------- várias lojas ----------

test('critérios: avaliações valem por um mínimo próprio, e a legenda diz o que o número conta', () => {
  const s = settings({ minSales: 100, minReviews: 20 });
  const ex = buildExclude('');
  const reason = (c: Candidate) => {
    const v = judge(c, s, ['all'], ex);
    return v.ok ? 'ok' : v.reason;
  };
  assert.equal(reason(cand({ sales: 25, salesKind: 'avaliações' })), 'ok');
  assert.equal(reason(cand({ sales: 10, salesKind: 'avaliações' })), 'poucas-vendas');
  assert.equal(reason(cand({ sales: 25 })), 'poucas-vendas', 'vendas continuam com o mínimo de vendas');
  assert.equal(reason(cand({ sales: 150, salesKind: 'compras no mês' })), 'ok');
  assert.equal(highlightsFor({ sales: 1395, rating: 4.7, salesKind: 'avaliações' }), '+1 mil avaliações · nota 4,7');
  assert.equal(highlightsFor({ sales: 300, rating: null, salesKind: 'compras no mês' }), '+300 compras no mês');
  assert.equal(highlightsFor({ sales: 300, rating: null }), '+300 vendidos');
  assert.deepEqual(interleave([[1, 2, 3], [4], [5, 6]]), [1, 4, 5, 2, 6, 3]);
  assert.deepEqual(interleave([]), []);
});

const amzProduct = (n: number, name: string, over: Partial<Candidate> = {}): Candidate => {
  const asin = `B0AMZ${String(n).padStart(5, '0')}`;
  return cand({ store: 'amazon', productUrl: `https://www.amazon.com.br/dp/${asin}`, dedupe: [`%/dp/${asin}%`], name, salesKind: 'compras no mês', ...over });
};
const sourceOf = (id: Source['id'], list: Candidate[]): Source => ({ id, label: id, unavailable: null, async search() { return { candidates: list, hasNext: false }; } });

test('várias lojas: a fila recebe um pouco de cada uma, mesmo que uma pontue mais', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const shopee = sourceOf('shopee', [product(1, 'Whey Protein 900g Baunilha', { discount: 80, sales: 90000 }), product(2, 'Kit Elástico de Resistência Mini Band', { discount: 80, sales: 90000 }), product(3, 'Tênis de Corrida Running Masculino', { discount: 80, sales: 90000 })]);
  const amazon = sourceOf('amazon', [amzProduct(1, 'Garrafa Térmica Academia Inox', { discount: 25, sales: 200 })]);
  const { report } = await runDiscovery({ db, ctx, settings: settings({ perRun: 2, maxQueries: 1, stores: ['shopee', 'amazon'] }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [shopee, amazon], sleep: noSleep });
  assert.equal(report.added, 2);
  assert.deepEqual(listItems(db).map((i) => i.store).sort(), ['amazon', 'shopee']);
  const amz = listItems(db).find((i) => i.store === 'amazon')!;
  assert.equal(amz.affiliateUrl, `https://www.amazon.com.br/dp/B0AMZ00001?tag=${FAKE.amazon.tag}`);
  assert.match(amz.highlights ?? '', /compras no mês/);
});

test('várias lojas: uma loja que recusa duas vezes seguidas fica de lado na rodada, sem atrapalhar as outras', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const calls: string[] = [];
  const magalu: Source = { id: 'magalu', label: 'Magalu', unavailable: null, async search() { calls.push('m'); throw new Error('Magalu: a loja recusou a leitura automática (resposta 403).'); } };
  const { report } = await runDiscovery({
    db, ctx, settings: settings({ perRun: 2, maxQueries: 4, stores: ['shopee', 'magalu', 'amazon'] }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto',
    sources: [sourceOf('shopee', [product(1, 'Whey Protein 900g Baunilha')]), magalu, sourceOf('amazon', [amzProduct(1, 'Garrafa Térmica Academia Inox')])], sleep: noSleep,
  });
  assert.equal(calls.length, 2, 'duas tentativas e desiste');
  assert.deepEqual(report.errors, ['Magalu: a loja recusou a leitura automática (resposta 403).']);
  assert.equal(report.queries.filter((q) => q.store === 'magalu' && q.error).length, 2);
  assert.equal(report.added, 2, 'as outras duas lojas entraram');
});

test('várias lojas: o gerador de link de uma loja fora do ar não impede as outras', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx(true); // a API da Shopee erra; a Amazon não usa API
  const shopee = sourceOf('shopee', Array.from({ length: 6 }, (_, i) => product(30 + i, 'Whey Protein 900g Baunilha')));
  const amazon = sourceOf('amazon', [amzProduct(1, 'Garrafa Térmica Academia Inox'), amzProduct(2, 'Corda de Pular Crossfit Rolamento')]);
  const { report } = await runDiscovery({ db, ctx, settings: settings({ perRun: 3, maxQueries: 1, stores: ['shopee', 'amazon'] }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [shopee, amazon], sleep: noSleep });
  assert.equal(report.rejected['falha-link'], 3, 'a Shopee para depois de 3 falhas');
  assert.equal(report.added, 2);
  assert.deepEqual(listItems(db).map((i) => i.store), ['amazon', 'amazon']);
});

// ---------- horário diário ----------

test('agendador: só busca dentro do horário diário, a cada 5 minutos, e diz quando abre de novo', async () => {
  const { runner, clock, calls } = runnerFor(undefined, [], { t: at('06:59') });
  runner.saveSettings({ enabled: true, maxQueries: 1 });
  assert.equal(runner.getSettings().intervalMin, 5);
  await runner.tick();
  assert.equal(calls.length, 0, 'antes das 07:00');
  assert.equal(runner.snapshot().windowOpen, false);
  assert.equal(runner.snapshot().nextAt, at('07:00'), 'abre às 07:00');

  clock.t = at('07:00');
  await runner.tick();
  assert.equal(calls.length, 1, 'o início é inclusive');
  assert.equal(runner.snapshot().windowOpen, true);
  assert.equal(runner.snapshot().nextAt, at('07:05'));
  clock.t = at('07:04');
  await runner.tick();
  assert.equal(calls.length, 1, 'ainda no intervalo de 5 minutos');
  clock.t = at('07:05');
  await runner.tick();
  assert.equal(calls.length, 2);

  clock.t = at('19:59');
  await runner.tick();
  assert.equal(calls.length, 3, 'um minuto antes de fechar ainda busca');
  clock.t = at('20:00');
  await runner.tick();
  assert.equal(calls.length, 3, 'o término é exclusivo');
  clock.t = at('23:30');
  await runner.tick();
  assert.equal(calls.length, 3);
  assert.equal(runner.snapshot().windowOpen, false);
  assert.equal(runner.snapshot().nextAt, at('07:00', '2026-12-05'), 'amanhã cedo');

  await runner.run('manual');
  assert.equal(calls.length, 4, '"Buscar agora" ignora o horário');
});

test('agendador: horário personalizado e janela que atravessa a meia-noite', async () => {
  const { runner, clock, calls } = runnerFor(undefined, [], { t: at('21:00') });
  runner.saveSettings({ enabled: true, maxQueries: 1, windowStart: '22:00', windowEnd: '02:00' });
  await runner.tick();
  assert.equal(calls.length, 0);
  clock.t = at('23:00');
  await runner.tick();
  assert.equal(calls.length, 1);
  clock.t = at('01:30', '2026-12-05');
  await runner.tick();
  assert.equal(calls.length, 2);
  clock.t = at('03:00', '2026-12-05');
  await runner.tick();
  assert.equal(calls.length, 2);
});

// ---------- loja que recusa: pausa, sem contornar ----------

const AMAZON_DESAFIO =
  '<html><head><meta http-equiv="refresh" content="5; URL=\'/s?k=x&bm-verify=AAQ\'"/></head><body><script>function triggerInterstitialChallenge(){var xhr=new XMLHttpRequest();xhr.open("POST","/_sec/verify?provider=interstitial",false);}</script></body></html>';

test('desafio anti-robô e captcha viram "loja bloqueada", e o 403 também (nada é resolvido ou contornado)', async () => {
  const isBlocked = (e: unknown) => e instanceof StoreBlockedError;
  assert.throws(() => parseAmazonPage(AMAZON_DESAFIO), isBlocked);
  assert.throws(() => parseAmazonPage('<form action="/errors/validateCaptcha">x</form>'), isBlocked);
  assert.throws(() => parseMagaluPage('<html>Verifique que você não é um robô: captcha</html>'), isBlocked);
  const { ctx } = makeCtx(() => new Response('', { status: 403 }));
  await assert.rejects(() => fetchHtml(ctx, 'https://x.example/', 'Loja'), isBlocked);
  const nf = makeCtx(() => new Response('', { status: 404 }));
  await assert.rejects(() => fetchHtml(nf.ctx, 'https://x.example/', 'Loja'), (e) => !isBlocked(e), '404 é só erro');
});

test('loja bloqueada: para na hora, fica 30 min em pausa, volta depois e as outras seguem', async () => {
  const db = openDb(':memory:');
  const { ctx } = linkCtx();
  const calls: string[] = [];
  let blocked = true;
  const amazon: Source = {
    id: 'amazon', label: 'Amazon', unavailable: null,
    async search() {
      calls.push('amazon');
      if (blocked) throw new StoreBlockedError('Amazon: a loja pediu verificação de robô (captcha); a busca nela entra em pausa.');
      return { candidates: [amzProduct(7, 'Garrafa Térmica Academia Inox')], hasNext: false };
    },
  };
  const shopee = sourceOf('shopee', [product(1, 'Whey Protein 900g Baunilha')]);
  const base = { db, ctx, settings: settings({ perRun: 3, maxQueries: 3, repeatDays: 1, stores: ['shopee', 'amazon'] }), selection: ['all'], trigger: 'auto' as const, sources: [shopee, amazon], sleep: noSleep };
  const t0 = at('10:00');

  const a = await runDiscovery({ ...base, cursor: EMPTY_CURSOR, now: () => t0 });
  assert.equal(calls.length, 1, 'uma tentativa e para: não insiste');
  assert.equal(a.cursor.blocked?.amazon, t0 + 30 * 60_000);
  assert.ok(a.report.errors.some((e) => /Amazon: em pausa até 10:30/.test(e)), a.report.errors.join(' | '));
  assert.equal(a.report.added, 1, 'a Shopee entrou');
  assert.equal(EMPTY_CURSOR.blocked, undefined, 'o cursor inicial não é alterado');

  const b = await runDiscovery({ ...base, cursor: a.cursor, now: () => t0 + 10 * 60_000 });
  assert.equal(calls.length, 1, 'em pausa: nem consulta');
  assert.ok(b.report.errors.some((e) => /Amazon: em pausa até 10:30.*recusou a leitura/.test(e)));
  assert.equal(b.cursor.blocked?.amazon, t0 + 30 * 60_000, 'a pausa não é renovada por quem não tentou');

  blocked = false;
  const c = await runDiscovery({ ...base, cursor: b.cursor, now: () => t0 + 31 * 60_000 });
  assert.ok(calls.length > 1, 'passada a pausa, tenta de novo');
  assert.equal(c.cursor.blocked?.amazon, undefined, 'e sai da pausa');
  assert.ok(c.report.items.some((i) => i.store === 'amazon'));

  // só uma loja marcada e ela em pausa: a rodada diz por quê
  const only = await runDiscovery({ ...base, settings: settings({ stores: ['amazon'] }), cursor: { rot: 0, pages: {}, blocked: { amazon: t0 + 60_000 } }, now: () => t0 });
  assert.match(only.report.skipped ?? '', /Todas as lojas marcadas estão em pausa/);
});

test('agendador: o painel recebe até quando cada loja está em pausa', async () => {
  const { ctx } = linkCtx();
  const clock = { t: at('10:00') };
  const amazon: Source = { id: 'amazon', label: 'Amazon', unavailable: null, async search() { throw new StoreBlockedError('Amazon: pediu verificação de robô'); } };
  const runner = new DiscoveryRunner({ db: openDb(':memory:'), ctx, getSelection: () => ['all'], sources: [amazon, sourceOf('shopee', [])], now: () => clock.t, sleep: noSleep, tz: TZ });
  runner.saveSettings({ maxQueries: 1, stores: ['amazon', 'shopee'] });
  assert.equal(runner.snapshot().stores.find((s) => s.id === 'amazon')?.pausedUntil, null);
  await runner.run('manual');
  assert.equal(runner.snapshot().stores.find((s) => s.id === 'amazon')?.pausedUntil, at('10:30'));
  assert.equal(runner.snapshot().stores.find((s) => s.id === 'shopee')?.pausedUntil, null);
  clock.t = at('10:31');
  assert.equal(runner.snapshot().stores.find((s) => s.id === 'amazon')?.pausedUntil, null, 'a pausa acaba sozinha');
});

// ---------- Mercado Livre (busca da Central de Afiliados) ----------

const ML_TAGS = 'https://www.mercadolivre.com.br/affiliate-program/api/v2/stripe/user/tags';
const ML_LINKS = 'https://www.mercadolivre.com.br/affiliate-program/api/v2/stripe/user/links';
const ML_SEARCH = 'https://www.mercadolivre.com.br/affiliate-program/api/hub/search?is_affiliate=true&device=desktop';
const ML_SETTINGS = { ...FAKE, ml: { ...FAKE.ml, token: Buffer.from('ssid=sessao-de-teste').toString('base64'), sessionLinks: 'sim' } };
const mlJson = (status: number, body: unknown, cookies: string[] = []) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status, headers });
};
const mlTagsOk = () => mlJson(200, { tags: [{ tag: FAKE.ml.tag, in_use: true }] }, ['_csrf=csrf%2D123; Path=/; HttpOnly']);

function mlCard(o: { meta?: any; pic?: string | null; title?: string | null; alt?: string; price?: any } = {}) {
  const price = o.price === undefined ? { previous_price: { value: 399.99 }, current_price: { value: 315.78 }, discount_label: { text: '21% OFF' } } : o.price;
  return {
    metadata: { id: 'MLB4763500131', user_product_id: 'MLBU4088211254', url: 'www.mercadolivre.com.br/tenis-nike-revolution-8-masculino/up/MLBU4088211254', url_params: '?pdp_filters=deal%3AX', url_fragments: '#polycard_client=affiliates', type: 'user_product', ...o.meta },
    pictures: { pictures: o.pic === null ? [] : [{ id: o.pic ?? '676315-MLB113091913165_062026' }] },
    components: [
      ...(o.title === null ? [] : [{ id: 'title', type: 'title', title: { text: o.title ?? ' Tênis  Nike Revolution 8 Masculino ' } }]),
      { id: 'review_compacted', review_compacted: { alt_text: o.alt ?? 'Classificação 4.8 de 5 estrelas. Mais de 10mil produtos vendidos.' } },
      ...(price ? [{ id: 'price', type: 'price', price }] : []),
    ],
  };
}
const mlBody = (cards: any[]) => ({ polycard_client_model: { polycards: cards }, next_offset: 18 });

test('parseMlPolycards: título, foto, endereço limpo, ids para não repetir, preço, nota e vendas', () => {
  const r = parseMlPolycards(mlBody([mlCard()]));
  assert.equal(r.candidates.length, 1);
  assert.equal(r.hasNext, false, 'menos de uma página cheia: acabou');
  const c = r.candidates[0];
  assert.equal(c.store, 'mercadolivre');
  assert.equal(c.productUrl, 'https://www.mercadolivre.com.br/tenis-nike-revolution-8-masculino/up/MLBU4088211254');
  assert.deepEqual(c.dedupe, ['%MLB4763500131%', '%MLB-4763500131%', '%MLBU4088211254%', '%MLBU-4088211254%']);
  assert.equal(c.name, 'Tênis Nike Revolution 8 Masculino');
  assert.equal(c.imageUrl, 'https://http2.mlstatic.com/D_NQ_NP_676315-MLB113091913165_062026-F.jpg');
  assert.equal(c.priceTo, 315.78);
  assert.equal(c.priceFrom, 399.99);
  assert.equal(c.discount, Math.round((1 - 315.78 / 399.99) * 100));
  assert.equal(c.rating, 4.8);
  assert.equal(c.sales, 10000);
  assert.equal(c.salesKind, undefined, 'são vendas mesmo');
  assert.equal(parseMlPolycards(mlBody(Array.from({ length: ML_PAGE }, () => mlCard()))).hasNext, true, 'página cheia: pode ter mais');
});

test('parseMlPolycards: "no Pix" usa o preço normal; sem ele, avisa que o preço é no Pix', () => {
  const pix = {
    previous_price: { value: 329.99 }, current_price: { value: 197.5 }, discount_label: { text: '40% OFF no Pix' },
    installments: { values: [{ key: 'o', type: 'label' }, { key: 'price_total', type: 'price', price: { value: 207.89 } }, { key: 'price', type: 'price', price: { value: 25.99 } }] },
  };
  const a = parseMlPolycards(mlBody([mlCard({ price: pix })])).candidates[0];
  assert.equal(a.priceTo, 207.89, 'o preço de quem não paga no Pix');
  assert.equal(a.discount, Math.round((1 - 207.89 / 329.99) * 100));
  assert.equal(a.note, undefined);
  const b = parseMlPolycards(mlBody([mlCard({ price: { previous_price: { value: 329.99 }, current_price: { value: 197.5 }, discount_label: { text: '40% OFF no Pix' } } })])).candidates[0];
  assert.equal(b.priceTo, 197.5);
  assert.equal(b.note, 'preço no Pix');
  assert.equal(highlightsFor({ sales: 1000, rating: 4.9, note: b.note }), '+1 mil vendidos · nota 4,9 · preço no Pix');
});

test('parseMlPolycards: item no formato antigo, sem nota, e produto incompleto é ignorado', () => {
  const item = parseMlPolycards(mlBody([mlCard({ meta: { id: 'MLB4111260625', user_product_id: undefined, url: 'produto.mercadolivre.com.br/MLB-4111260625-tenis-x-_JM', type: 'item' }, alt: 'Mais de 1000 produtos vendidos.', price: { current_price: { value: 64.9 } } })])).candidates[0];
  assert.equal(item.productUrl, 'https://produto.mercadolivre.com.br/MLB-4111260625-tenis-x-_JM');
  assert.deepEqual(item.dedupe, ['%MLB4111260625%', '%MLB-4111260625%']);
  assert.equal(item.rating, null);
  assert.equal(item.sales, 1000);
  assert.equal(item.priceFrom, null, 'sem preço anterior não há desconto');
  assert.equal(item.discount, null);

  const lixo = mlBody([mlCard({ title: null }), mlCard({ price: null }), mlCard({ meta: { url: '' } }), mlCard({ price: { current_price: { value: 0 } } }), mlCard({ pic: null })]);
  const r = parseMlPolycards(lixo);
  assert.equal(r.candidates.length, 1, 'só o sem foto sobrevive aqui (o critério de foto é do juiz)');
  assert.equal(r.candidates[0].imageUrl, '');
  assert.equal(parseMlPolycards({ polycard_client_model: {} }).candidates.length, 0, 'busca sem resultado vem sem lista');
  assert.deepEqual(parseMlPolycards({}), { candidates: [], hasNext: false });
  assert.equal(parseMlSales('Mais de 50mil produtos vendidos.'), 50000);
  assert.equal(parseMlSales('Mais de 100mil produtos vendidos.'), 100000);
  assert.equal(parseMlSales('Mais de 500 produtos vendidos.'), 500);
  assert.equal(parseMlSales('Classificação 4.5 de 5 estrelas.'), null);
});

test('mlHubSearch: usa a sessão do link (cookie + CSRF) e pede o que a caixa "Procurar" da Central pede', async () => {
  const { ctx, calls } = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : url === ML_SEARCH ? mlJson(200, mlBody([mlCard()])) : {}), ML_SETTINGS);
  ctx.mlGapMs = 0;
  const body = await mlHubSearch(ctx, 'tênis de corrida', 36);
  assert.equal(body.polycard_client_model.polycards.length, 1);
  assert.equal(calls.length, 2);
  const post = calls[1];
  assert.equal(post.url, ML_SEARCH);
  assert.equal(post.init?.method, 'POST');
  assert.deepEqual(bodyOf(post), { search: 'tênis de corrida', sort: 'relevance', filters: [], offset: 36 });
  assert.equal(headerOf(post, 'x-csrf-token'), 'csrf-123');
  assert.equal(headerOf(post, 'x-custom-origin'), 'https://www.mercadolivre.com.br');
  assert.match(headerOf(post, 'cookie'), /ssid=sessao-de-teste/);
  assert.equal(headerOf(post, 'content-type'), 'application/json');

  await mlHubSearch(ctx, 'whey', 0);
  assert.equal(calls.filter((c) => c.url === ML_TAGS).length, 1, 'a sessão é reaproveitada');
});

test('mlHubSearch: sessão vencida refaz a sessão uma vez; continuando, vira "expirou"; resposta estranha é indisponível', async () => {
  let searches = 0;
  const flaky = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : ++searches === 1 ? mlJson(403, {}) : mlJson(200, { polycard_client_model: {} })), ML_SETTINGS);
  flaky.ctx.mlGapMs = 0;
  assert.deepEqual((await mlHubSearch(flaky.ctx, 'x', 0)).polycard_client_model, {}, 'busca sem resultado é resposta válida');
  assert.equal(flaky.calls.filter((c) => c.url === ML_TAGS).length, 2, 'refez a sessão');

  const dead = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : mlJson(403, {})), ML_SETTINGS);
  dead.ctx.mlGapMs = 0;
  await assert.rejects(() => mlHubSearch(dead.ctx, 'x', 0), (e: any) => e instanceof MlSessionError && e.kind === 'expired');

  const odd = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : mlJson(200, { qualquer: 'coisa' })), ML_SETTINGS);
  odd.ctx.mlGapMs = 0;
  await assert.rejects(() => mlHubSearch(odd.ctx, 'x', 0), (e: any) => e instanceof MlSessionError && e.kind === 'unavailable');

  await assert.rejects(() => mlHubSearch(makeCtx(() => ({}), { ...FAKE, ml: { ...FAKE.ml, token: '' } }).ctx, 'x', 0), /token da sessão não configurado/);
});

test('mercadoLivreSource: página vira deslocamento; sessão vencida ou ausente pausa a loja, erro comum não', async () => {
  const ok = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : mlJson(200, mlBody([mlCard()]))), ML_SETTINGS);
  ok.ctx.mlGapMs = 0;
  const r = await mercadoLivreSource.search!(ok.ctx, { term: 'halteres', page: 3, limit: 20 });
  assert.equal(r.candidates.length, 1);
  assert.equal(bodyOf(ok.calls[1]).offset, 2 * ML_PAGE);

  const expired = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : mlJson(401, {})), ML_SETTINGS);
  expired.ctx.mlGapMs = 0;
  await assert.rejects(() => mercadoLivreSource.search!(expired.ctx, { term: 'x', page: 1, limit: 20 }), (e) => e instanceof StoreBlockedError && /sessão do Mercado Livre expirou/.test((e as Error).message));

  for (const ml of [{ ...FAKE.ml, token: '' }, { ...ML_SETTINGS.ml, sessionLinks: 'nao' }]) {
    const off = makeCtx(() => ({}), { ...FAKE, ml });
    await assert.rejects(() => mercadoLivreSource.search!(off.ctx, { term: 'x', page: 1, limit: 20 }), (e) => e instanceof StoreBlockedError && /token da sessão/.test((e as Error).message));
    assert.equal(off.calls.length, 0, 'sem sessão nem tenta');
  }

  const boom = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : mlJson(500, { message: 'caiu' })), ML_SETTINGS);
  boom.ctx.mlGapMs = 0;
  await assert.rejects(() => mercadoLivreSource.search!(boom.ctx, { term: 'x', page: 1, limit: 20 }), (e) => !(e instanceof StoreBlockedError) && /Mercado Livre: o Mercado Livre recusou a busca/.test((e as Error).message));
  assert.equal(mercadoLivreSource.gapMs, 1500);
});

const mlCandidate = (n: number, name: string): Candidate =>
  cand({ store: 'mercadolivre', productUrl: `https://www.mercadolivre.com.br/produto-${n}/up/MLBU${n}`, dedupe: [`%MLBU${n}%`], name });

test('Mercado Livre na fila: só entra com o link curto da sessão (o link longo, não validado, fica de fora)', async () => {
  const run = async (linksResponse: () => Response) => {
    const db = openDb(':memory:');
    const { ctx } = makeCtx((url) => (url === ML_TAGS ? mlTagsOk() : url === ML_LINKS ? linksResponse() : {}), ML_SETTINGS);
    ctx.mlGapMs = 0;
    const out = await runDiscovery({ db, ctx, settings: settings({ perRun: 2, maxQueries: 1, stores: ['mercadolivre'] }), selection: ['all'], cursor: EMPTY_CURSOR, trigger: 'auto', sources: [sourceOf('mercadolivre', [mlCandidate(1, 'Whey Protein 900g Baunilha'), mlCandidate(2, 'Kit Elástico de Resistência Mini Band')])], sleep: noSleep });
    return { ...out, db };
  };
  const good = await run(() => mlJson(200, { id: 'a1', short_url: 'https://meli.la/abc123', long_url: null, title: 'x' }));
  assert.equal(good.report.added, 2);
  assert.deepEqual(listItems(good.db).map((i) => i.affiliateUrl), ['https://meli.la/abc123', 'https://meli.la/abc123']);
  assert.equal(listItems(good.db)[0].store, 'mercadolivre');

  const down = await run(() => mlJson(401, {}));
  assert.equal(down.report.added, 0, 'sessão fora do ar: nada entra com link longo');
  assert.equal(listItems(down.db).length, 0);
  assert.equal(down.report.rejected['falha-link'], 2);
  assert.match(down.report.errors[0], /o link curto \(meli\.la\) não foi criado/);
});

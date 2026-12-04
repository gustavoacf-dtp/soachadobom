import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.ts';
import { processLink, runBatch } from '../src/pipeline.ts';
import { nameFromUrl, parseProductHtml } from '../src/products/fetcher.ts';
import { getItem, listItems } from '../src/repo.ts';
import { makeCtx } from './helpers.ts';

const WHEY_HTML = `<html><head><title>Whey | Magalu</title>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Whey Protein Concentrado 900g Chocolate","description":"Proteína de alta qualidade, 24g por dose.","image":["/img/whey.jpg"],"offers":{"@type":"Offer","price":"129.90","priceCurrency":"BRL"}}</script>
</head><body><span aria-label="Antes: 199 reais com 90 centavos"></span></body></html>`;

function shopeeHandler(url: string, init?: RequestInit) {
  const query: string = JSON.parse(String(init?.body ?? '{}')).query ?? '';
  if (query.includes('generateShortLink')) return { data: { generateShortLink: { shortLink: 'https://s.shopee.com.br/xyz' } } };
  if (query.includes('productOfferV2')) {
    return { data: { productOfferV2: { nodes: [{ productName: 'Creatina Monohidratada 300g', price: '80', priceDiscountRate: 20, imageUrl: 'https://cf.shopee.com.br/file/abc' }] } } };
  }
  return {};
}

test('Magalu: link vira item da fila com produto, preços, categoria e link de afiliado', async () => {
  const db = openDb(':memory:');
  const { ctx } = makeCtx((url) => (url.startsWith('https://www.magazineluiza.com.br') ? WHEY_HTML : {}));
  const r = await processLink('https://www.magazineluiza.com.br/whey-protein/p/abc/', { db, ctx, userAgent: 'ua' });
  assert.equal(r.ok, true, r.error);

  const item = getItem(db, r.itemId as number)!;
  assert.equal(item.store, 'magalu');
  assert.equal(item.name, 'Whey Protein Concentrado 900g Chocolate');
  assert.equal(item.category, 'suplementos-esportivos');
  assert.equal(item.priceTo, 129.9);
  assert.equal(item.priceFrom, 199.9);
  assert.equal(item.discount, 35);
  assert.equal(item.imageUrl, 'https://www.magazineluiza.com.br/img/whey.jpg');
  assert.equal(item.affiliateUrl, 'https://www.magazinevoce.com.br/magazineminhaloja/whey-protein/p/abc/');
  assert.equal(item.status, 'pending');
  assert.equal(item.headline, 'ACHADO COM DESCONTÃO');
});

test('Shopee: lê o produto pela API, calcula o preço "De" e gera o link curto', async () => {
  const db = openDb(':memory:');
  const { ctx } = makeCtx(shopeeHandler);
  const r = await processLink('https://shopee.com.br/product/111/222', { db, ctx, userAgent: 'ua' });
  assert.equal(r.ok, true, r.error);
  const item = getItem(db, r.itemId as number)!;
  assert.equal(item.name, 'Creatina Monohidratada 300g');
  assert.equal(item.priceTo, 80);
  assert.equal(item.priceFrom, 100);
  assert.equal(item.discount, 20);
  assert.equal(item.category, 'suplementos-esportivos');
  assert.equal(item.affiliateUrl, 'https://s.shopee.com.br/xyz');
});

test('a categoria escolhida para o lote vale mais que a detectada', async () => {
  const db = openDb(':memory:');
  const { ctx } = makeCtx(shopeeHandler);
  const r = await processLink('https://shopee.com.br/product/111/222', { db, ctx, userAgent: 'ua' }, 'tenis-corrida');
  assert.equal(getItem(db, r.itemId as number)?.category, 'tenis-corrida');
});

test('link repetido na fila e link que não converte não geram item', async () => {
  const db = openDb(':memory:');
  const { ctx } = makeCtx(shopeeHandler);
  const deps = { db, ctx, userAgent: 'ua' };
  assert.equal((await processLink('https://shopee.com.br/product/111/222', deps)).ok, true);
  const dup = await processLink('https://shopee.com.br/product/111/222', deps);
  assert.equal(dup.ok, false);
  assert.match(dup.error ?? '', /já está na fila/i);

  const semAsin = await processLink('https://www.amazon.com.br/s?k=tenis', deps);
  assert.equal(semAsin.ok, false);
  assert.match(semAsin.error ?? '', /ASIN/);

  const invalido = await processLink('isto nao e link', deps);
  assert.equal(invalido.ok, false);
  assert.equal(listItems(db).length, 1);
});

test('se a página do produto falha, o item entra incompleto (sem foto) e com aviso', async () => {
  const db = openDb(':memory:');
  const { ctx } = makeCtx((url) => (url.includes('amazon') ? new Response('bloqueado', { status: 503 }) : {}));
  const r = await processLink('https://www.amazon.com.br/Garrafa-Termica-Motivacional/dp/B08XYZ1234', { db, ctx, userAgent: 'ua' });
  assert.equal(r.ok, true);
  assert.ok(r.warnings?.some((w) => w.includes('Não consegui ler os dados')));
  const item = getItem(db, r.itemId as number)!;
  assert.equal(item.imageUrl, null);
  assert.equal(item.affiliateUrl, 'https://www.amazon.com.br/dp/B08XYZ1234?tag=loja-teste-20');
  assert.equal(item.category, 'garrafas-squeezes-coqueteleiras', 'classifica pelo nome tirado do endereço');
});

test('runBatch processa todos, informa o progresso e segue após um erro', async () => {
  const db = openDb(':memory:');
  const { ctx } = makeCtx(shopeeHandler);
  const progress: Array<[number, number]> = [];
  const results = await runBatch(
    ['https://shopee.com.br/product/1/10', 'quebrado', 'https://shopee.com.br/product/1/11'],
    { db, ctx, userAgent: 'ua' },
    null,
    (done, total) => progress.push([done, total]),
  );
  assert.deepEqual(results.map((r) => r.ok), [true, false, true]);
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
});

test('parseProductHtml: JSON-LD, preço "De" do Mercado Livre e Open Graph', () => {
  const ml = parseProductHtml(
    `<script type="application/ld+json">{"@type":"Product","name":"Tênis de Corrida X","image":"https://http2.mlstatic.com/D_1.jpg","offers":{"price":899.9}}</script>
     <s aria-label="Antes: 1.299 reais com 90 centavos"></s>`,
    'https://produto.mercadolivre.com.br/MLB-1',
  );
  assert.equal(ml.name, 'Tênis de Corrida X');
  assert.equal(ml.priceTo, 899.9);
  assert.equal(ml.priceFrom, 1299.9);

  const og = parseProductHtml(
    '<meta property="og:title" content="Halter &amp; Anilha 10kg"><meta content="/foto.png" property="og:image"><meta property="product:price:amount" content="1.299,90">',
    'https://loja.com/p/1',
  );
  assert.equal(og.name, 'Halter & Anilha 10kg');
  assert.equal(og.imageUrl, 'https://loja.com/foto.png');
  assert.equal(og.priceTo, 1299.9);
  assert.equal(og.priceFrom, null);
});

test('nameFromUrl tira um nome legível do endereço', () => {
  assert.equal(nameFromUrl('https://produto.mercadolivre.com.br/MLB-123456-tenis-de-corrida-masculino-_JM'), 'Tenis de corrida masculino');
  assert.equal(nameFromUrl('https://www.amazon.com.br/Garrafa-Termica/dp/B08XYZ1234'), 'Garrafa Termica');
});

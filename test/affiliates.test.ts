import assert from 'node:assert/strict';
import test from 'node:test';
import { convertAliExpress } from '../src/affiliates/aliexpress.ts';
import { convertAmazon, extractAsin } from '../src/affiliates/amazon.ts';
import { convertAwin } from '../src/affiliates/awin.ts';
import { convertLink, detectStore, isShortLink, resolveUrl } from '../src/affiliates/index.ts';
import { convertMagalu, rewriteMagalu } from '../src/affiliates/magalu.ts';
import { convertMercadoLivre } from '../src/affiliates/mercadolivre.ts';
import { convertShein } from '../src/affiliates/shein.ts';
import { convertShopee, shopeeSignature, SHOPEE_ENDPOINT } from '../src/affiliates/shopee.ts';
import { FAKE, bodyOf, fakeFetch, headerOf, makeCtx } from './helpers.ts';

// ---------- detecção da loja ----------
test('detectStore reconhece os domínios de cada programa', () => {
  const cases: Array<[string, string | null]> = [
    ['https://produto.mercadolivre.com.br/MLB-1-x-_JM', 'mercadolivre'],
    ['https://www.mercadolivre.com.br/p/MLB123', 'mercadolivre'],
    ['https://meli.la/abc', 'mercadolivre'],
    ['https://www.amazon.com.br/dp/B08XYZ1234', 'amazon'],
    ['https://amzn.to/3abc', 'amazon'],
    ['https://shopee.com.br/product/1/2', 'shopee'],
    ['https://s.shopee.com.br/abc', 'shopee'],
    ['https://www.magazineluiza.com.br/x/p/abc/', 'magalu'],
    ['https://www.magazinevoce.com.br/magazineoutra/x/p/abc/', 'magalu'],
    ['https://pt.aliexpress.com/item/1005.html', 'aliexpress'],
    ['https://br.shein.com/Vestido-p-1.html', 'shein'],
    ['https://tidd.ly/abc', 'awin'],
    ['https://www.awin1.com/cread.php?awinmid=1', 'awin'],
    ['https://www.lojadesconhecida.com.br/produto', null],
    ['isto não é link', null],
  ];
  for (const [url, store] of cases) assert.equal(detectStore(url), store, url);
});

// ---------- 1. Mercado Livre ----------
test('Mercado Livre: troca o rastreamento pela sua tag e preserva o produto', async () => {
  const { ctx } = makeCtx();
  const r = await convertMercadoLivre(
    'https://produto.mercadolivre.com.br/MLB-123456-tenis-de-corrida-_JM?matt_word=OUTRO&utm_source=x&position=3#polycard_client=search',
    ctx,
  );
  const u = new URL(r.affiliateUrl);
  assert.equal(r.store, 'mercadolivre');
  assert.equal(u.pathname, '/MLB-123456-tenis-de-corrida-_JM');
  assert.equal(u.searchParams.get('matt_word'), 'tag-ml-teste');
  assert.equal(u.searchParams.get('matt_tool'), '12345');
  assert.equal(u.searchParams.has('utm_source'), false);
  assert.equal(u.searchParams.has('position'), false);
  assert.equal(u.hash, '');
});

test('Mercado Livre: sem matt_tool avisa, e sem tag recusa', async () => {
  const noTool = makeCtx(() => ({}), { ...FAKE, ml: { ...FAKE.ml, mattTool: '' } });
  const r = await convertMercadoLivre('https://www.mercadolivre.com.br/p/MLB1', noTool.ctx);
  assert.ok(r.warnings.some((w) => w.includes('matt_tool')));
  assert.equal(new URL(r.affiliateUrl).searchParams.has('matt_tool'), false);

  const noTag = makeCtx(() => ({}), { ...FAKE, ml: { ...FAKE.ml, tag: '' } });
  await assert.rejects(convertMercadoLivre('https://www.mercadolivre.com.br/p/MLB1', noTag.ctx), /tag/i);
});

// ---------- 2. Amazon ----------
test('Amazon: extrai o ASIN de várias formas de link', () => {
  const ok = [
    'https://www.amazon.com.br/Tenis-Nike/dp/B08XYZ1234/ref=sr_1_3?keywords=tenis',
    'https://www.amazon.com.br/gp/product/B08XYZ1234?th=1',
    'https://www.amazon.com.br/dp/b08xyz1234',
    'https://www.amazon.com.br/gp/aw/d/B08XYZ1234/',
  ];
  for (const url of ok) assert.equal(extractAsin(url), 'B08XYZ1234', url);
  assert.equal(extractAsin('https://www.amazon.com.br/s?k=tenis'), null);
});

test('Amazon: gera o link canônico com a tag e descarta o resto', async () => {
  const { ctx } = makeCtx();
  const r = await convertAmazon('https://www.amazon.com.br/Tenis-Nike/dp/B08XYZ1234/ref=sr_1_3?keywords=tenis&tag=outra-20&psc=1', ctx);
  assert.equal(r.affiliateUrl, 'https://www.amazon.com.br/dp/B08XYZ1234?tag=loja-teste-20');
  assert.deepEqual(r.warnings, []);
});

test('Amazon: recusa link sem ASIN e avisa tag sem sufixo -20', async () => {
  const { ctx } = makeCtx();
  await assert.rejects(convertAmazon('https://www.amazon.com.br/s?k=tenis', ctx), /ASIN/);
  const semSufixo = makeCtx(() => ({}), { ...FAKE, amazon: { ...FAKE.amazon, tag: 'soachadobom' } });
  const r = await convertAmazon('https://www.amazon.com.br/dp/B08XYZ1234', semSufixo.ctx);
  assert.ok(r.warnings.some((w) => w.includes('-20')));
});

// ---------- 3. Shopee ----------
test('Shopee: gera o link curto pela API assinada com SHA256', async () => {
  const { ctx, calls } = makeCtx(() => ({ data: { generateShortLink: { shortLink: 'https://s.shopee.com.br/abc123' } } }));
  const r = await convertShopee('https://shopee.com.br/product/111/222?sp_atk=xyz', ctx);
  assert.equal(r.affiliateUrl, 'https://s.shopee.com.br/abc123');
  assert.equal(r.method, 'api');

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, SHOPEE_ENDPOINT);
  const auth = headerOf(calls[0], 'Authorization');
  const m = /^SHA256 Credential=111, Timestamp=(\d+), Signature=([0-9a-f]{64})$/.exec(auth);
  assert.ok(m, `cabeçalho inesperado: ${auth}`);
  assert.equal(m[2], shopeeSignature('111', Number(m[1]), String(calls[0].init?.body), 'segredo'));

  const query: string = bodyOf(calls[0]).query;
  assert.ok(query.includes('generateShortLink'));
  assert.ok(query.includes('"https://shopee.com.br/product/111/222"'), 'a URL enviada deve vir sem parâmetros');
});

test('Shopee: erro da API vira mensagem clara', async () => {
  const { ctx } = makeCtx(() => ({ errors: [{ message: 'invalid signature' }] }));
  await assert.rejects(convertShopee('https://shopee.com.br/product/1/2', ctx), /Shopee: invalid signature/);
});

// ---------- 4. Magalu ----------
test('Magalu: reescreve para a vitrine da sua loja', async () => {
  assert.equal(
    rewriteMagalu('https://www.magazineluiza.com.br/tenis-nike/p/abc123/es/tnes/?seller_id=x&utm=y', 'minhaloja'),
    'https://www.magazinevoce.com.br/magazineminhaloja/tenis-nike/p/abc123/es/tnes/',
  );
  assert.equal(
    rewriteMagalu('https://www.magazinevoce.com.br/magazineoutra/tenis-nike/p/abc123/', 'magazineMinhaLoja'),
    'https://www.magazinevoce.com.br/magazineminhaloja/tenis-nike/p/abc123/',
  );
  const { ctx } = makeCtx();
  const r = await convertMagalu('https://www.magazineluiza.com.br/x/p/abc/', ctx);
  assert.equal(r.affiliateUrl, 'https://www.magazinevoce.com.br/magazineminhaloja/x/p/abc/');
  assert.throws(() => rewriteMagalu('https://www.magazineluiza.com.br/x/p/abc/', ''), /loja/i);
});

// ---------- 5. Awin ----------
const awinHandler = (url: string) => {
  if (url.includes('/programmes')) {
    return [
      { id: 18879, name: 'Aliexpress BR & LATAM', displayUrl: 'https://pt.aliexpress.com' },
      { id: 1234, name: 'Loja X', displayUrl: 'https://www.lojax.com.br' },
    ];
  }
  return { url: 'https://www.awin1.com/cread.php?awinmid=1234&awinaffid=999', shortUrl: 'https://tidd.ly/abc' };
};

test('Awin: acha o anunciante pelo domínio e gera o link curto', async () => {
  const { ctx, calls } = makeCtx(awinHandler);
  const r = await convertAwin('https://www.lojax.com.br/produto/1?utm_source=a', ctx);
  assert.equal(r.affiliateUrl, 'https://tidd.ly/abc');

  const gen = calls.find((c) => c.url.endsWith('/linkbuilder/generate'));
  assert.ok(gen, 'deveria chamar o Link Builder');
  assert.equal(gen.url, 'https://api.awin.com/publishers/999/linkbuilder/generate');
  assert.equal(headerOf(gen, 'Authorization'), 'Bearer awin-token');
  assert.deepEqual(bodyOf(gen), { advertiserId: 1234, destinationUrl: 'https://www.lojax.com.br/produto/1?utm_source=a', shorten: true });

  await convertAwin('https://www.lojax.com.br/produto/2', ctx);
  assert.equal(calls.filter((c) => c.url.includes('/programmes')).length, 1, 'a lista de programas fica em cache');
});

test('Awin: domínio sem programa aprovado e link que já é da Awin', async () => {
  const { ctx } = makeCtx(awinHandler);
  await assert.rejects(convertAwin('https://www.semprograma.com.br/x', ctx), /não há programa aprovado/i);
  const pass = await convertAwin('https://tidd.ly/xyz', ctx);
  assert.equal(pass.affiliateUrl, 'https://tidd.ly/xyz');
  assert.equal(pass.method, 'passthrough');
});

// ---------- 6. AliExpress (via Awin) ----------
test('AliExpress: usa o anunciante da Awin e remove o rastreamento do link', async () => {
  const { ctx, calls } = makeCtx(awinHandler);
  const r = await convertAliExpress('https://pt.aliexpress.com/item/1005005000.html?spm=a2g0o&aff_fcid=abc#x', ctx);
  assert.equal(r.store, 'aliexpress');
  assert.equal(r.affiliateUrl, 'https://tidd.ly/abc');
  const body = bodyOf(calls[0]);
  assert.equal(body.advertiserId, 18879);
  assert.equal(body.destinationUrl, 'https://pt.aliexpress.com/item/1005005000.html');
});

// ---------- 7. Shein ----------
test('Shein: coloca o token de afiliado uma única vez', async () => {
  const { ctx } = makeCtx();
  const r = await convertShein('https://br.shein.com/Vestido-p-123.html?utm_source=a&aff_id=antigo', ctx);
  const u = new URL(r.affiliateUrl);
  assert.equal(u.searchParams.getAll('aff_id').length, 1);
  assert.equal(u.searchParams.get('aff_id'), 'shein-token');
  assert.equal(u.searchParams.has('utm_source'), false);
  assert.ok(r.warnings.length > 0, 'deve avisar que o formato não foi validado');
  const semToken = makeCtx(() => ({}), { ...FAKE, shein: { token: '', param: 'aff_id' } });
  await assert.rejects(convertShein('https://br.shein.com/x.html', semToken.ctx), /token/i);
});

// ---------- roteamento e links curtos ----------
test('convertLink escolhe o conversor pelo domínio', async () => {
  const { ctx } = makeCtx((url) => (url.includes('/programmes') ? awinHandler(url) : url.includes('linkbuilder') ? awinHandler(url) : { data: { generateShortLink: { shortLink: 'https://s.shopee.com.br/z' } } }));
  assert.equal((await convertLink('https://www.amazon.com.br/dp/B08XYZ1234', ctx)).store, 'amazon');
  assert.equal((await convertLink('https://shopee.com.br/product/1/2', ctx)).store, 'shopee');
  assert.equal((await convertLink('https://www.magazineluiza.com.br/x/p/a/', ctx)).store, 'magalu');
  assert.equal((await convertLink('https://br.shein.com/x-p-1.html', ctx)).store, 'shein');
  assert.equal((await convertLink('https://pt.aliexpress.com/item/1.html', ctx)).store, 'aliexpress');
  assert.equal((await convertLink('https://www.mercadolivre.com.br/p/MLB1', ctx)).store, 'mercadolivre');
  assert.equal((await convertLink('https://www.lojax.com.br/p/1', ctx)).store, 'awin');
});

test('links curtos são abertos para achar o produto; os demais não', async () => {
  assert.equal(isShortLink('https://amzn.to/3abc'), true);
  assert.equal(isShortLink('https://www.amazon.com.br/dp/B08XYZ1234'), false);

  const { fetchFn, calls } = fakeFetch(() => ({ url: 'ignorado' }));
  const direct = await resolveUrl('https://www.amazon.com.br/dp/B08XYZ1234', fetchFn, 'ua');
  assert.equal(direct, 'https://www.amazon.com.br/dp/B08XYZ1234');
  assert.equal(calls.length, 0, 'link normal não faz requisição');

  const redirecting = (async () => ({ url: 'https://www.amazon.com.br/dp/B08XYZ1234', body: null })) as unknown as typeof fetch;
  assert.equal(await resolveUrl('https://amzn.to/3abc', redirecting, 'ua'), 'https://www.amazon.com.br/dp/B08XYZ1234');

  const failing = (async () => {
    throw new Error('rede');
  }) as unknown as typeof fetch;
  assert.equal(await resolveUrl('https://amzn.to/3abc', failing, 'ua'), 'https://amzn.to/3abc');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { convertMercadoLivre } from '../src/affiliates/mercadolivre.ts';
import { normalizeProductUrl, parseSessionCookie } from '../src/affiliates/mlsession.ts';
import { FAKE, bodyOf, headerOf, makeCtx } from './helpers.ts';

const TAGS = 'https://www.mercadolivre.com.br/affiliate-program/api/v2/stripe/user/tags';
const LINKS = 'https://www.mercadolivre.com.br/affiliate-program/api/v2/stripe/user/links';
const PRODUCT = 'https://www.mercadolivre.com.br/legging-lupo/up/MLBU123?pdp_filters=item_id%3AMLB1&matt_tool_id=1#polycard_client=x';
const CLEAN = 'https://www.mercadolivre.com.br/legging-lupo/up/MLBU123';

// token = base64 de "ssid=sessao-de-teste"
const SESSION_ML = { ...FAKE.ml, token: Buffer.from('ssid=sessao-de-teste').toString('base64'), sessionLinks: 'sim' };
const SETTINGS = { ...FAKE, ml: SESSION_ML };

const json = (status: number, body: unknown, cookies: string[] = []) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status, headers });
};
const tagsOk = () => json(200, { tags: [{ tag: 'tag-ml-teste', in_use: true }, { tag: 'outra', in_use: false }] }, ['_csrf=csrf%2D123; Path=/; HttpOnly', '_d2id=d2; Path=/']);
const linkOk = () => json(200, { id: 'abc123', created: true, tag: 'tag-ml-teste', short_url: 'https://meli.la/abc123', long_url: 'https://www.mercadolivre.com.br/social/x?matt_word=y', title: 'Legging Lupo' });

test('parseSessionCookie aceita base64, cookie inteiro e só o valor do ssid', () => {
  assert.deepEqual([...parseSessionCookie(Buffer.from('ssid=abc-123').toString('base64'))], [['ssid', 'abc-123']]);
  assert.deepEqual([...parseSessionCookie('ssid=abc-123; outro=x')], [['ssid', 'abc-123'], ['outro', 'x']]);
  assert.deepEqual([...parseSessionCookie('ghy-120109-9X3QL2')], [['ssid', 'ghy-120109-9X3QL2']]);
  assert.equal(parseSessionCookie('   ').size, 0);
});

test('normalizeProductUrl tira busca e fragmento e recusa o que não é produto do Mercado Livre', () => {
  assert.equal(normalizeProductUrl(PRODUCT), CLEAN);
  assert.throws(() => normalizeProductUrl('https://www.amazon.com.br/dp/B0'), /Mercado Livre/);
  assert.throws(() => normalizeProductUrl('https://www.mercadolivre.com.br/social/alguem?matt_word=x'), /já é de afiliado/);
  assert.throws(() => normalizeProductUrl('isto nao e link'), /inválido/);
});

test('com a sessão: cria o link meli.la com o mesmo pedido da barra de afiliados', async () => {
  const { ctx, calls } = makeCtx((url) => (url === TAGS ? tagsOk() : url === LINKS ? linkOk() : {}), SETTINGS);
  ctx.mlGapMs = 0;
  const r = await convertMercadoLivre(PRODUCT, ctx);

  assert.equal(r.affiliateUrl, 'https://meli.la/abc123');
  assert.equal(r.method, 'session');
  assert.deepEqual(r.warnings, []);

  assert.equal(calls.length, 2);
  const [get, post] = calls;
  assert.equal(get.url, TAGS);
  assert.match(headerOf(get, 'cookie'), /ssid=sessao-de-teste/);

  assert.equal(post.url, LINKS);
  assert.equal(post.init?.method, 'POST');
  assert.deepEqual(bodyOf(post), { url: CLEAN, tag: 'tag-ml-teste' });
  assert.equal(headerOf(post, 'x-csrf-token'), 'csrf-123', 'o token CSRF vem do cookie _csrf entregue pelo servidor');
  assert.match(headerOf(post, 'cookie'), /ssid=sessao-de-teste/);
  assert.match(headerOf(post, 'cookie'), /_csrf=csrf%2D123/);
  assert.equal(headerOf(post, 'content-type'), 'application/json');
});

test('a sessão é reaproveitada entre links do mesmo lote', async () => {
  const { ctx, calls } = makeCtx((url) => (url === TAGS ? tagsOk() : linkOk()), SETTINGS);
  ctx.mlGapMs = 0;
  await convertMercadoLivre(PRODUCT, ctx);
  await convertMercadoLivre('https://produto.mercadolivre.com.br/MLB-9-tenis-_JM', ctx);
  assert.equal(calls.filter((c) => c.url === TAGS).length, 1, 'só uma consulta de etiquetas');
  assert.equal(calls.filter((c) => c.url === LINKS).length, 2);
});

test('sessão expirada: cai para o link longo e avisa o motivo', async () => {
  const { ctx } = makeCtx((url) => (url === TAGS ? json(401, { message: 'unauthorized' }) : {}), SETTINGS);
  ctx.mlGapMs = 0;
  const r = await convertMercadoLivre(PRODUCT, ctx);
  const u = new URL(r.affiliateUrl);
  assert.equal(r.method, 'url-params');
  assert.equal(u.searchParams.get('matt_word'), 'tag-ml-teste');
  assert.equal(u.searchParams.get('matt_tool'), '12345');
  assert.ok(r.warnings.some((w) => /Link curto meli\.la não gerado/.test(w) && /expirou/.test(w)), r.warnings.join(' | '));
  assert.ok(r.warnings.some((w) => /não validado com venda real/.test(w)));
});

test('etiqueta que não existe na conta: não cria nada e lista as disponíveis', async () => {
  const { ctx, calls } = makeCtx((url) => (url === TAGS ? tagsOk() : linkOk()), { ...SETTINGS, ml: { ...SESSION_ML, tag: 'inexistente' } });
  ctx.mlGapMs = 0;
  const r = await convertMercadoLivre(PRODUCT, ctx);
  assert.equal(r.method, 'url-params');
  assert.ok(r.warnings.some((w) => /"inexistente" não existe/.test(w) && /tag-ml-teste, outra/.test(w)));
  assert.equal(calls.some((c) => c.url === LINKS), false);
});

test('o Mercado Livre recusa o produto: cai para o link longo com a mensagem dele', async () => {
  const { ctx } = makeCtx((url) => (url === TAGS ? tagsOk() : json(400, { error: { message: 'URL Invalid.', error_code: 100 } })), SETTINGS);
  ctx.mlGapMs = 0;
  const r = await convertMercadoLivre('https://www.mercadolivre.com.br/ofertas', ctx);
  assert.equal(r.method, 'url-params');
  assert.ok(r.warnings.some((w) => /URL Invalid/.test(w)));
});

test('CSRF velho (403): refaz a sessão uma vez e consegue', async () => {
  let posts = 0;
  const { ctx, calls } = makeCtx((url) => {
    if (url === TAGS) return tagsOk();
    posts++;
    return posts === 1 ? json(403, { message: 'invalid csrf' }) : linkOk();
  }, SETTINGS);
  ctx.mlGapMs = 0;
  const r = await convertMercadoLivre(PRODUCT, ctx);
  assert.equal(r.affiliateUrl, 'https://meli.la/abc123');
  assert.equal(calls.filter((c) => c.url === TAGS).length, 2, 'a sessão foi renovada');
  assert.equal(posts, 2);
});

test('desligado nas configurações ou sem token: nem chama o Mercado Livre', async () => {
  const off = makeCtx(() => ({}), { ...SETTINGS, ml: { ...SESSION_ML, sessionLinks: 'não' } });
  assert.equal((await convertMercadoLivre(PRODUCT, off.ctx)).method, 'url-params');
  assert.equal(off.calls.length, 0);

  const semToken = makeCtx(() => ({}), { ...SETTINGS, ml: { ...SESSION_ML, token: '' } });
  assert.equal((await convertMercadoLivre(PRODUCT, semToken.ctx)).method, 'url-params');
  assert.equal(semToken.calls.length, 0);
});

test('um lote respeita o intervalo mínimo entre os links criados', async () => {
  const { ctx } = makeCtx((url) => (url === TAGS ? tagsOk() : linkOk()), SETTINGS);
  ctx.mlGapMs = 60;
  const t0 = Date.now();
  await Promise.all([convertMercadoLivre(PRODUCT, ctx), convertMercadoLivre(CLEAN + '2', ctx), convertMercadoLivre(CLEAN + '3', ctx)]);
  assert.ok(Date.now() - t0 >= 110, `esperava ao menos ~120 ms de espaçamento, levou ${Date.now() - t0} ms`);
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.ts';
import { exposedWithoutPassword } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { insertItem } from '../src/repo.ts';
import { FAKE, fakeFetch } from './helpers.ts';

function fakeGateway() {
  const g: any = new EventEmitter();
  g.status = { state: 'disconnected' };
  g.isConnected = () => false;
  g.start = async () => {};
  g.stop = async () => {};
  g.logout = async () => {};
  g.requestPairing = async () => {};
  g.restartForQr = async () => {};
  g.sendCard = async () => 'id';
  g.listGroups = async () => [{ jid: '1@g.us', name: 'Grupo A' }];
  g.resolveChannel = async (link: string) => {
    if (!link.includes('channel/')) throw new Error('Link de canal inválido.');
    return { jid: '120363000000000000@newsletter', name: 'Canal Teste', subscribers: 13 };
  };
  return g;
}

async function boot(extra: { panelPassword?: string; tunnelSecret?: string } = {}) {
  // As credenciais de teste entram pelo ambiente, como entram a partir do .env.
  process.env.SHOPEE_APP_ID = FAKE.shopee.appId;
  process.env.SHOPEE_APP_SECRET = 'segredo-super-secreto-xyz9';
  process.env.MAGALU_STORE = FAKE.magalu.store;
  const { fetchFn } = fakeFetch(() => ({}));
  const ctxApp = await createApp({ db: openDb(':memory:'), gateway: fakeGateway(), fetchFn, ...extra });
  return ctxApp;
}

test('o servidor sobe, serve o painel e responde o estado', async () => {
  const { app } = await boot();
  const home = await app.inject({ url: '/' });
  assert.equal(home.statusCode, 200);
  assert.match(home.body, /Só Achado Bom/);
  assert.equal((await app.inject({ url: '/app.js' })).statusCode, 200);
  assert.equal((await app.inject({ url: '/style.css' })).statusCode, 200);

  const state = (await app.inject({ url: '/api/state' })).json();
  assert.equal(state.wa.state, 'disconnected');
  assert.equal(state.schedule.running, false, 'começa pausado');
  assert.equal(state.schedule.start, '08:00');
  assert.equal(state.schedule.end, '20:00');
  assert.equal(state.schedule.intervalMin, 5);

  const cats = (await app.inject({ url: '/api/categories' })).json();
  assert.equal(cats.categories.length, 17);
  await app.close();
});

test('programação: salva, valida, pausa e retoma', async () => {
  const { app } = await boot();
  const bad = await app.inject({ method: 'PUT', url: '/api/schedule', payload: { start: '25:00' } });
  assert.equal(bad.statusCode, 400);

  const ok = await app.inject({
    method: 'PUT',
    url: '/api/schedule',
    payload: { start: '09:00', end: '18:00', intervalMin: 10, categories: ['tenis-corrida', 'suplementos-esportivos'] },
  });
  assert.equal(ok.statusCode, 200);
  const s = (await app.inject({ url: '/api/schedule' })).json();
  assert.deepEqual([s.start, s.end, s.intervalMin, s.categories], ['09:00', '18:00', 10, ['tenis-corrida', 'suplementos-esportivos']]);

  assert.equal((await app.inject({ method: 'POST', url: '/api/schedule/resume' })).json().running, true);
  assert.equal((await app.inject({ method: 'POST', url: '/api/schedule/pause' })).json().running, false);
  await app.close();
});

test('geração em lote: respeita o limite de 10 links; importação de planilha', async () => {
  const { app } = await boot();
  const onze = Array.from({ length: 11 }, (_, i) => `https://loja.com/p/${i}`);
  const r = await app.inject({ method: 'POST', url: '/api/generate', payload: { textLinks: onze } });
  assert.equal(r.statusCode, 400);
  assert.match(r.json().error, /10 links/);

  const vazio = await app.inject({ method: 'POST', url: '/api/generate', payload: { textLinks: [] } });
  assert.equal(vazio.statusCode, 400);

  const imp = await app.inject({
    method: 'POST',
    url: '/api/import?filename=lista.csv',
    headers: { 'content-type': 'application/octet-stream' },
    payload: Buffer.from('https://a.com/1\nhttps://b.com/2'),
  });
  assert.equal(imp.statusCode, 200);
  assert.deepEqual(imp.json().links, ['https://a.com/1', 'https://b.com/2']);

  const grande = await app.inject({
    method: 'POST',
    url: '/api/import?filename=grande.csv',
    headers: { 'content-type': 'application/octet-stream' },
    payload: Buffer.from(Array.from({ length: 51 }, (_, i) => `https://a.com/${i}`).join('\n')),
  });
  assert.equal(grande.statusCode, 400);
  assert.match(grande.json().error, /50 links/);
  await app.close();
});

test('configurações: segredos nunca saem completos e podem ser editados', async () => {
  const { app } = await boot();
  const res = await app.inject({ url: '/api/settings' });
  assert.ok(!res.body.includes('segredo-super-secreto-xyz9'), 'o segredo não pode aparecer inteiro');
  const settings = res.json();
  assert.equal(settings.affiliates.shopee.appId, '111');
  assert.equal(settings.affiliates.shopee.appSecret, '••••xyz9');
  assert.equal(settings.affiliates.magalu.store, 'minhaloja');

  // Salvar com o segredo mascarado mantém o segredo; trocar a loja do Magalu muda de verdade.
  const put = await app.inject({
    method: 'PUT',
    url: '/api/settings',
    payload: { affiliates: { shopee: { appSecret: '••••xyz9' }, magalu: { store: 'outraloja' } } },
  });
  assert.equal(put.json().affiliates.magalu.store, 'outraloja');
  assert.equal(put.json().affiliates.shopee.appSecret, '••••xyz9');

  const teste = await app.inject({ method: 'POST', url: '/api/convert-test', payload: { url: 'https://www.magazineluiza.com.br/x/p/abc/' } });
  assert.equal(teste.json().affiliateUrl, 'https://www.magazinevoce.com.br/magazineoutraloja/x/p/abc/');
  await app.close();
});

test('destinos: cadastra canal por link, marca/desmarca e remove', async () => {
  const { app } = await boot();
  const ruim = await app.inject({ method: 'POST', url: '/api/destinations/channel', payload: { link: 'bobagem' } });
  assert.equal(ruim.statusCode, 400);

  const ok = await app.inject({ method: 'POST', url: '/api/destinations/channel', payload: { link: 'https://whatsapp.com/channel/0029VbEXEMPLO' } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().destination.name, 'Canal Teste');
  assert.equal(ok.json().destination.active, true);

  const id = ok.json().destination.id;
  const off = await app.inject({ method: 'PATCH', url: `/api/destinations/${id}`, payload: { active: false } });
  assert.equal(off.json().destinations[0].active, false);

  const grupos = await app.inject({ method: 'POST', url: '/api/destinations/groups/sync' });
  assert.equal(grupos.json().count, 1);
  assert.equal(grupos.json().destinations.find((d: any) => d.type === 'group').active, false, 'grupo novo entra desmarcado');

  const del = await app.inject({ method: 'DELETE', url: `/api/destinations/${id}` });
  assert.equal(del.json().destinations.some((d: any) => d.id === id), false);
  await app.close();
});

test('fila: edita, valida categoria e recusa enviar sem WhatsApp conectado', async () => {
  const { app, db } = await boot();
  const item = insertItem(db, { sourceUrl: 'https://x/1', affiliateUrl: 'https://a/1', name: 'Whey', imageUrl: 'https://img/1.jpg', priceTo: 100, priceFrom: 150 });
  assert.equal(item.discount, 33);

  const invalida = await app.inject({ method: 'PATCH', url: `/api/queue/${item.id}`, payload: { category: 'inexistente' } });
  assert.equal(invalida.statusCode, 400);

  const edit = await app.inject({ method: 'PATCH', url: `/api/queue/${item.id}`, payload: { category: 'suplementos-esportivos', priceFrom: '200', name: 'Whey 900g' } });
  assert.equal(edit.statusCode, 200);
  assert.equal(edit.json().category, 'suplementos-esportivos');
  assert.equal(edit.json().discount, 50, 'o desconto é recalculado');

  const list = (await app.inject({ url: '/api/queue?status=pending' })).json();
  assert.equal(list.items.length, 1);
  assert.equal(list.counts.pending, 1);

  const caption = (await app.inject({ url: `/api/queue/${item.id}/caption` })).json().caption;
  assert.match(caption, /Whey 900g/);
  assert.match(caption, /Desconto: 50%/);

  const enviar = await app.inject({ method: 'POST', url: `/api/queue/${item.id}/send-now` });
  assert.equal(enviar.statusCode, 400);
  assert.match(enviar.json().error, /destino|conectado/i);
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/queue/${item.id}` })).statusCode, 200);
  await app.close();
});

test('na nuvem: com senha o painel exige login, e o /healthz fica aberto', async () => {
  const { app } = await boot({ panelPassword: 'senha-longa-de-teste' });
  const basic = (pass: string) => ({ authorization: 'Basic ' + Buffer.from(`qualquer:${pass}`).toString('base64') });

  const saude = await app.inject({ url: '/healthz' });
  assert.equal(saude.statusCode, 200);
  assert.deepEqual(saude.json(), { ok: true });
  assert.equal(saude.body.includes('wa'), false, 'o /healthz não revela nada do painel');

  assert.equal((await app.inject({ url: '/' })).statusCode, 401, 'sem senha');
  assert.equal((await app.inject({ url: '/api/state' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/settings', headers: basic('errada') })).statusCode, 401, 'senha errada');
  assert.equal((await app.inject({ url: '/api/state', headers: basic('senha-longa-de-teste') })).statusCode, 200);
  assert.equal((await app.inject({ url: '/', headers: basic('senha-longa-de-teste') })).statusCode, 200);
  await app.close();
});

test('painel exposto na rede sem senha é recusado; local sem senha continua valendo', () => {
  assert.equal(exposedWithoutPassword('0.0.0.0', ''), true);
  assert.equal(exposedWithoutPassword('192.168.0.10', ''), true);
  assert.equal(exposedWithoutPassword('0.0.0.0', 'uma-senha'), false);
  assert.equal(exposedWithoutPassword('127.0.0.1', ''), false);
  assert.equal(exposedWithoutPassword('localhost', ''), false);
});

test('com o túnel da Cloudflare ligado, o painel sem senha também é recusado', () => {
  assert.equal(exposedWithoutPassword('127.0.0.1', '', 'segredo-do-tunel'), true);
  assert.equal(exposedWithoutPassword('127.0.0.1', 'uma-senha', 'segredo-do-tunel'), false);
  assert.equal(exposedWithoutPassword('127.0.0.1', '', ''), false);
});

const TUNEL = 'segredo-do-tunel-de-teste';
const SENHA = 'senha-longa-de-teste';
const basicAuth = (pass: string) => ({ authorization: 'Basic ' + Buffer.from(`qualquer:${pass}`).toString('base64') });
const viaTunel = (extra: Record<string, string> = {}) => ({ host: 'abc-def.trycloudflare.com', 'x-tunnel-secret': TUNEL, 'x-client-ip': '203.0.113.7', ...extra });

test('túnel: só o Worker (segredo certo) entra com Host de fora, e ainda precisa da senha', async () => {
  const { app } = await boot({ panelPassword: SENHA, tunnelSecret: TUNEL });

  // Host de fora sem o segredo, ou com segredo errado: nem chega na senha.
  const semSegredo = await app.inject({ url: '/api/state', headers: { host: 'abc-def.trycloudflare.com', ...basicAuth(SENHA) } });
  assert.equal(semSegredo.statusCode, 403);
  const errado = await app.inject({ url: '/api/state', headers: viaTunel({ 'x-tunnel-secret': 'outro-segredo', ...basicAuth(SENHA) }) });
  assert.equal(errado.statusCode, 403);

  // Segredo certo, mas sem a senha do painel.
  assert.equal((await app.inject({ url: '/api/state', headers: viaTunel() })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/state', headers: viaTunel(basicAuth('errada')) })).statusCode, 401);

  // Segredo certo e senha certa.
  const ok = await app.inject({ url: '/api/state', headers: viaTunel(basicAuth(SENHA)) });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().wa.state, 'disconnected');

  // O acesso local continua como antes (sem segredo de túnel).
  assert.equal((await app.inject({ url: '/api/state', headers: basicAuth(SENHA) })).statusCode, 200);
  await app.close();
});

test('túnel sem TUNNEL_SECRET configurado nunca deixa um Host de fora entrar', async () => {
  const { app } = await boot({ panelPassword: SENHA, tunnelSecret: '' });
  // Cabeçalho vazio ou ausente não pode "bater" com um segredo vazio.
  const a = await app.inject({ url: '/api/state', headers: { host: 'abc.trycloudflare.com', 'x-tunnel-secret': '', ...basicAuth(SENHA) } });
  assert.equal(a.statusCode, 403);
  const b = await app.inject({ url: '/api/state', headers: { host: 'abc.trycloudflare.com', ...basicAuth(SENHA) } });
  assert.equal(b.statusCode, 403);
  await app.close();
});

test('túnel: erros de senha repetidos bloqueiam aquele IP por um tempo; acerto zera a conta', async () => {
  const { app } = await boot({ panelPassword: SENHA, tunnelSecret: TUNEL });
  const tentar = (pass: string, ip = '203.0.113.7') => app.inject({ url: '/api/state', headers: viaTunel({ 'x-client-ip': ip, ...basicAuth(pass) }) });

  // 7 erros seguidos e um acerto: a conta volta a zero.
  for (let i = 0; i < 7; i++) assert.equal((await tentar('errada')).statusCode, 401);
  assert.equal((await tentar(SENHA)).statusCode, 200);
  for (let i = 0; i < 7; i++) assert.equal((await tentar('errada')).statusCode, 401, 'depois do acerto a conta recomeça');

  // 8º erro seguido: a partir daqui, nem a senha certa passa.
  assert.equal((await tentar('errada')).statusCode, 401);
  const bloqueado = await tentar(SENHA);
  assert.equal(bloqueado.statusCode, 429);
  assert.match(bloqueado.json().error, /tentativas/i);

  // Pedidos sem senha (o convite do navegador, as checagens do supervisor) não contam como erro.
  for (let i = 0; i < 12; i++) {
    const semSenha = await app.inject({ url: '/api/state', headers: viaTunel({ 'x-client-ip': '192.0.2.50' }) });
    assert.equal(semSenha.statusCode, 401);
  }

  // Outro IP não é afetado, e o acesso local nunca é barrado por isso.
  assert.equal((await tentar(SENHA, '198.51.100.9')).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/state', headers: basicAuth(SENHA) })).statusCode, 200);
  await app.close();
});

test('rejeita Host que não é local (proteção contra DNS rebinding)', async () => {
  const { app } = await boot();
  const r = await app.inject({ url: '/api/state', headers: { host: 'site-malicioso.com' } });
  assert.equal(r.statusCode, 403);
  await app.close();
});

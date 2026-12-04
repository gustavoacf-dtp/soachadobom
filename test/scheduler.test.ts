import assert from 'node:assert/strict';
import test from 'node:test';
import { openDb } from '../src/db.ts';
import { getItem, insertItem, listDestinations, setDestinationActive, upsertDestination } from '../src/repo.ts';
import { DEFAULT_SCHEDULE, evaluate, inWindow, minutesOfDay, parseHm, Scheduler, validateSchedule } from '../src/scheduler.ts';

const TZ = 'America/Sao_Paulo';
// Brasília = UTC-3: 15:00Z é meio-dia.
const at = (utc: string) => new Date(`2026-12-04T${utc}:00Z`);

test('parseHm e janela de horário (inclusive a que atravessa a meia-noite)', () => {
  assert.equal(parseHm('08:00'), 480);
  assert.equal(parseHm('8:05'), 485);
  assert.equal(parseHm('24:00'), null);
  assert.equal(parseHm('abc'), null);

  assert.equal(inWindow(480, 480, 1200), true, 'o início conta');
  assert.equal(inWindow(1200, 480, 1200), false, 'o término não conta');
  assert.equal(inWindow(300, 480, 1200), false);
  assert.equal(inWindow(1380, 1320, 360), true, 'noturna: 23:00 dentro de 22:00-06:00');
  assert.equal(inWindow(120, 1320, 360), true);
  assert.equal(inWindow(720, 1320, 360), false);
});

test('minutesOfDay usa o fuso de Brasília', () => {
  assert.equal(minutesOfDay(at('15:00'), TZ), 12 * 60);
  assert.equal(minutesOfDay(at('02:30'), TZ), 23 * 60 + 30, '02:30 UTC = 23:30 do dia anterior em Brasília');
});

test('evaluate: pausada, fora do horário, aguardando intervalo e hora de enviar', () => {
  const s = { ...DEFAULT_SCHEDULE, running: true };
  assert.equal(evaluate(at('15:00'), { ...s, running: false }, TZ).reason, 'paused');
  assert.equal(evaluate(at('23:30'), s, TZ).reason, 'outside-window'); // 20:30 em Brasília
  assert.equal(evaluate(at('10:00'), s, TZ).reason, 'outside-window'); // 07:00 em Brasília
  assert.equal(evaluate(at('15:00'), s, TZ).reason, 'due');

  const last = at('15:00').getTime();
  const waiting = evaluate(new Date(last + 2 * 60_000), { ...s, lastSentAt: last }, TZ);
  assert.equal(waiting.reason, 'waiting-interval');
  assert.equal(waiting.nextAt, last + 5 * 60_000);
  assert.equal(evaluate(new Date(last + 5 * 60_000), { ...s, lastSentAt: last }, TZ).reason, 'due');
});

test('validateSchedule aceita horário e intervalo válidos e recusa os inválidos', () => {
  const ok = validateSchedule({ start: '9:00', end: '21:30', intervalMin: 10, categories: ['tenis-corrida'] }, DEFAULT_SCHEDULE);
  assert.equal(ok.start, '09:00');
  assert.equal(ok.end, '21:30');
  assert.equal(ok.intervalMin, 10);
  assert.deepEqual(ok.categories, ['tenis-corrida']);
  assert.equal(ok.running, false, 'não liga a automação sozinho');

  assert.throws(() => validateSchedule({ start: '25:00' }, DEFAULT_SCHEDULE), /Horário inválido/);
  assert.throws(() => validateSchedule({ start: '08:00', end: '08:00' }, DEFAULT_SCHEDULE), /diferente/);
  assert.throws(() => validateSchedule({ intervalMin: 0 }, DEFAULT_SCHEDULE), /intervalo/i);
  assert.throws(() => validateSchedule({ intervalMin: 1.5 }, DEFAULT_SCHEDULE), /intervalo/i);
});

// ---------- agendador completo, com WhatsApp falso ----------

function setup() {
  const db = openDb(':memory:');
  const sent: Array<{ jid: string; caption: string }> = [];
  const env = { connected: true, failWith: null as string | null, now: Date.parse('2026-12-04T15:00:00Z') };
  const gateway = {
    isConnected: () => env.connected,
    async sendCard(jid: string, _image: Buffer, caption: string) {
      if (env.failWith) throw new Error(env.failWith);
      sent.push({ jid, caption });
      return `msg-${sent.length}`;
    },
  };
  const scheduler = new Scheduler({
    db,
    gateway,
    buildMessage: async (item) => ({ image: Buffer.from('img'), caption: `legenda-${item.id}` }),
    now: () => new Date(env.now),
    sleep: async () => {},
    tz: TZ,
  });
  const add = (category: string | null, extra: Record<string, unknown> = {}) =>
    insertItem(db, { sourceUrl: `https://loja/${Math.random()}`, category, affiliateUrl: 'https://afiliado', name: 'Produto', imageUrl: 'https://img', priceTo: 10, ...extra });
  return { db, sent, env, scheduler, add };
}

test('pausada por padrão: nada é enviado até retomar', async () => {
  const { db, sent, scheduler, add } = setup();
  upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);
  add('suplementos-esportivos');
  assert.equal(scheduler.getSchedule().running, false);
  await scheduler.tick();
  assert.equal(sent.length, 0);
  assert.equal(scheduler.state.reason, 'paused');
});

test('envia só itens das categorias marcadas, um por intervalo, em ordem', async () => {
  const { db, sent, env, scheduler, add } = setup();
  upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);
  const yoga = add('yoga-pilates-alongamento');
  const sup1 = add('suplementos-esportivos');
  const sup2 = add('suplementos-esportivos');
  const semCat = add(null);

  scheduler.saveSettings({ categories: ['suplementos-esportivos'] });
  scheduler.setRunning(true);

  await scheduler.tick();
  assert.deepEqual(sent.map((s) => s.caption), [`legenda-${sup1.id}`]);

  await scheduler.tick(); // ainda dentro do intervalo de 5 min
  assert.equal(sent.length, 1);
  assert.equal(scheduler.state.reason, 'waiting-interval');

  env.now += 5 * 60_000;
  await scheduler.tick();
  assert.deepEqual(sent.map((s) => s.caption), [`legenda-${sup1.id}`, `legenda-${sup2.id}`]);

  env.now += 5 * 60_000;
  await scheduler.tick(); // não sobrou nada elegível
  assert.equal(sent.length, 2);
  assert.equal(scheduler.state.reason, 'empty-queue');

  assert.equal(getItem(db, sup1.id)?.status, 'sent');
  assert.equal(getItem(db, sup2.id)?.status, 'sent');
  assert.equal(getItem(db, yoga.id)?.status, 'pending', 'categoria não marcada nunca é enviada');
  assert.equal(getItem(db, semCat.id)?.status, 'pending', 'item sem categoria não passa quando há seleção');
});

test('com "Todas" envia qualquer categoria', async () => {
  const { db, sent, scheduler, add } = setup();
  upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);
  const a = add('yoga-pilates-alongamento');
  scheduler.setRunning(true);
  await scheduler.tick();
  assert.deepEqual(sent.map((s) => s.caption), [`legenda-${a.id}`]);
});

test('fora do horário, sem conexão ou sem destino ativo: não envia e não perde o item', async () => {
  const { db, sent, env, scheduler, add } = setup();
  const dest = upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);
  const item = add('suplementos-esportivos');
  scheduler.setRunning(true);

  env.now = Date.parse('2026-12-04T23:30:00Z'); // 20:30 em Brasília
  await scheduler.tick();
  assert.equal(scheduler.state.reason, 'outside-window');

  env.now = Date.parse('2026-12-04T15:00:00Z');
  env.connected = false;
  await scheduler.tick();
  assert.equal(scheduler.state.reason, 'no-connection');

  env.connected = true;
  setDestinationActive(db, dest.id, false);
  await scheduler.tick();
  assert.equal(scheduler.state.reason, 'no-destination');

  assert.equal(sent.length, 0);
  assert.equal(getItem(db, item.id)?.status, 'pending');
});

test('envia a mesma mensagem para todos os destinos marcados', async () => {
  const { db, sent, scheduler, add } = setup();
  upsertDestination(db, { jid: 'canal@newsletter', type: 'channel', name: 'Canal' }, true);
  upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);
  upsertDestination(db, { jid: 'g2@g.us', type: 'group', name: 'Grupo 2' }, false);
  const item = add('suplementos-esportivos');
  scheduler.setRunning(true);
  await scheduler.tick();
  assert.deepEqual(sent.map((s) => s.jid).sort(), ['canal@newsletter', 'g1@g.us']);
  assert.ok(sent.every((s) => s.caption === `legenda-${item.id}`));
  assert.equal(listDestinations(db).length, 3);
});

test('falha de envio marca o item como falhou, com o motivo', async () => {
  const { db, env, scheduler, add } = setup();
  upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);
  const item = add('suplementos-esportivos');
  env.failWith = 'sem conexão com o servidor';
  scheduler.setRunning(true);
  await scheduler.tick();
  const after = getItem(db, item.id);
  assert.equal(after?.status, 'failed');
  assert.match(after?.error ?? '', /sem conexão com o servidor/);
});

test('enviar agora ignora pausa e horário, mas exige conexão, destino e item completo', async () => {
  const { db, sent, env, scheduler, add } = setup();
  const item = add('suplementos-esportivos');
  await assert.rejects(scheduler.sendNow(item.id), /destino|canal/i);
  upsertDestination(db, { jid: 'g1@g.us', type: 'group', name: 'Grupo 1' }, true);

  env.connected = false;
  await assert.rejects(scheduler.sendNow(item.id), /não está conectado/);
  env.connected = true;

  const incompleto = add('suplementos-esportivos', { imageUrl: null });
  await assert.rejects(scheduler.sendNow(incompleto.id), /precisa de nome, foto/);

  const r = await scheduler.sendNow(item.id);
  assert.deepEqual(r, { sent: 1, failed: 0 });
  assert.equal(sent.length, 1);
  assert.equal(scheduler.getSchedule().running, false, 'continua pausada');
});

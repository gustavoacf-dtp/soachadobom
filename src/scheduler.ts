import { EventEmitter } from 'node:events';
import { normalizeSelection } from './categories.ts';
import { APP_TZ } from './config.ts';
import { getKv, setKv, type Db } from './db.ts';
import {
  getItem,
  listDestinations,
  listItems,
  logSend,
  pickNext,
  isReady,
  setStatus,
  type Destination,
  type QueueItem,
} from './repo.ts';
import type { Gateway } from './whatsapp/gateway.ts';

export interface Schedule {
  start: string; // "08:00"
  end: string; // "20:00"
  intervalMin: number;
  running: boolean;
  categories: string[];
  lastSentAt: number | null;
}

export const DEFAULT_SCHEDULE: Schedule = {
  start: '08:00',
  end: '20:00',
  intervalMin: 5,
  running: false, // começa pausado: nada é enviado sem você retomar
  categories: ['all'],
  lastSentAt: null,
};

export function parseHm(s: unknown): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

export function minutesOfDay(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

/** Janela [início, fim). Se o início for maior que o fim, a janela atravessa a meia-noite. */
export function inWindow(nowMin: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return true;
  return startMin < endMin ? nowMin >= startMin && nowMin < endMin : nowMin >= startMin || nowMin < endMin;
}

export type TickReason = 'paused' | 'outside-window' | 'waiting-interval' | 'due';

export function evaluate(now: Date, s: Schedule, tz: string = APP_TZ): { reason: TickReason; nextAt: number | null } {
  if (!s.running) return { reason: 'paused', nextAt: null };
  const startMin = parseHm(s.start) ?? 0;
  const endMin = parseHm(s.end) ?? 1440;
  if (!inWindow(minutesOfDay(now, tz), startMin, endMin)) return { reason: 'outside-window', nextAt: null };
  if (s.lastSentAt != null) {
    const due = s.lastSentAt + s.intervalMin * 60_000;
    if (now.getTime() < due) return { reason: 'waiting-interval', nextAt: due };
  }
  return { reason: 'due', nextAt: now.getTime() };
}

/** Valida o que veio da tela e devolve a programação completa (mantém running/lastSentAt). */
export function validateSchedule(input: any, current: Schedule): Schedule {
  const start = input?.start ?? current.start;
  const end = input?.end ?? current.end;
  const s = parseHm(start);
  const e = parseHm(end);
  if (s == null || e == null) throw new Error('Horário inválido: use o formato HH:MM.');
  if (s === e) throw new Error('O horário de término precisa ser diferente do de início.');
  const intervalMin = Number(input?.intervalMin ?? current.intervalMin);
  if (!Number.isInteger(intervalMin) || intervalMin < 1 || intervalMin > 720) {
    throw new Error('O intervalo deve ser um número inteiro de 1 a 720 minutos.');
  }
  return {
    ...current,
    start: `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`,
    end: `${String(Math.floor(e / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`,
    intervalMin,
    categories: normalizeSelection(input?.categories ?? current.categories),
  };
}

export interface SchedulerDeps {
  db: Db;
  gateway: Gateway;
  buildMessage: (item: QueueItem) => Promise<{ image: Buffer; caption: string }>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  tz?: string;
  /** Pausa entre um destino e outro, em ms. */
  destinationGapMs?: number;
}

export interface SchedulerState {
  reason: TickReason | 'no-connection' | 'no-destination' | 'empty-queue' | 'sending';
  detail: string;
  nextAt: number | null;
  lastItemId: number | null;
  lastOk: boolean | null;
  lastMessage: string | null;
}

const DETAIL: Record<SchedulerState['reason'], string> = {
  paused: 'Automação pausada.',
  'outside-window': 'Fora do horário programado.',
  'waiting-interval': 'Aguardando o intervalo entre envios.',
  due: 'Pronto para enviar.',
  'no-connection': 'Aguardando o WhatsApp conectar.',
  'no-destination': 'Nenhum canal ou grupo ativo para receber as divulgações.',
  'empty-queue': 'Nenhum item da fila combina com as categorias selecionadas.',
  sending: 'Enviando…',
};

export class Scheduler extends EventEmitter {
  private deps: SchedulerDeps;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  state: SchedulerState = { reason: 'paused', detail: DETAIL.paused, nextAt: null, lastItemId: null, lastOk: null, lastMessage: null };

  constructor(deps: SchedulerDeps) {
    super();
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  getSchedule(): Schedule {
    return { ...DEFAULT_SCHEDULE, ...getKv<Partial<Schedule>>(this.deps.db, 'schedule', {}) };
  }

  private put(s: Schedule): void {
    setKv(this.deps.db, 'schedule', s);
  }

  saveSettings(input: any): Schedule {
    const next = validateSchedule(input, this.getSchedule());
    this.put(next);
    this.refreshState();
    return next;
  }

  setRunning(running: boolean): Schedule {
    const next = { ...this.getSchedule(), running };
    this.put(next);
    this.refreshState();
    return next;
  }

  private setState(reason: SchedulerState['reason'], nextAt: number | null = null, extra: Partial<SchedulerState> = {}): void {
    this.state = { ...this.state, reason, detail: DETAIL[reason], nextAt, ...extra };
    this.emit('change');
  }

  /** Recalcula só o estado exibido (sem enviar nada). */
  refreshState(): void {
    if (this.busy) return;
    const ev = evaluate(this.now(), this.getSchedule(), this.deps.tz);
    this.setState(ev.reason, ev.nextAt);
  }

  snapshot() {
    return { ...this.getSchedule(), state: this.state };
  }

  start(intervalMs = 10_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((e) => this.setState('paused', null, { lastOk: false, lastMessage: (e as Error).message }));
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Uma passada do relógio: se for a hora, envia o próximo item elegível. */
  async tick(): Promise<void> {
    if (this.busy) return;
    const s = this.getSchedule();
    const ev = evaluate(this.now(), s, this.deps.tz);
    if (ev.reason !== 'due') return this.setState(ev.reason, ev.nextAt);

    if (!this.deps.gateway.isConnected()) return this.setState('no-connection');
    const dests = listDestinations(this.deps.db).filter((d) => d.active);
    if (!dests.length) return this.setState('no-destination');
    const item = pickNext(listItems(this.deps.db, 'pending', 1000), s.categories);
    if (!item) return this.setState('empty-queue');

    this.put({ ...s, lastSentAt: this.now().getTime() });
    await this.dispatch(item, dests);
  }

  /** Envio manual de um item (botão "enviar agora"): ignora pausa, horário e intervalo. */
  async sendNow(id: number): Promise<{ sent: number; failed: number }> {
    if (this.busy) throw new Error('Já existe um envio em andamento.');
    if (!this.deps.gateway.isConnected()) throw new Error('O WhatsApp não está conectado.');
    const dests = listDestinations(this.deps.db).filter((d) => d.active);
    if (!dests.length) throw new Error('Marque pelo menos um canal ou grupo como destino.');
    const item = getItem(this.deps.db, id);
    if (!item) throw new Error('Item não encontrado.');
    if (!isReady(item)) throw new Error('O item precisa de nome, foto e link de afiliado.');
    if (item.status === 'sending') throw new Error('Esse item já está sendo enviado.');
    return this.dispatch(item, dests);
  }

  private async dispatch(item: QueueItem, dests: Destination[]): Promise<{ sent: number; failed: number }> {
    const { db, gateway } = this.deps;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const gap = this.deps.destinationGapMs ?? 2000;
    this.busy = true;
    setStatus(db, item.id, 'sending');
    this.setState('sending', null, { lastItemId: item.id });
    let sent = 0;
    let failed = 0;
    let lastError: string | null = null;
    try {
      const { image, caption } = await this.deps.buildMessage(item);
      for (let i = 0; i < dests.length; i++) {
        const d = dests[i];
        try {
          const messageId = await gateway.sendCard(d.jid, image, caption);
          logSend(db, { queueId: item.id, destinationId: d.id, destinationName: d.name, ok: true, messageId });
          sent++;
        } catch (e) {
          lastError = (e as Error).message;
          logSend(db, { queueId: item.id, destinationId: d.id, destinationName: d.name, ok: false, error: lastError });
          failed++;
        }
        if (i < dests.length - 1) await sleep(gap);
      }
    } catch (e) {
      lastError = (e as Error).message;
      failed = dests.length;
    } finally {
      this.busy = false;
    }
    if (sent > 0) setStatus(db, item.id, 'sent', failed ? `Falhou em ${failed} destino(s): ${lastError}` : null);
    else setStatus(db, item.id, 'failed', lastError ?? 'Falha no envio.');
    this.refreshState();
    this.state = { ...this.state, lastItemId: item.id, lastOk: sent > 0, lastMessage: sent > 0 ? `Enviado a ${sent} destino(s).` : lastError };
    this.emit('change');
    return { sent, failed };
  }
}

import { EventEmitter } from 'node:events';
import type { ConvertContext, StoreId } from '../affiliates/types.ts';
import { APP_TZ } from '../config.ts';
import { getKv, setKv, type Db } from '../db.ts';
import { inWindow, minutesOfDay, parseHm } from '../scheduler.ts';
import { EMPTY_CURSOR, queryList, runDiscovery, type Cursor } from './engine.ts';
import { AVAILABLE_STORE_IDS, SOURCES } from './sources.ts';
import type { DiscoveryReport, DiscoverySettings, Source } from './types.ts';

/**
 * Padrão: ligada, em todas as lojas que dá para buscar, todos os dias das 07:00 às 20:00, a cada 5 minutos.
 * A cada rodada pouca coisa (2 consultas por loja, até 3 itens novos): em 5 minutos isso acompanha o ritmo de
 * envio e não martela as lojas. O limite de pendentes na fila segura o resto.
 */
export const DEFAULT_DISCOVERY: DiscoverySettings = {
  enabled: true,
  stores: AVAILABLE_STORE_IDS as DiscoverySettings['stores'],
  intervalMin: 5,
  windowStart: '07:00',
  windowEnd: '20:00',
  perRun: 3,
  maxPending: 60,
  minDiscount: 20,
  minRating: 4.5,
  minSales: 100,
  minReviews: 20,
  minPrice: null,
  maxPrice: null,
  repeatDays: 30,
  maxQueries: 2,
  excludeWords: '',
};

function num(input: unknown, label: string, min: number, max: number, integer = true): number {
  const n = Number(String(input).trim().replace(',', '.'));
  if (!Number.isFinite(n) || (integer && !Number.isInteger(n)) || n < min || n > max) {
    throw new Error(`${label}: informe ${integer ? 'um número inteiro' : 'um número'} de ${min} a ${max}.`);
  }
  return n;
}

function optionalPrice(input: unknown, label: string): number | null {
  if (input === null || input === undefined || String(input).trim() === '') return null;
  return num(input, label, 0, 1_000_000, false);
}

/** Valida o que veio da tela e devolve as regras completas. Campos ausentes mantêm o valor atual. */
export function validateDiscovery(input: any, current: DiscoverySettings, sources: Source[] = SOURCES): DiscoverySettings {
  const has = (k: string) => input != null && Object.prototype.hasOwnProperty.call(input, k);
  const next: DiscoverySettings = { ...current };

  if (has('enabled')) next.enabled = input.enabled === true || input.enabled === 'true';
  if (has('stores')) {
    const list = Array.isArray(input.stores) ? input.stores.map(String) : [];
    for (const id of list) {
      const src = sources.find((x) => x.id === id);
      if (!src) throw new Error(`Loja desconhecida: ${id}.`);
      if (src.unavailable) throw new Error(`${src.label} ainda não pode ser buscada: ${src.unavailable}`);
    }
    next.stores = [...new Set(list)] as StoreId[];
  }
  if (has('intervalMin')) next.intervalMin = num(input.intervalMin, 'Intervalo da busca (minutos)', 5, 1440);
  for (const [key, label] of [['windowStart', 'Horário de início da busca'], ['windowEnd', 'Horário de término da busca']] as const) {
    if (!has(key)) continue;
    const m = parseHm(input[key]);
    if (m == null) throw new Error(`${label}: use o formato HH:MM.`);
    next[key] = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  }
  if (next.windowStart === next.windowEnd) throw new Error('O horário de término da busca precisa ser diferente do de início.');
  if (has('perRun')) next.perRun = num(input.perRun, 'Itens por busca', 1, 30);
  if (has('maxPending')) next.maxPending = num(input.maxPending, 'Limite de pendentes na fila', 5, 500);
  if (has('minDiscount')) next.minDiscount = num(input.minDiscount, 'Desconto mínimo (%)', 0, 90);
  if (has('minRating')) next.minRating = num(input.minRating, 'Nota mínima', 0, 5, false);
  if (has('minSales')) next.minSales = num(input.minSales, 'Vendas mínimas', 0, 10_000_000);
  if (has('minReviews')) next.minReviews = num(input.minReviews, 'Avaliações mínimas', 0, 10_000_000);
  if (has('minPrice')) next.minPrice = optionalPrice(input.minPrice, 'Preço mínimo');
  if (has('maxPrice')) next.maxPrice = optionalPrice(input.maxPrice, 'Preço máximo');
  if (next.minPrice != null && next.maxPrice != null && next.minPrice > next.maxPrice) {
    throw new Error('O preço mínimo não pode ser maior que o máximo.');
  }
  if (has('repeatDays')) next.repeatDays = num(input.repeatDays, 'Não repetir produto por (dias)', 1, 365);
  if (has('maxQueries')) next.maxQueries = num(input.maxQueries, 'Consultas por busca', 1, 12);
  if (has('excludeWords')) {
    const w = String(input.excludeWords ?? '').trim();
    if (w.length > 500) throw new Error('A lista de palavras a evitar aceita até 500 caracteres.');
    next.excludeWords = w;
  }
  return next;
}

interface RunnerState {
  lastRunAt: number | null;
  report: DiscoveryReport | null;
  cursor: Cursor;
}

export interface RunnerDeps {
  db: Db;
  ctx: ConvertContext;
  /** Categorias marcadas na aba Automação (a busca só procura o que a fila pode enviar). */
  getSelection: () => string[];
  sources?: Source[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Fuso do horário da busca. Padrão: o do app (Brasília). */
  tz?: string;
}

/** Liga a busca ao relógio: de tempos em tempos, se estiver ligada, roda uma rodada e guarda o relatório. */
export class DiscoveryRunner extends EventEmitter {
  private deps: RunnerDeps;
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  busy = false;

  constructor(deps: RunnerDeps) {
    super();
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  getSettings(): DiscoverySettings {
    return { ...DEFAULT_DISCOVERY, ...getKv<Partial<DiscoverySettings>>(this.deps.db, 'discovery', {}) };
  }

  private getState(): RunnerState {
    const s = getKv<Partial<RunnerState>>(this.deps.db, 'discovery.state', {});
    return { lastRunAt: s.lastRunAt ?? null, report: s.report ?? null, cursor: s.cursor ?? { ...EMPTY_CURSOR, pages: {} } };
  }

  /** O relógio está dentro do horário diário da busca (07:00–20:00, por padrão)? */
  private inDailyWindow(t: number, s: DiscoverySettings): boolean {
    const start = parseHm(s.windowStart) ?? 0;
    const end = parseHm(s.windowEnd) ?? 1440;
    return inWindow(minutesOfDay(new Date(t), this.deps.tz ?? APP_TZ), start, end);
  }

  /** Quando a busca automática roda de novo: passado o intervalo e dentro do horário (senão, na abertura seguinte). */
  private nextRunAt(s: DiscoverySettings, last: number | null): number {
    let t = last != null ? last + s.intervalMin * 60_000 : this.now();
    t = Math.max(t, this.now());
    if (this.inDailyWindow(t, s)) return t;
    t = Math.ceil(t / 60_000) * 60_000;
    for (let i = 0; i < 24 * 60 + 1; i++, t += 60_000) if (this.inDailyWindow(t, s)) return t;
    return t;
  }

  saveSettings(input: unknown): DiscoverySettings {
    const next = validateDiscovery(input, this.getSettings(), this.deps.sources);
    setKv(this.deps.db, 'discovery', next);
    this.emit('change');
    return next;
  }

  snapshot() {
    const settings = this.getSettings();
    const state = this.getState();
    const selection = this.deps.getSelection();
    const nextAt = settings.enabled ? this.nextRunAt(settings, state.lastRunAt) : null;
    return {
      settings,
      busy: this.busy,
      windowOpen: this.inDailyWindow(this.now(), settings),
      lastRunAt: state.lastRunAt,
      nextAt,
      report: state.report,
      selection,
      queryCount: queryList(selection).length,
      stores: (this.deps.sources ?? SOURCES).map((s) => {
        const until = state.cursor.blocked?.[s.id] ?? 0;
        return { id: s.id, label: s.label, available: !s.unavailable, reason: s.unavailable, pausedUntil: until > this.now() ? until : null };
      }),
      // Assinatura para o painel (sem SSE, pelo túnel) saber quando buscar de novo.
      sig: `${settings.enabled ? 1 : 0}:${this.busy ? 1 : 0}:${state.lastRunAt ?? 0}:${state.report?.added ?? 0}`,
    };
  }

  /** Uma rodada completa. Nunca lança: o que deu errado vai no relatório. */
  async run(trigger: 'auto' | 'manual'): Promise<DiscoveryReport> {
    if (this.busy) throw new Error('Já existe uma busca em andamento.');
    this.busy = true;
    this.emit('change');
    const started = this.now();
    let report: DiscoveryReport;
    let cursor = this.getState().cursor;
    try {
      const r = await runDiscovery({
        db: this.deps.db,
        ctx: this.deps.ctx,
        settings: this.getSettings(),
        selection: this.deps.getSelection(),
        cursor,
        trigger,
        sources: this.deps.sources,
        now: this.deps.now,
        sleep: this.deps.sleep,
      });
      report = r.report;
      cursor = r.cursor;
    } catch (e) {
      report = { at: started, durationMs: Math.max(0, this.now() - started), trigger, skipped: null, queries: [], fetched: 0, accepted: 0, added: 0, rejected: {}, items: [], errors: [(e as Error).message] };
    }
    setKv(this.deps.db, 'discovery.state', { lastRunAt: started, report, cursor } satisfies RunnerState);
    this.busy = false;
    this.emit('change');
    return report;
  }

  /** Botão "Buscar agora": começa e devolve na hora (o resultado chega pelo relatório). */
  runNow(): void {
    if (this.busy) throw new Error('Já existe uma busca em andamento.');
    void this.run('manual');
  }

  /** Uma passada do relógio: se está ligada, dentro do horário e já passou o intervalo, busca. */
  async tick(): Promise<void> {
    if (this.busy) return;
    const s = this.getSettings();
    if (!s.enabled || !this.inDailyWindow(this.now(), s)) return;
    const last = this.getState().lastRunAt;
    if (last != null && this.now() < last + s.intervalMin * 60_000) return;
    await this.run('auto');
  }

  start(tickMs = 30_000, firstMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), tickMs);
    this.timer.unref();
    // A primeira conferência logo após subir, mas sem competir com a conexão do WhatsApp.
    this.first = setTimeout(() => void this.tick(), firstMs);
    this.first.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = null;
    this.first = null;
  }
}

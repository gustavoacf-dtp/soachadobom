import type { ServerResponse } from 'node:http';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { convertLink, resolveUrl, STORE_LABELS, type AffiliateSettings, type ConvertContext, type StoreId } from './affiliates/index.ts';
import { sessionEnabled } from './affiliates/mercadolivre.ts';
import { CATEGORY_OPTIONS, isValidCategory } from './categories.ts';
import { basicPassword, LOCAL_HOST_RE, LoginThrottle, sameSecret } from './access.ts';
import { APP_TZ, DATA_DIR, HOST, PANEL_PASSWORD, PUBLIC_DIR, TUNNEL_SECRET, USER_AGENT, WA_AUTH_DIR } from './config.ts';
import { getKv, openDb, setKv, type Db } from './db.ts';
import { linksFromFile, MAX_FILE_LINKS, MAX_TEXT_LINKS } from './importer.ts';
import { REJECTION_LABELS } from './discovery/judge.ts';
import { DiscoveryRunner, type RunnerDeps } from './discovery/runner.ts';
import { runBatch, type LinkResult } from './pipeline.ts';
import { buildCaption, DEFAULT_TEMPLATE } from './products/caption.ts';
import { buildCardImage } from './products/image.ts';
import {
  countsByStatus,
  deleteAutoPending,
  deleteItem,
  getItem,
  listDestinations,
  listItems,
  removeDestination,
  setDestinationActive,
  setStatus,
  updateItem,
  upsertDestination,
  type QueueItem,
} from './repo.ts';
import { Scheduler } from './scheduler.ts';
import {
  getTemplate,
  getWatermark,
  loadAffiliates,
  maskAffiliates,
  mergeAffiliates,
  saveAffiliates,
  setTemplate,
  setWatermark,
} from './settings.ts';
import { WhatsAppGateway } from './whatsapp/gateway.ts';

class HttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** O que já foi validado de verdade em cada programa (mostrado nas configurações). */
function validationFor(a: AffiliateSettings): Record<StoreId, { ok: boolean; note: string }> {
  return {
    shopee: { ok: true, note: 'Validado: API oficial devolve o link curto.' },
    awin: { ok: true, note: 'Validado: Link Builder da Awin devolve o link.' },
    aliexpress: { ok: true, note: 'Validado: gerado pela Awin (AliExpress BR & LATAM).' },
    magalu: { ok: true, note: 'Loja validada (abre); confira um produto real antes de divulgar.' },
    amazon: /-\d{2}$/.test(a.amazon.tag.trim())
      ? { ok: true, note: 'Tag no formato brasileiro (-20). O link usa ?tag=; a Creators API ainda não está integrada.' }
      : { ok: false, note: 'Confirme se a tag está correta (as brasileiras costumam terminar em -20).' },
    mercadolivre: sessionEnabled(a.ml)
      ? { ok: true, note: 'Link curto meli.la criado pela sua sessão, como na barra de afiliados. Se o token expirar, o app usa o link longo, com aviso.' }
      : { ok: false, note: 'Sem o token da sessão, o app usa o link longo, que ainda não foi validado com venda real.' },
    shein: { ok: false, note: 'Formato do link ainda não validado.' },
  };
}

export interface AppOptions {
  /** Senha do painel (HTTP Basic, qualquer usuário). Padrão: PANEL_PASSWORD do ambiente. */
  panelPassword?: string;
  /** Segredo que o Worker da Cloudflare envia no cabeçalho x-tunnel-secret. Padrão: TUNNEL_SECRET do ambiente. */
  tunnelSecret?: string;
  db?: Db;
  gateway?: WhatsAppGateway;
  fetchFn?: typeof fetch;
  logger?: boolean | { level: string };
  publicDir?: string;
  /** Só para testes: lojas e pausas falsas na busca automática. */
  discovery?: Pick<RunnerDeps, 'sources' | 'sleep' | 'now'>;
}

export async function createApp(opts: AppOptions = {}) {
  const db = opts.db ?? openDb(path.join(DATA_DIR, 'app.db'));
  const fetchFn = opts.fetchFn ?? fetch;
  let affiliates = loadAffiliates(db);
  const ctx = {
    fetchFn,
    cache: new Map<string, unknown>(),
    get settings() {
      return affiliates;
    },
  } as ConvertContext;

  // Se o programa caiu no meio de um envio, não sabemos se saiu: marca como falha para você conferir.
  db.prepare("UPDATE queue SET status = 'failed', error = 'Envio interrompido: confira o canal antes de reenviar.' WHERE status = 'sending'").run();

  function assignConnectionId(phone: string): number {
    const map = getKv<Record<string, number>>(db, 'wa.connections', {});
    if (!map[phone]) {
      map[phone] = Math.max(0, ...Object.values(map)) + 1;
      setKv(db, 'wa.connections', map);
    }
    return map[phone];
  }

  const gateway =
    opts.gateway ?? new WhatsAppGateway({ authDir: WA_AUTH_DIR, assignConnectionId, logLevel: process.env.WA_LOG_LEVEL });

  const buildMessage = async (item: QueueItem) => ({
    image: await buildCardImage(item.imageUrl as string, getWatermark(db), fetchFn),
    caption: buildCaption(getTemplate(db), item),
  });
  const scheduler = new Scheduler({ db, gateway, buildMessage });
  // A busca automática procura só nas categorias marcadas na aba Automação, as mesmas que a fila pode enviar.
  const discovery = new DiscoveryRunner({ db, ctx, getSelection: () => scheduler.getSchedule().categories, ...opts.discovery });

  // ---------- eventos em tempo real (SSE) ----------
  const clients = new Set<ServerResponse>();
  function broadcast(event: string, data: unknown): void {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  }
  gateway.on('status', (s) => broadcast('wa', s));
  scheduler.on('change', () => {
    broadcast('scheduler', scheduler.snapshot());
    broadcast('queue', countsByStatus(db));
  });
  discovery.on('change', () => {
    broadcast('discovery', discoveryPayload());
    broadcast('queue', countsByStatus(db));
  });
  const heartbeat = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
  }, 25_000);
  heartbeat.unref();

  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 2 * 1024 * 1024 });

  app.addHook('onClose', async () => {
    clearInterval(heartbeat);
    scheduler.stop();
    discovery.stop();
    for (const c of clients) c.end();
    clients.clear();
  });

  // Proteções do painel:
  //  - escutando só no computador, aceita Host local (contra DNS rebinding); com outro Host, só passa
  //    quem traz o segredo do túnel, ou seja, o Worker da Cloudflare;
  //  - se houver senha, exige login, e quem erra muitas vezes pelo túnel é barrado por um tempo.
  // /healthz fica aberto para saber se o app está de pé (não revela nada).
  const panelPassword = opts.panelPassword ?? PANEL_PASSWORD;
  const tunnelSecret = opts.tunnelSecret ?? TUNNEL_SECRET;
  const throttle = new LoginThrottle();
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz') return;
    let viaTunnel = false;
    if (HOST === '127.0.0.1' || HOST === 'localhost') {
      if (!LOCAL_HOST_RE.test((req.headers.host ?? '').toLowerCase())) {
        if (!sameSecret(req.headers['x-tunnel-secret'], tunnelSecret)) return reply.code(403).send({ error: 'Host não permitido.' });
        viaTunnel = true;
      }
    }
    if (panelPassword) {
      const ip = viaTunnel ? String(req.headers['x-client-ip'] ?? '') || 'desconhecido' : '';
      if (viaTunnel && throttle.isBlocked(ip)) {
        return reply.code(429).send({ error: 'Muitas tentativas de senha. Tente de novo em alguns minutos.' });
      }
      if (!sameSecret(basicPassword(req.headers.authorization), panelPassword)) {
        // Só conta como erro quem mandou uma senha errada: o primeiro pedido do navegador, sem senha,
        // é só o convite para digitar (e as checagens do supervisor também não têm senha).
        if (viaTunnel && req.headers.authorization) throttle.fail(ip);
        return reply.code(401).header('WWW-Authenticate', 'Basic realm="Só Achado Bom"').send('Autenticação necessária');
      }
      if (viaTunnel) throttle.clear(ip);
    }
  });

  app.setErrorHandler((err: any, _req, reply) => {
    const status = err.statusCode ?? (err.name === 'AffiliateError' || err.name === 'LimitError' ? 400 : 500);
    if (status >= 500) app.log.error(err);
    reply.code(status).send({ error: err.message ?? 'Erro interno.' });
  });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 8 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  await app.register(fastifyStatic, { root: opts.publicDir ?? PUBLIC_DIR });

  const discoveryPayload = () => ({ ...discovery.snapshot(), rejectionLabels: REJECTION_LABELS });

  const snapshot = () => ({
    wa: gateway.status,
    schedule: scheduler.snapshot(),
    counts: countsByStatus(db),
    tz: APP_TZ,
    // Assinatura da geração em lote: o painel (sem SSE, pelo túnel) só busca /api/job quando ela muda.
    jobSig: job ? `${job.id}:${job.done}:${job.finished ? 1 : 0}` : null,
    // Idem para a busca automática de ofertas.
    discSig: discovery.snapshot().sig,
  });

  app.get('/healthz', async () => ({ ok: true }));
  app.get('/api/state', async () => snapshot());
  app.get('/api/categories', async () => ({ categories: CATEGORY_OPTIONS }));

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': conectado\n\n');
    clients.add(res);
    res.write(`event: wa\ndata: ${JSON.stringify(gateway.status)}\n\n`);
    res.write(`event: scheduler\ndata: ${JSON.stringify(scheduler.snapshot())}\n\n`);
    res.write(`event: queue\ndata: ${JSON.stringify(countsByStatus(db))}\n\n`);
    res.write(`event: discovery\ndata: ${JSON.stringify(discoveryPayload())}\n\n`);
    req.raw.on('close', () => clients.delete(res));
  });

  // ---------- WhatsApp ----------
  app.post('/api/wa/connect', async (req) => {
    if ((req.body as any)?.restart) await gateway.restartForQr();
    else await gateway.start();
    return gateway.status;
  });
  app.post('/api/wa/pair', async (req) => {
    const phone = String((req.body as any)?.phone ?? '');
    try {
      await gateway.requestPairing(phone);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return gateway.status;
  });
  app.post('/api/wa/logout', async () => {
    await gateway.logout();
    void gateway.start();
    return gateway.status;
  });

  // ---------- destinos (canais e grupos) ----------
  app.get('/api/destinations', async () => ({ destinations: listDestinations(db) }));
  app.post('/api/destinations/channel', async (req) => {
    const link = String((req.body as any)?.link ?? '').trim();
    if (!link) throw new HttpError(400, 'Cole o link do canal.');
    let ch;
    try {
      ch = await gateway.resolveChannel(link);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const destination = upsertDestination(db, { jid: ch.jid, type: 'channel', name: ch.name }, true);
    return { destination, subscribers: ch.subscribers };
  });
  app.post('/api/destinations/groups/sync', async () => {
    let groups;
    try {
      groups = await gateway.listGroups();
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    for (const g of groups) upsertDestination(db, { jid: g.jid, type: 'group', name: g.name }, false);
    return { count: groups.length, destinations: listDestinations(db) };
  });
  app.patch('/api/destinations/:id', async (req) => {
    setDestinationActive(db, Number((req.params as any).id), !!(req.body as any)?.active);
    return { destinations: listDestinations(db) };
  });
  app.delete('/api/destinations/:id', async (req) => {
    removeDestination(db, Number((req.params as any).id));
    return { destinations: listDestinations(db) };
  });

  // ---------- automação ----------
  app.get('/api/schedule', async () => scheduler.snapshot());
  app.put('/api/schedule', async (req) => {
    try {
      scheduler.saveSettings(req.body);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return scheduler.snapshot();
  });
  app.post('/api/schedule/pause', async () => {
    scheduler.setRunning(false);
    return scheduler.snapshot();
  });
  app.post('/api/schedule/resume', async () => {
    scheduler.setRunning(true);
    return scheduler.snapshot();
  });

  // ---------- divulgações (manual / em lote) ----------
  app.post('/api/import', async (req) => {
    const filename = String((req.query as any)?.filename ?? 'planilha.csv');
    try {
      return { links: await linksFromFile(filename, req.body as Buffer) };
    } catch (e) {
      if ((e as Error).name === 'LimitError') throw e;
      throw new HttpError(400, 'Não consegui ler a planilha. Use um .csv ou .xlsx com os links nas células.');
    }
  });

  let job: { id: number; total: number; done: number; results: LinkResult[]; finished: boolean } | null = null;
  app.get('/api/job', async () => ({ job }));
  app.post('/api/generate', async (req) => {
    const b = (req.body ?? {}) as any;
    const text: string[] = Array.isArray(b.textLinks) ? b.textLinks : [];
    const file: string[] = Array.isArray(b.fileLinks) ? b.fileLinks : [];
    if (text.length > MAX_TEXT_LINKS) throw new HttpError(400, `O campo de links aceita até ${MAX_TEXT_LINKS} links.`);
    if (file.length > MAX_FILE_LINKS) throw new HttpError(400, `A planilha aceita até ${MAX_FILE_LINKS} links.`);
    const links = [...new Set([...text, ...file].map((s) => String(s).trim()).filter(Boolean))];
    if (!links.length) throw new HttpError(400, 'Cole ou importe pelo menos um link.');
    if (b.category && b.category !== 'auto' && !isValidCategory(b.category)) throw new HttpError(400, 'Categoria inválida.');
    if (job && !job.finished) throw new HttpError(409, 'Já existe uma geração em andamento.');

    const current = { id: Date.now(), total: links.length, done: 0, results: [] as LinkResult[], finished: false };
    job = current;
    broadcast('job', current);
    runBatch(links, { db, ctx, userAgent: USER_AGENT }, b.category ?? null, (done, _total, result) => {
      current.done = done;
      current.results.push(result);
      broadcast('job', current);
      broadcast('queue', countsByStatus(db));
    })
      .catch((e) => app.log.error(e))
      .finally(() => {
        current.finished = true;
        broadcast('job', current);
        broadcast('queue', countsByStatus(db));
      });
    return { jobId: current.id, total: links.length };
  });

  // ---------- busca automática de ofertas ----------
  app.get('/api/discovery', async () => discoveryPayload());
  app.put('/api/discovery', async (req) => {
    try {
      discovery.saveSettings(req.body);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    return discoveryPayload();
  });
  app.post('/api/discovery/run', async () => {
    try {
      discovery.runNow();
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
    return discoveryPayload();
  });
  app.post('/api/queue/clear-auto', async () => {
    const removed = deleteAutoPending(db);
    broadcast('queue', countsByStatus(db));
    return { removed };
  });

  // ---------- fila ----------
  app.get('/api/queue', async (req) => ({
    items: listItems(db, ((req.query as any)?.status as string) || undefined),
    counts: countsByStatus(db),
  }));
  app.patch('/api/queue/:id', async (req) => {
    const body = (req.body ?? {}) as any;
    if (body.category && !isValidCategory(body.category)) throw new HttpError(400, 'Categoria inválida.');
    const item = updateItem(db, Number((req.params as any).id), body);
    if (!item) throw new HttpError(404, 'Item não encontrado.');
    broadcast('queue', countsByStatus(db));
    return item;
  });
  app.delete('/api/queue/:id', async (req) => {
    deleteItem(db, Number((req.params as any).id));
    broadcast('queue', countsByStatus(db));
    return { ok: true };
  });
  app.post('/api/queue/:id/retry', async (req) => {
    setStatus(db, Number((req.params as any).id), 'pending', null);
    broadcast('queue', countsByStatus(db));
    return { ok: true };
  });
  app.post('/api/queue/:id/send-now', async (req) => {
    try {
      return await scheduler.sendNow(Number((req.params as any).id));
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });
  app.get('/api/queue/:id/caption', async (req) => {
    const item = getItem(db, Number((req.params as any).id));
    if (!item) throw new HttpError(404, 'Item não encontrado.');
    return { caption: buildCaption(getTemplate(db), item) };
  });
  app.get('/api/queue/:id/card.jpg', async (req, reply) => {
    const item = getItem(db, Number((req.params as any).id));
    if (!item?.imageUrl) throw new HttpError(404, 'Item sem foto.');
    try {
      const buf = await buildCardImage(item.imageUrl, getWatermark(db), fetchFn);
      return reply.type('image/jpeg').header('Cache-Control', 'no-store').send(buf);
    } catch (e) {
      throw new HttpError(502, (e as Error).message);
    }
  });

  // ---------- configurações ----------
  const settingsPayload = () => ({
    affiliates: maskAffiliates(affiliates),
    template: getTemplate(db),
    defaultTemplate: DEFAULT_TEMPLATE,
    watermark: getWatermark(db),
    validation: Object.fromEntries(Object.entries(validationFor(affiliates)).map(([k, v]) => [k, { ...v, label: STORE_LABELS[k as StoreId] }])),
  });
  app.get('/api/settings', async () => settingsPayload());
  app.put('/api/settings', async (req) => {
    const b = (req.body ?? {}) as any;
    if (b.affiliates) {
      affiliates = mergeAffiliates(affiliates, b.affiliates);
      saveAffiliates(db, affiliates);
      ctx.cache.clear();
    }
    if (typeof b.template === 'string') setTemplate(db, b.template);
    if (typeof b.watermark === 'string') setWatermark(db, b.watermark);
    return settingsPayload();
  });
  app.post('/api/convert-test', async (req) => {
    const url = String((req.body as any)?.url ?? '').trim();
    if (!url) throw new HttpError(400, 'Cole um link para testar.');
    const finalUrl = await resolveUrl(url, fetchFn, USER_AGENT);
    const r = await convertLink(finalUrl, ctx);
    return { finalUrl, store: r.store, affiliateUrl: r.affiliateUrl, method: r.method, warnings: r.warnings };
  });

  return { app, db, gateway, scheduler, discovery, ctx, broadcast };
}

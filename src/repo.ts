import { matchesSelection } from './categories.ts';
import type { Db } from './db.ts';

export type QueueStatus = 'pending' | 'sending' | 'sent' | 'failed';

export interface QueueItem {
  id: number;
  createdAt: number;
  sourceUrl: string;
  finalUrl: string | null;
  store: string | null;
  category: string | null;
  status: QueueStatus;
  affiliateUrl: string | null;
  name: string | null;
  headline: string | null;
  highlights: string | null;
  priceFrom: number | null;
  priceTo: number | null;
  discount: number | null;
  imageUrl: string | null;
  error: string | null;
  sentAt: number | null;
  /** manual: colado ou importado pelo painel; auto: achado pela busca automática de ofertas. */
  origin: 'manual' | 'auto';
}

function mapRow(r: any): QueueItem {
  return {
    id: r.id,
    createdAt: r.created_at,
    sourceUrl: r.source_url,
    finalUrl: r.final_url,
    store: r.store,
    category: r.category,
    status: r.status,
    affiliateUrl: r.affiliate_url,
    name: r.name,
    headline: r.headline,
    highlights: r.highlights,
    priceFrom: r.price_from,
    priceTo: r.price_to,
    discount: r.discount,
    imageUrl: r.image_url,
    error: r.error,
    sentAt: r.sent_at,
    origin: r.origin === 'auto' ? 'auto' : 'manual',
  };
}

export function computeDiscount(from: number | null, to: number | null): number | null {
  return from != null && to != null && from > to ? Math.round((1 - to / from) * 100) : null;
}

export interface NewItem {
  sourceUrl: string;
  finalUrl?: string | null;
  store?: string | null;
  category?: string | null;
  affiliateUrl?: string | null;
  name?: string | null;
  headline?: string | null;
  highlights?: string | null;
  priceFrom?: number | null;
  priceTo?: number | null;
  imageUrl?: string | null;
  origin?: 'manual' | 'auto';
}

export function insertItem(db: Db, d: NewItem): QueueItem {
  const res = db
    .prepare(
      `INSERT INTO queue (created_at, source_url, final_url, store, category, status, affiliate_url, name, headline,
         highlights, price_from, price_to, discount, image_url, origin)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Date.now(),
      d.sourceUrl,
      d.finalUrl || null,
      d.store || null,
      d.category || null,
      d.affiliateUrl || null,
      d.name || null,
      d.headline || null,
      d.highlights || null,
      d.priceFrom ?? null,
      d.priceTo ?? null,
      computeDiscount(d.priceFrom ?? null, d.priceTo ?? null),
      d.imageUrl || null,
      d.origin === 'auto' ? 'auto' : 'manual',
    );
  return getItem(db, Number(res.lastInsertRowid)) as QueueItem;
}

/**
 * Esse produto já passou pela fila (em qualquer situação) desde `since`? `patterns` são trechos de
 * endereço (LIKE) que o identificam, porque o mesmo produto pode ter endereços diferentes.
 */
export function wasQueuedSince(db: Db, patterns: string[], since: number): boolean {
  for (const p of patterns) {
    const row = db.prepare('SELECT 1 AS x FROM queue WHERE final_url LIKE ? AND created_at >= ? LIMIT 1').get(p, since);
    if (row) return true;
  }
  return false;
}

/** Remove os pendentes achados pela busca automática (os enviados e os manuais ficam). */
export function deleteAutoPending(db: Db): number {
  return Number(db.prepare("DELETE FROM queue WHERE origin = 'auto' AND status = 'pending'").run().changes);
}

export function getItem(db: Db, id: number): QueueItem | null {
  const row = db.prepare('SELECT * FROM queue WHERE id = ?').get(id);
  return row ? mapRow(row) : null;
}

export function listItems(db: Db, status?: string, limit = 300): QueueItem[] {
  const where = status ? 'WHERE status = ?' : '';
  const sql = `SELECT * FROM queue ${where}
    ORDER BY CASE status WHEN 'sending' THEN 0 WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END,
             CASE WHEN status IN ('pending','sending') THEN id END ASC, id DESC LIMIT ?`;
  const rows = status ? db.prepare(sql).all(status, limit) : db.prepare(sql).all(limit);
  return rows.map(mapRow);
}

export function findPendingByUrl(db: Db, finalUrl: string): QueueItem | null {
  const row = db.prepare("SELECT * FROM queue WHERE final_url = ? AND status IN ('pending','sending') LIMIT 1").get(finalUrl);
  return row ? mapRow(row) : null;
}

const EDITABLE: Record<string, string> = {
  category: 'category',
  headline: 'headline',
  name: 'name',
  highlights: 'highlights',
  priceFrom: 'price_from',
  priceTo: 'price_to',
  imageUrl: 'image_url',
};
const NUMERIC = new Set(['priceFrom', 'priceTo']);

export function updateItem(db: Db, id: number, patch: Record<string, unknown>): QueueItem | null {
  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [key, col] of Object.entries(EDITABLE)) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    let v: string | number | null;
    if (raw === null || raw === '' || raw === undefined) v = null;
    else if (NUMERIC.has(key)) {
      const n = Number(String(raw).replace(',', '.'));
      v = Number.isFinite(n) && n > 0 ? n : null;
    } else v = String(raw).trim() || null;
    sets.push(`${col} = ?`);
    values.push(v);
  }
  if (sets.length) db.prepare(`UPDATE queue SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  const item = getItem(db, id);
  if (!item) return null;
  const discount = computeDiscount(item.priceFrom, item.priceTo);
  db.prepare('UPDATE queue SET discount = ? WHERE id = ?').run(discount, id);
  return { ...item, discount };
}

export function setStatus(db: Db, id: number, status: QueueStatus, error: string | null = null): void {
  db.prepare('UPDATE queue SET status = ?, error = ?, sent_at = CASE WHEN ? = \'sent\' THEN ? ELSE sent_at END WHERE id = ?').run(
    status,
    error,
    status,
    Date.now(),
    id,
  );
}

export function deleteItem(db: Db, id: number): void {
  db.prepare('DELETE FROM queue WHERE id = ?').run(id);
}

export function countsByStatus(db: Db): Record<string, number> {
  const out: Record<string, number> = { pending: 0, sending: 0, sent: 0, failed: 0 };
  for (const r of db.prepare('SELECT status, COUNT(*) AS c FROM queue GROUP BY status').all() as Array<{ status: string; c: number }>) {
    out[r.status] = r.c;
  }
  return out;
}

/** Item só pode ir ao WhatsApp com foto, link de afiliado e nome. */
export function isReady(item: QueueItem): boolean {
  return !!(item.imageUrl && item.affiliateUrl && item.name);
}

/** Próximo da fila: o pendente e pronto mais antigo cuja categoria está na seleção (filtro estrito). */
export function pickNext(items: QueueItem[], selection: string[]): QueueItem | null {
  return (
    items
      .filter((i) => i.status === 'pending' && isReady(i) && matchesSelection(i.category, selection))
      .sort((a, b) => a.id - b.id)[0] ?? null
  );
}

// ---------- destinos (canais e grupos) ----------

export interface Destination {
  id: number;
  jid: string;
  type: 'channel' | 'group';
  name: string;
  active: boolean;
  createdAt: number;
}

function mapDest(r: any): Destination {
  return { id: r.id, jid: r.jid, type: r.type, name: r.name, active: !!r.active, createdAt: r.created_at };
}

export function listDestinations(db: Db): Destination[] {
  return db.prepare('SELECT * FROM destinations ORDER BY type, name COLLATE NOCASE').all().map(mapDest);
}

export function upsertDestination(db: Db, d: { jid: string; type: 'channel' | 'group'; name: string }, active = true): Destination {
  db.prepare(
    `INSERT INTO destinations (jid, type, name, active, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(jid) DO UPDATE SET name = excluded.name, type = excluded.type`,
  ).run(d.jid, d.type, d.name, active ? 1 : 0, Date.now());
  return mapDest(db.prepare('SELECT * FROM destinations WHERE jid = ?').get(d.jid));
}

export function setDestinationActive(db: Db, id: number, active: boolean): void {
  db.prepare('UPDATE destinations SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

export function removeDestination(db: Db, id: number): void {
  db.prepare('DELETE FROM destinations WHERE id = ?').run(id);
}

export function logSend(
  db: Db,
  row: { queueId: number; destinationId: number | null; destinationName: string; ok: boolean; error?: string | null; messageId?: string | null },
): void {
  db.prepare(
    'INSERT INTO send_log (queue_id, destination_id, destination_name, ok, error, message_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(row.queueId, row.destinationId, row.destinationName, row.ok ? 1 : 0, row.error ?? null, row.messageId ?? null, Date.now());
}

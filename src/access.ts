import crypto from 'node:crypto';

/** Host que o navegador usa quando você abre o painel no próprio computador. */
export const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Compara um segredo em tempo constante. Vazio ou ausente nunca confere. */
export function sameSecret(given: unknown, expected: string): boolean {
  if (!expected || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Senha enviada no login HTTP Basic (qualquer usuário). */
export function basicPassword(authorization: string | undefined): string {
  const header = authorization ?? '';
  if (!header.startsWith('Basic ')) return '';
  return Buffer.from(header.slice(6), 'base64').toString().split(':').slice(1).join(':');
}

/**
 * Barra quem erra a senha muitas vezes seguidas. Só se aplica a acessos vindos do túnel, onde o Worker
 * informa o IP de quem chegou. Um acerto zera a contagem daquele IP.
 */
export class LoginThrottle {
  max: number;
  windowMs: number;
  private hits = new Map<string, number[]>();

  constructor(max = 8, windowMs = 10 * 60_000) {
    this.max = max;
    this.windowMs = windowMs;
  }

  private recent(ip: string, now: number): number[] {
    const list = (this.hits.get(ip) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(ip, list);
    else this.hits.delete(ip);
    return list;
  }

  isBlocked(ip: string, now = Date.now()): boolean {
    return this.recent(ip, now).length >= this.max;
  }

  fail(ip: string, now = Date.now()): void {
    if (this.hits.size > 2000) this.hits.clear(); // nunca cresce sem limite
    this.hits.set(ip, [...this.recent(ip, now), now]);
  }

  clear(ip: string): void {
    this.hits.delete(ip);
  }
}

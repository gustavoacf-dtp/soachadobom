import type { ConvertContext } from '../affiliates/types.ts';
import { USER_AGENT } from '../config.ts';

/**
 * A loja recusou a leitura automática ou pediu verificação de robô (captcha, desafio anti-robô). O app não
 * tenta resolver nem contornar isso: a busca nessa loja entra em pausa por um tempo (ver `BLOCK_PAUSE_MS`).
 */
export class StoreBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreBlockedError';
  }
}

/**
 * Lê uma página pública como um navegador comum (um GET, sem cookies e sem contornar nada). Se a loja
 * recusar ou pedir verificação, o erro diz isso e a busca nessa loja para por ali.
 * As mensagens não trazem "HTTP 5xx": esse padrão é o que manda repetir a consulta, e repetir contra uma loja
 * que recusou só piora.
 */
export async function fetchHtml(ctx: ConvertContext, url: string, label: string): Promise<string> {
  const res = await ctx.fetchFn(url, {
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'pt-BR,pt;q=0.9', Accept: 'text/html,application/xhtml+xml' },
    redirect: 'follow',
    signal: AbortSignal.timeout(25_000),
  });
  if (res.status === 403 || res.status === 429 || res.status === 503) {
    await res.body?.cancel().catch(() => {});
    throw new StoreBlockedError(`${label}: a loja recusou a leitura automática (resposta ${res.status}).`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${label}: a loja respondeu ${res.status}.`);
  }
  return res.text();
}

/** Na URL de busca, espaço vira "+". */
export const plus = (term: string): string => encodeURIComponent(term.trim()).replace(/%20/g, '+');

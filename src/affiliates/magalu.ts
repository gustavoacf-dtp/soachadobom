import { toUrl } from './shared.ts';
import { AffiliateError, type ConvertContext, type ConvertResult } from './types.ts';

/** Reescreve o link do produto para a vitrine da sua loja no Parceiro Magalu (Magazine Você). */
export function rewriteMagalu(raw: string, store: string): string {
  const name = store.trim().toLowerCase().replace(/^magazine/, '');
  if (!name) throw new AffiliateError('Magalu: configure o nome da loja.');
  const u = toUrl(raw);
  let path = u.pathname;
  if (/magazinevoce\./i.test(u.hostname)) {
    // remove a loja anterior: /magazineOUTRA/restante
    path = path.replace(/^\/magazine[^/]+/i, '');
  }
  if (!path.startsWith('/')) path = `/${path}`;
  return `https://www.magazinevoce.com.br/magazine${name}${path}`;
}

export async function convertMagalu(raw: string, ctx: ConvertContext): Promise<ConvertResult> {
  return {
    store: 'magalu',
    sourceUrl: raw,
    affiliateUrl: rewriteMagalu(raw, ctx.settings.magalu.store),
    method: 'rewrite',
    warnings: [],
  };
}
